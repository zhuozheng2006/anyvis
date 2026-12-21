import { afterEach, expect, it } from 'vitest';
import * as Blockly from 'blockly/core';
import { appendAction, removeAction, reorderAction, timelineClips, updateAction } from '../authoring';
import { createAction } from '../core/catalog';
import { compileProject } from '../core/compiler';
import { createEmptyProject, validateProject } from '../core/project';
import type { Action, Project } from '../core/types';
import { packProject, unpackProject } from '../media-bundle';
import { projectHistory, type ProjectHistory } from '../project-history';
import { PROJECT_FILE_LIMIT, projectFileBytes } from '../storage';
import { moveAnimationClip, splitActionClip } from '../timeline-model';
import { actionSignature, detachedBlockCount, hasRecoveryLayout, loadProjectWorkspace, releaseReferenceNames, saveWorkspace, workspaceToActions } from './model';

const workspaces: Blockly.Workspace[] = [];
afterEach(() => {
  for (const ws of workspaces.splice(0)) { releaseReferenceNames(ws); ws.dispose(); }
});
function open(p: Project) {
  const ws = new Blockly.Workspace();
  workspaces.push(ws);
  loadProjectWorkspace(p, ws);
  return ws;
}
function snapshot(p: Project, ws: Blockly.Workspace) {
  const actions = workspaceToActions(ws);
  return { ...p, actions, workspace: saveWorkspace(ws, actions) };
}

it('reopens a 500-block JSON backup even when Blockly indentation exceeds 8 MiB', () => {
  const project = {
    ...createEmptyProject(),
    actions: Array.from({ length: 500 }, (_, i) => createAction('text', { name: '文本' + i, text: '讲义文本', appear: 'none' })),
  };
  const ws = open(project);
  ws.newBlock('anyvis2_wait', 'detached');
  const saved = snapshot(project, ws);
  expect(new TextEncoder().encode(JSON.stringify(saved, null, 2)).length).toBeGreaterThan(PROJECT_FILE_LIMIT);
  const bytes = projectFileBytes(saved);
  expect(bytes.length).toBeLessThanOrEqual(PROJECT_FILE_LIMIT);
  expect(unpackProject(packProject(saved, {})).project.actions).toHaveLength(500);
  const loaded = open(validateProject(JSON.parse(new TextDecoder().decode(bytes))));
  expect(workspaceToActions(loaded)).toEqual(project.actions);
  expect(detachedBlockCount(loaded)).toBe(1);
  expect(loaded.getBlockById('detached')?.getParent()).toBeNull();
});

