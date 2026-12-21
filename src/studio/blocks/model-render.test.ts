// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Blockly from 'blockly/core';
import { readFileSync } from 'node:fs';
import { createAction } from '../core/catalog';
import { createEmptyProject, validateProject } from '../core/project';
import { compileProject } from '../core/compiler';
import { revisionOf } from '../render-revision';
import { projectHistory } from '../project-history';
import type { Action, Project } from '../core/types';
import { revealBlock } from './reveal-block';
import {
  detachedBlockCount, loadProjectWorkspace, releaseReferenceNames,
  saveWorkspace, setObjectPresentation, workspaceToActions,
} from './model';

const workspaces: Blockly.WorkspaceSvg[] = [];
const svgDescriptors = new Map<string, PropertyDescriptor | undefined>();

/**
 * These tests exercise real BlockSvg constructors, field initialization and
 * Blockly serialization. jsdom has no SVG layout engine: queueRender is mocked
 * deliberately, so this is a batching regression test, not a speed benchmark.
 */
beforeEach(() => {
  vi.useFakeTimers();
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse() { return this; } };
  for (const [name, value] of Object.entries({
    getScreenCTM: () => identity,
    getCTM: () => identity,
    getBBox: () => ({ x: 0, y: 0, width: 100, height: 40 }),
  })) {
    svgDescriptors.set(name, Object.getOwnPropertyDescriptor(SVGElement.prototype, name));
    Object.defineProperty(SVGElement.prototype, name, { configurable: true, value });
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '',
    measureText: (text: string) => ({ width: text.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(Blockly.BlockSvg.prototype, 'queueRender').mockResolvedValue();
});

afterEach(() => {
  Blockly.Events.disable();
  try {
    for (const workspace of workspaces.splice(0)) {
      releaseReferenceNames(workspace);
      workspace.dispose();
    }
  } finally { Blockly.Events.enable(); }
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const [name, descriptor] of svgDescriptors) {
    if (descriptor) Object.defineProperty(SVGElement.prototype, name, descriptor);
    else Reflect.deleteProperty(SVGElement.prototype, name);
  }
  svgDescriptors.clear();
  document.body.replaceChildren();
});

function inject(): Blockly.WorkspaceSvg {
  const host = document.createElement('div');
  host.style.width = '1000px';
  host.style.height = '700px';
  document.body.append(host);
  const workspace = Blockly.inject(host, {
    renderer: 'zelos', sounds: false, trashcan: false,
    move: { drag: false, scrollbars: false, wheel: false },
    zoom: { controls: false, wheel: false },
  });
  workspaces.push(workspace);
  return workspace;
}

function largeProject(blockCount: 260 | 500): Project {
  const sections = blockCount === 260 ? 10 : 20;
  const childrenPerSection = blockCount / sections - 1;
  const actions: Action[] = Array.from({ length: sections }, (_, section) => {
    const name = `镜头 ${section + 1} 的圆`;
    const children = [createAction('circle', { name, radius: 0.72, x: section / 10, appear: 'hidden' })];
    for (let index = 1; index < childrenPerSection; index++) {
      children.push(createAction('move', { target: name, x: index / 7, duration: 0.25 }));
    }
    return { ...createAction('sequence', { label: `镜头 ${section + 1}` }), children };
  });
  return { ...createEmptyProject(), actions };
}

describe('rendered Blockly project loading', () => {
  it.each([260, 500] as const)('loads %i blocks without synchronous per-block rendering and keeps every action', (count) => {
    const workspace = inject();
    const synchronousRender = vi.spyOn(Blockly.BlockSvg.prototype, 'render').mockImplementation(() => {});
    const project = largeProject(count);

    loadProjectWorkspace(project, workspace);

    expect(synchronousRender).not.toHaveBeenCalled();
    expect(Blockly.BlockSvg.prototype.queueRender).toHaveBeenCalled();
    const blocks = workspace.getAllBlocks(false);
    expect(blocks).toHaveLength(count + 1); // The extra block is the scene entry point.
    expect(blocks.every(block => block instanceof Blockly.BlockSvg && block.initialized)).toBe(true);
    expect(workspaceToActions(workspace)).toEqual(project.actions);
    for (const section of project.actions) expect(workspace.getBlockById(section.id)?.isCollapsed()).toBe(true);
  });

  it('restores an explicitly expanded saved paragraph and its detached draft without changing semantic actions', () => {
    const original = largeProject(260);
    const workspace = inject();
    loadProjectWorkspace(original, workspace);
    const section = workspace.getBlockById(original.actions[0].id)!;
    section.setCollapsed(false);
    const firstObject = workspace.getBlockById(original.actions[0].children![0].id)!;
    firstObject.setFieldValue('expanded', '__details');
    const draft = workspace.newBlock('anyvis2_wait');
    draft.setFieldValue('7.25', 'duration');
    draft.initSvg();
    const saved: Project = { ...original, workspace: saveWorkspace(workspace, original.actions) };

    const restored = inject();
    const synchronousRender = vi.spyOn(Blockly.BlockSvg.prototype, 'render').mockImplementation(() => {});
    loadProjectWorkspace(saved, restored);

    expect(synchronousRender).not.toHaveBeenCalled();
    expect(restored.getBlockById(section.id)?.isCollapsed()).toBe(false);
    expect(restored.getBlockById(original.actions[1].id)?.isCollapsed()).toBe(true);
    expect(restored.getBlockById(firstObject.id)?.getFieldValue('__details')).toBe('expanded');
    expect(detachedBlockCount(restored)).toBe(1);
    expect(restored.getBlockById(draft.id)?.getFieldValue('duration')).toBe(7.25);
    expect(workspaceToActions(restored)).toEqual(original.actions);
  });
});

describe('timeline to Blockly navigation', () => {
  it('opens only shot 3.07 and focuses its caption without modifying the chapter or creating an edit', async () => {
    const project = validateProject(JSON.parse(readFileSync('examples/geometry-topology/codex/chapter-03.anyvis.json', 'utf8')));
    const compiled = compileProject(project);
    expect(compiled.duration).toBeCloseTo(300);
    const ws = inject();
    setObjectPresentation(ws, true);
    loadProjectWorkspace(project, ws);
    const shot = project.actions[6];
    expect(shot.children).toHaveLength(28);
    const target = ws.getBlockById(shot.children!.find(a => a.fields.name === 'c3s7_文2')!.id)!;
    expect(target.getFieldValue('text')).toBe('一圈为什么不能变成两圈？');
    const edits: string[] = [];
    ws.addChangeListener(event => { if (!event.isUiEvent || event.type === Blockly.Events.SELECTED) edits.push(event.type); });
    const rendered = vi.spyOn(ws, 'render');
    const scroll = vi.spyOn(ws, 'scroll').mockImplementation(() => {});
    await revealBlock(ws, target.id, false, () => true);
    await vi.advanceTimersByTimeAsync(100);
    expect(ws.getBlockById(shot.id)?.isCollapsed()).toBe(false);
    expect(project.actions.filter(a => a !== shot).every(a => ws.getBlockById(a.id)?.isCollapsed())).toBe(true);
    expect(Blockly.getFocusManager().getFocusedNode()).toBe(target);
    expect(target.getSvgRoot().matches('.blocklySelected.blocklyHighlighted')).toBe(true);
    expect(rendered).toHaveBeenCalledOnce();
    expect(scroll).toHaveBeenCalled();
    expect(edits).toEqual([]);
    expect(ws.getUndoStack()).toHaveLength(0);
    const actions = workspaceToActions(ws, project.actions);
    const next = { ...project, actions, workspace: saveWorkspace(ws, actions) };
    expect(actions).toBe(project.actions);
    expect(revisionOf(next)).toBe(revisionOf(project));
    expect(compileProject(next)).toEqual(compiled);
    const history = projectHistory({ past: [], present: project, future: [] }, { type: 'edit', value: next });
    expect(history.past).toHaveLength(0);
  });

  it('keeps the actual action tree and revision across nested explicit branches and reveals all folded ancestors', async () => {
    const target = createAction('wait', { duration: 2 });
    const inner = { ...createAction('sequence', { label: '内层' }), children: [target] };
    const parallel = { ...createAction('parallel'), branches: [[inner], [createAction('wait')]] };
    const outer = { ...createAction('sequence', { label: '外层' }), children: [parallel] };
    const project = validateProject({ ...createEmptyProject(), actions: [outer] });
    const ws = inject();
    loadProjectWorkspace(project, ws);
    expect(ws.getBlockById(inner.id)?.isCollapsed()).toBe(true);
    await revealBlock(ws, target.id, false, () => true);
    expect(ws.getBlockById(inner.id)?.isCollapsed()).toBe(false);
    expect(ws.getBlockById(outer.id)?.isCollapsed()).toBe(false);
    expect(Blockly.getFocusManager().getFocusedNode()).toBe(ws.getBlockById(target.id));
    expect(workspaceToActions(ws, project.actions)).toBe(project.actions);
    expect(workspaceToActions(ws)).not.toEqual(project.actions);
    ws.getBlockById(target.id)!.setFieldValue(3, 'duration');
    const changed = workspaceToActions(ws, project.actions);
    expect(changed[0].children![0].branches![0][0].children![0].fields.duration).toBe(3);
    expect(revisionOf({ ...project, actions: changed })).not.toBe(revisionOf(project));
  });

  it('anchors an oversized chapter at its heading and ignores stale requests after rendering', async () => {
    const ws = inject();
    const project = { ...createEmptyProject(), actions: [createAction('wait'), createAction('sequence')] };
    loadProjectWorkspace(project, ws);
    const target = ws.getBlockById(project.actions[1].id)!;
    const scroll = vi.spyOn(ws, 'scroll').mockImplementation(() => {});
    vi.spyOn(ws, 'getMetrics').mockReturnValue({ ...ws.getMetrics(), viewWidth: 700, viewHeight: 400 });
    target.height = 1500;
    target.width = 200;
    const { x, y } = target.getRelativeToSurfaceXY();
    await revealBlock(ws, target.id, false, () => true);
    expect(scroll).toHaveBeenLastCalledWith(350 - (100 + x) * ws.scale, 16 - y * ws.scale);
    scroll.mockClear();
    let active = true;
    const late = revealBlock(ws, project.actions[0].id, false, () => active);
    active = false;
    await late;
    expect(Blockly.getFocusManager().getFocusedNode()).toBe(target);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('preserves empty explicit branches on navigation and detects a real added child', () => {
    const project = validateProject({ ...createEmptyProject(), actions: [{ ...createAction('parallel'), branches: [] }] });
    const ws = inject();
    loadProjectWorkspace(project, ws);
    expect(workspaceToActions(ws, project.actions)).toBe(project.actions);
    const child = ws.newBlock('anyvis2_wait');
    child.initSvg();
    ws.getBlockById(project.actions[0].id)!.getInput('BODY')!.connection!.connect(child.previousConnection!);
    const changed = workspaceToActions(ws, project.actions);
    expect(changed[0].children?.[0].id).toBe(child.id);
    expect(changed[0].branches).toBeUndefined();
  });
});
