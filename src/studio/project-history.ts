import { actionSignature, draftSignature, preserveWorkspace } from './blocks/workspace-state';
import type { Project } from './core/types';
export interface ProjectHistory { past: Project[]; present: Project; future: Project[] }
export type HistoryAction = { type: 'edit'; value: Project | ((p: Project) => Project) } | { type: 'replace'; value: Project } | { type: 'undo' } | { type: 'redo' };
function sameContent(a: Project, b: Project): boolean {
  return a.name === b.name && JSON.stringify([a.scene, a.assets]) === JSON.stringify([b.scene, b.assets])
    && (a.actions === b.actions || actionSignature(a.actions) === actionSignature(b.actions))
    && (a.workspace === b.workspace || draftSignature(a.workspace) === draftSignature(b.workspace));
}
export function projectHistory(state: ProjectHistory, action: HistoryAction): ProjectHistory {
  if (action.type === 'replace') return { past: [], present: action.value, future: [] };
  if (action.type === 'undo') {
    if (!state.past.length) return state;
    return { past: state.past.slice(0, -1), present: state.past.at(-1)!, future: [state.present, ...state.future] };
  }
  if (action.type === 'redo') {
    if (!state.future.length) return state;
    return { past: [...state.past, state.present], present: state.future[0], future: state.future.slice(1) };
  }
  const edit = typeof action.value === 'function' ? action.value(state.present) : action.value;
  const next = preserveWorkspace(state.present, edit);
  if (next.id !== state.present.id) return { past: [], present: next, future: [] };
  if (sameContent(next, state.present)) return { ...state, present: next };
  return { past: [...state.past.slice(-79), state.present], present: next, future: [] };
}
