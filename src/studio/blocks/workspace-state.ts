import type * as Blockly from 'blockly/core';
import { getBlockDefinition } from '../core/catalog';
import type { Action, FieldValue, Project } from '../core/types';

type BlockState = Blockly.serialization.blocks.State;
export type StudioWorkspaceState = { version: 1; actionSignature: string; blockly: object; recovery?: object };
export const PREFIX = 'anyvis2_';
export const blockType = (type: string) => PREFIX + type;
export const START_TYPE = blockType('start');

/** The v2 validator adds empty children to explicit parallel branches. Blockly
 * emits only branches, or only children when there are no explicit branches. */
export function actionSignature(actions: Action[]): string {
  return JSON.stringify(actions, (key, value) =>
    (key === 'children' || key === 'branches') && Array.isArray(value) && !value.length ? undefined : value);
}

export function isStudioWorkspace(value: unknown): value is StudioWorkspaceState {
  const saved = value as Partial<StudioWorkspaceState> | undefined;
  return saved?.version === 1 && typeof saved.actionSignature === 'string' && !!saved.blockly && typeof saved.blockly === 'object';
}

export function workspaceMatches(value: unknown, actions: Action[]): value is StudioWorkspaceState {
  return isStudioWorkspace(value) && (value.actionSignature === actionSignature(actions) || value.actionSignature === JSON.stringify(actions));
}

function rootsOf(layout?: object): BlockState[] {
  const blocks = (layout as { blocks?: { blocks?: BlockState[] } } | undefined)?.blocks?.blocks;
  return Array.isArray(blocks) ? blocks.filter(block => typeof block?.type === 'string') : [];
}

function disabled(block: BlockState): boolean {
  return block.enabled === false || (Array.isArray(block.disabledReasons) && block.disabledReasons.length > 0);
}

/** A disabled container hides its body but not the following sibling. */
export function visitDrafts(layout: object, visit: (block: BlockState, anchor?: string, slot?: string) => void): void {
  function walk(block: BlockState | undefined, detached: boolean, anchor?: string, slot?: string) {
    while (block) {
      const draft = detached || disabled(block);
      if (draft) visit(block, anchor, slot);
      for (const [name, link] of Object.entries(block.inputs ?? {})) walk(link?.block, draft, block.id, name);
      anchor = block.id;
      slot = 'next';
      block = block.next?.block;
    }
  }
  for (const root of rootsOf(layout)) walk(root, root.type !== START_TYPE);
}

/** Include edits inside drafts in undo history, ignoring viewport, folding,
 * details panels and the order in which top-level stacks are serialized. */
export function draftSignature(value: unknown): string {
  const records: string[] = [];
  if (isStudioWorkspace(value)) {
    visitDrafts(value.blockly, (block, anchor, slot) => {
      const fields = { ...block.fields };
      delete fields.__details;
      records.push(JSON.stringify([block.id, block.type, disabled(block), anchor, slot, block.extraState?.branchCount ?? 0, fields]));
    });
  }
  return JSON.stringify(records.sort());
}

function sequenceState(actions: Action[], active: Map<string, BlockState>): BlockState | undefined {
  let next: BlockState | undefined;
  for (let index = actions.length - 1; index >= 0; index--) {
    const action = actions[index];
    const definition = getBlockDefinition(action.type);
    if (!definition) throw new Error(`暂不支持积木“${action.type}”，请先更新应用。`);
    const fields: Record<string, FieldValue> = {};
    for (const field of definition.fields) fields[field.name] = action.fields[field.name] ?? field.default;
    const state: BlockState = { type: blockType(action.type), id: action.id, fields };
    active.set(action.id, state);
    if (action.type === 'sequence' && String(fields.label || '').trim()) state.collapsed = true;
    if (definition.container) {
      state.inputs = {};
      if (action.branches?.length) {
        state.extraState = { branchCount: action.branches.length };
        action.branches.forEach((branch, index) => {
          const child = sequenceState(branch, active);
          if (child) state.inputs![`BRANCH_${index}`] = { block: child };
        });
      } else {
        const child = sequenceState(action.children ?? [], active);
        if (child) state.inputs.BODY = { block: child };
      }
    }
    if (next) state.next = { block: next };
    next = state;
  }
  return next;
}

/** Only Project.actions creates executable blocks. Overlay saved presentation
 * by ID and splice each disabled run behind its previous connection. Copy the
 * run without its old executable tail, which may have been deleted or moved. */
export function actionsToWorkspace(actions: Action[], previous?: object): object {
  const active = new Map<string, BlockState>();
  const first = sequenceState(actions, active);
  const start: BlockState = { type: START_TYPE, id: 'anyvis-scene-start', x: 44, y: 42 };
  if (first) start.next = { block: first };
  const roots = [start];
  if (previous) {
    const priorRoots = rootsOf(previous);
    let nextY = priorRoots.reduce((y, block) => Math.max(y, Number(block.y) || 0), 0) + 160;
    const walk = (source: BlockState | undefined, destination: BlockState | undefined, input?: string) => {
      while (source) {
        if (disabled(source)) {
          const head = { ...source };
          let tail = head;
          source = source.next?.block;
          while (source && disabled(source)) {
            const copy = { ...source };
            tail.next = { block: copy };
            tail = copy;
            source = source.next?.block;
          }
          delete tail.next;
          if (destination && input === undefined) {
            tail.next = destination.next;
            destination.next = { block: head };
          } else if (destination?.inputs && input && validInput(destination, input)) {
            tail.next = destination.inputs[input];
            destination.inputs[input] = { block: head };
          } else {
            // The previous anchor was removed. Keep the entire disabled body
            // out of the executable chain, visible as an unconnected stack.
            roots.push({ ...head, x: 480, y: nextY });
            nextY += 160;
          }
          continue;
        }
        const fresh = source.id ? active.get(source.id) : undefined;
        destination = fresh?.type === source.type ? fresh : undefined;
        input = undefined;
        if (destination) {
          destination.collapsed = !!source.collapsed;
          if (source.extraState?.expanded) destination.extraState = { ...destination.extraState, expanded: true };
          if (source.icons) destination.icons = source.icons;
        }
        for (const [name, link] of Object.entries(source.inputs ?? {})) walk(link?.block, destination, name);
        source = source.next?.block;
      }
    };
    for (const root of priorRoots) {
      if (root.type !== START_TYPE) { roots.push(root); continue; }
      start.x = root.x ?? start.x;
      start.y = root.y ?? start.y;
      walk(root.next?.block, start);
    }
  }
  return { blocks: { languageVersion: 0, blocks: roots } };
}

function validInput(block: BlockState, name: string): boolean {
  const count = block.extraState?.branchCount || 0;
  return count ? /^BRANCH_\d+$/.test(name) && Number(name.slice(7)) < count : name === 'BODY';
}

/** External edits replace actions. Blockly edits already carry their own new
 * layout, including intentional disconnections, re-enables and deletions. */
export function preserveWorkspace(before: Project, after: Project): Project {
  if (before.id !== after.id || !isStudioWorkspace(before.workspace) || workspaceMatches(after.workspace, after.actions)) return after;
  const workspace: StudioWorkspaceState = {
    version: 1, actionSignature: actionSignature(after.actions),
    blockly: actionsToWorkspace(after.actions, before.workspace.blockly),
    ...(before.workspace.recovery ? { recovery: before.workspace.recovery } : {}),
  };
  return { ...after, workspace };
}