function withDrafts(actions: Action[]) {
  const p = { ...createEmptyProject(), actions };
  const ws = open(p);
  const off = ws.newBlock('anyvis2_sequence', 'disabled');
  off.setDisabledReason(true, 'draft');
  const code = ws.newBlock('anyvis2_code', 'nested');
  code.setFieldValue("print('unpublished')", 'code');
  off.getInput('BODY')!.connection!.connect(code.previousConnection!);
  const target = ws.getBlockById(actions[0].id)!;
  const next = target.getNextBlock();
  if (next) next.unplug();
  target.nextConnection!.connect(off.previousConnection!);
  if (next) off.nextConnection!.connect(next.previousConnection!);
  const detached = ws.newBlock('anyvis2_wait', 'loose');
  detached.setFieldValue(7.25, 'duration');
  detached.moveBy(568, 131);
  return snapshot(p, ws);
}
function checkDrafts(project: Project, detachedCount = 1) {
  const ws = open(project);
  expect(ws.getBlockById('disabled')?.isEnabled()).toBe(false);
  expect(ws.getBlockById('nested')?.getFieldValue('code')).toBe("print('unpublished')");
  expect(ws.getBlockById('loose')?.getFieldValue('duration')).toBe(7.25);
  expect(ws.getBlockById('loose')?.getRelativeToSurfaceXY()).toMatchObject({ x: 568, y: 131 });
  expect(detachedBlockCount(ws)).toBe(detachedCount);
  const actual = workspaceToActions(ws);
  expect(actionSignature(actual)).toBe(actionSignature(project.actions));
  const compiled = compileProject({ ...project, actions: actual });
  expect(compiled.requiresTrust).toBe(false);
  expect(compiled.code).not.toContain('unpublished');
  expect(compiled.code).toBe(compileProject(project).code);
  return ws;
}
it('preserves explicit parallel layouts through JSON, ZIP and old signatures with empty children', () => {
  const p = withDrafts([{ ...createAction('parallel'), branches: [[createAction('circle')], [createAction('square')]] }]);
  const saved = validateProject(JSON.parse(JSON.stringify(p)));
  checkDrafts(saved);
  checkDrafts(unpackProject(packProject(p, {})).project);
  checkDrafts({ ...saved, workspace: { ...p.workspace, actionSignature: JSON.stringify(saved.actions) } });
});
it('supports an empty branch list and the legacy enabled flag on a disabled draft', () => {
  const parallel = { ...createAction('parallel'), branches: [] };
  const p = withDrafts([parallel]);
  const layout = p.workspace.blockly as { blocks: { blocks: Blockly.serialization.blocks.State[] } };
  const disabled = layout.blocks.blocks[0].next!.block!.next!.block!;
  disabled.enabled = false;
  delete disabled.disabledReasons;
  checkDrafts(appendAction(p, 'circle').project);
});
it('keeps disabled statements on their anchor through external changes and never mutates prior layouts', () => {
  const circle = createAction('circle');
  const p = withDrafts([circle, createAction('wait')]);
  const before = JSON.stringify(p);
  const updated = updateAction(p, circle.id, { radius: 2 });
  const ws = checkDrafts(updated);
  expect(ws.getBlockById(circle.id)?.getFieldValue('radius')).toBe(2);
  const added = appendAction(updated, 'square').project;
  checkDrafts(added);
  const moved = reorderAction(added, circle.id, null);
  expect(checkDrafts(moved).getBlockById(circle.id)?.getNextBlock()?.id).toBe('disabled');
  const split = splitActionClip(moved, timelineClips(moved.actions)[0], .5).project;
  checkDrafts(split);
  expect(JSON.stringify(p)).toBe(before);
});
it('moves disabled groups to the detached area when their anchor disappears without resurrecting any active block', () => {
  const circle = createAction('circle');
  const p = withDrafts([circle, createAction('wait')]);
  const edited = removeAction(p, circle.id);
  const restored = checkDrafts(edited, 3);
  expect(restored.getBlockById('disabled')?.getParent()).toBeNull();
  expect(restored.getBlockById(circle.id)).toBeNull();
});
it('keeps drafts when history receives edits without a workspace, and isolates new projects', () => {
  const p = withDrafts([createAction('circle')]);
  let state: ProjectHistory = { past: [], present: p, future: [] };
  state = projectHistory(state, { type: 'edit', value: { ...p, workspace: undefined, actions: [...p.actions, createAction('wait')] } });
  checkDrafts(state.present);
  state = projectHistory(state, { type: 'undo' });
  checkDrafts(state.present);
  state = projectHistory(state, { type: 'redo' });
  checkDrafts(state.present);
  const replacement = { ...state.present, workspace: undefined };
  expect(projectHistory(state, { type: 'replace', value: replacement }).present.workspace).toBeUndefined();
});
it.each(['ordinary', 'parallel', 'chapter'])('preserves %s drafts during timeline moves, undo, redo, removal and backup', kind => {
  const circle = createAction('circle');
  const parallel = { ...createAction('parallel'), branches: [[circle], [createAction('square')]] };
  const chapter = { ...createAction('sequence', { label: '第一段' }), children: [parallel] };
  const root = kind === 'ordinary' ? circle : kind === 'parallel' ? parallel : chapter;
  const p = validateProject(JSON.parse(JSON.stringify(withDrafts([root]))));
  checkDrafts(p);
  const changed = updateAction(p, circle.id, { radius: 2 });
  const added = appendAction(changed, 'wait');
  const moved = moveAnimationClip(added.project, added.action.id, 0);
  expect(moved.actions[0].id).toBe(added.action.id);
  let state: ProjectHistory = { past: [], present: added.project, future: [] };
  state = projectHistory(state, { type: 'edit', value: moved });
  expect(checkDrafts(state.present).getBlockById(root.id)?.getNextBlock()?.id).toBe('disabled');
  state = projectHistory(state, { type: 'undo' });
  expect(checkDrafts(state.present).getBlockById('disabled')?.getNextBlock()?.id).toBe(added.action.id);
  state = projectHistory(state, { type: 'redo' });
  expect(checkDrafts(state.present).getBlockById('disabled')?.getNextBlock()).toBeNull();
  const removed = removeAction(state.present, added.action.id);
  const restored = checkDrafts(unpackProject(packProject(removed, {})).project);
  expect(restored.getBlockById(circle.id)?.getFieldValue('radius')).toBe(2);
  expect(compileProject(removed).code).toBe(compileProject(changed).code);
  if (kind === 'chapter') expect(restored.getBlockById(root.id)?.isCollapsed()).toBe(true);
});

it('preserves consecutive disabled blocks on a branch input, even if the body then disappears', () => {
  const circle = createAction('circle');
  const parallel = { ...createAction('parallel'), branches: [[circle], [createAction('square')]] };
  const chapter = { ...createAction('sequence', { label: '段落' }), children: [parallel] };
  const p = { ...createEmptyProject(), actions: [chapter] };
  const ws = open(p);
  ws.getBlockById(chapter.id)!.setCollapsed(false);
  const target = ws.getBlockById(circle.id)!;
  target.setFieldValue('expanded', '__details');
  target.unplug();
  let previous = ws.getBlockById(parallel.id)!.getInput('BRANCH_0')!.connection!;
  for (const id of ['first', 'second']) {
    const draft = ws.newBlock('anyvis2_wait', id);
    draft.setDisabledReason(true, 'draft');
    previous.connect(draft.previousConnection!);
    previous = draft.nextConnection!;
  }
  previous.connect(target.previousConnection!);
  const edited = updateAction(snapshot(p, ws), circle.id, { radius: 4 });
  const restored = open(edited);
  expect(restored.getBlockById(chapter.id)?.isCollapsed()).toBe(false);
  expect(restored.getBlockById(circle.id)?.getFieldValue('__details')).toBe('expanded');
  expect(restored.getBlockById(parallel.id)?.getInputTargetBlock('BRANCH_0')?.id).toBe('first');
  expect(restored.getBlockById('first')?.getNextBlock()?.id).toBe('second');
  expect(restored.getBlockById('second')?.getNextBlock()?.id).toBe(circle.id);
  const deleted = open(removeAction(edited, chapter.id));
  expect(workspaceToActions(deleted)).toEqual([]);
  expect(detachedBlockCount(deleted)).toBe(2);
  expect(deleted.getBlockById('first')?.getParent()).toBeNull();
  expect(deleted.getBlockById('second')?.isEnabled()).toBe(false);
  expect(deleted.getBlockById(circle.id)).toBeNull();
});

it('keeps inspector renames consistent in disconnected and disabled references without rewriting draft text', () => {
  const circle = createAction('circle', { name: '原名' });
  const p = withDrafts([circle]);
  const ws = open(p);
  const loose = ws.newBlock('anyvis2_move', 'loose-move');
  loose.setFieldValue('原名', 'target');
  const nested = ws.newBlock('anyvis2_move', 'nested-move');
  nested.setFieldValue('原名', 'target');
  ws.getBlockById('nested')!.nextConnection!.connect(nested.previousConnection!);
  ws.getBlockById('nested')!.setFieldValue("print('原名')", 'code');
  const source = snapshot(p, ws);
  const renamed = updateAction(source, circle.id, { name: '新名', radius: 3 });
  const result = open(renamed);
  expect(result.getBlockById('loose-move')?.getFieldValue('target')).toBe('新名');
  expect(result.getBlockById('nested-move')?.getFieldValue('target')).toBe('新名');
  expect(result.getBlockById('nested')?.getFieldValue('code')).toBe("print('原名')");
  expect(open(source).getBlockById('loose-move')?.getFieldValue('target')).toBe('原名');
  expect(workspaceToActions(result)).toEqual(renamed.actions);
});

it('undoes draft-only edits without recording layout moves or reopening deleted drafts', () => {
  const p = withDrafts([createAction('circle')]);
  const ws = open(p);
  const block = ws.getBlockById('loose')!;
  let history: ProjectHistory = { past: [], present: p, future: [] };
  const edit = () => { history = projectHistory(history, { type: 'edit', value: snapshot(p, ws) }); };
  block.moveBy(10, 20);
  ws.getBlockById('disabled')!.setCollapsed(true);
  edit();
  expect(history.past).toHaveLength(0);
  block.setFieldValue(4, 'duration');
  edit();
  block.dispose();
  edit();
  expect(history.past).toHaveLength(2);
  expect(open(history.present).getBlockById('loose')).toBeNull();
  history = projectHistory(history, { type: 'undo' });
  expect(open(history.present).getBlockById('loose')?.getFieldValue('duration')).toBe(4);
  history = projectHistory(history, { type: 'undo' });
  expect(open(history.present).getBlockById('loose')?.getFieldValue('duration')).toBe(7.25);
  history = projectHistory(history, { type: 'redo' });
  expect(open(history.present).getBlockById('loose')?.getFieldValue('duration')).toBe(4);
});

it('recovers drafts from a stale layout while retaining a conflicting original without executing it', () => {
  const circle = createAction('circle');
  const p = withDrafts([circle]);
  const stale = { ...p, actions: [{ ...circle, fields: { ...circle.fields, radius: 3 } }] };
  expect(checkDrafts(stale).getBlockById(circle.id)?.getFieldValue('radius')).toBe(3);
  checkDrafts(appendAction(stale, 'wait').project);
  const layout = p.workspace.blockly as { blocks: { blocks: Blockly.serialization.blocks.State[] } };
  layout.blocks.blocks[0].next!.block!.fields!.radius = 7;
  const restored = checkDrafts(p);
  expect(restored.getBlockById(circle.id)?.getFieldValue('radius')).toBe(1);
  expect(hasRecoveryLayout(restored)).toBe(true);
  const updated = appendAction(snapshot(p, restored), 'wait').project;
  const saved = snapshot(updated, checkDrafts(updated));
  expect(saved.workspace.recovery).toEqual(layout);
});
