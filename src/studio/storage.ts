import type { BackgroundMusic, Project } from './core/types';
import { validateProject } from './core/project';
import { draftSignature, isStudioWorkspace, workspaceMatches } from './blocks/workspace-state';

const CURRENT = 'anyvis.studio.v2.current';
const LIBRARY = 'anyvis.studio.v2.projects';
const DEFAULT_MUSIC = 'anyvis.studio.defaultMusic';
export const PROJECT_FILE_LIMIT = 8 * 1024 * 1024;

/** Nested Blockly next links can make indentation alone exceed the import
 * limit. Use the same UTF-8 payload for standalone JSON and ZIP manifests. */
export function projectFileBytes(project: Project, { measureOnly = false } = {}) {
  const saved = project.name.trim() ? project : { ...project, name: '未命名动画' };
  // A draft can have compiler errors, but the file must pass the import schema.
  // The capacity indicator also runs while the author is still editing a field.
  if (!measureOnly) validateProject(saved);
  const encoder = new TextEncoder();
  let bytes = encoder.encode(JSON.stringify(saved, null, 2));
  if (bytes.length > PROJECT_FILE_LIMIT) bytes = encoder.encode(JSON.stringify(saved));
  if (!measureOnly && bytes.length > PROJECT_FILE_LIMIT) throw Error('项目文件超过 8 MB，请拆分项目后保存。');
  return bytes;
}
export function readDefaultMusic(): BackgroundMusic {
  try { return localStorage.getItem(DEFAULT_MUSIC) === 'none' ? 'none' : 'piano'; }
  catch { return 'piano'; }
}
export function saveDefaultMusic(music: BackgroundMusic) { localStorage.setItem(DEFAULT_MUSIC, music); }
/** Apply preferences only when creating a new work, never when opening a saved/imported work. */
export function withDefaultMusic(project: Project): Project {
  return { ...project, scene: { ...project.scene, backgroundMusic: readDefaultMusic(), musicGainDb: -18 } };
}
export interface SavedProject { project: Project; savedAt: number }
/** Files without layout data acquire a generated workspace when first opened.
 * Reuse that local layout, but never skip a decision about actual drafts. */
export function canReuseLocalProject(local: Project, incoming: Project): boolean {
  const existing = validateProject(local);
  const saved = existing.workspace;
  if (incoming.workspace === undefined && isStudioWorkspace(saved) && !saved.recovery
    && workspaceMatches(saved, existing.actions) && draftSignature(saved) === '[]') {
    delete existing.workspace;
  }
  return JSON.stringify(existing) === JSON.stringify(validateProject(incoming));
}
export function readProjects(): SavedProject[] {
  try {
    const list = JSON.parse(localStorage.getItem(LIBRARY) || '[]');
    if (!Array.isArray(list)) return [];
    return list.flatMap(item => { try { return [{ project: validateProject(item.project), savedAt: Number(item.savedAt) || 0 }]; } catch { return []; } });
  } catch { return []; }
}
export function readCurrent(): Project | undefined {
  const projects = readProjects();
  try {
    const current = validateProject(JSON.parse(localStorage.getItem(CURRENT) || 'null'));
    // A previous quota failure may have saved the newer version only to the library.
    return projects.find(item => item.project.id === current.id)?.project || current;
  } catch {
    // The library is written first, including on the very first save. Recover it
    // when the second write failed or the independent current record is damaged.
    return projects[0]?.project;
  }
}
export function saveProject(project: Project) {
  const valid = validateProject({ ...project, name: project.name.trim() ? project.name : '未命名动画' });
  const items = readProjects().filter(item => item.project.id !== valid.id);
  // Save the durable project list first: a quota error must not overwrite the only current draft.
  localStorage.setItem(LIBRARY, JSON.stringify([{ project: valid, savedAt: Date.now() }, ...items]));
  localStorage.setItem(CURRENT, JSON.stringify(valid));
}
/** The current work has already been saved. Do not switch the editor until the
 * new copy fits in both records. Roll back the extra library entry on failure. */
export function saveImportedCopy(project: Project) {
  const previous = localStorage.getItem(LIBRARY);
  if (readProjects().some(item => item.project.id === project.id)) throw Error('副本 ID 已存在，请重试。');
  try { saveProject(project); }
  catch (error) {
    if (previous !== null && localStorage.getItem(LIBRARY) !== previous) localStorage.setItem(LIBRARY, previous);
    throw error;
  }
}
/** Fall back only when reading the editor fails, never after a partial storage write. */
export function saveLatestProject(snapshot: () => Project | undefined, fallback: Project) {
  let latest = fallback;
  try { latest = snapshot() || fallback; } catch { /* Keep the last valid editor state. */ }
  saveProject(latest);
}
export function downloadText(name: string, text: string | Uint8Array<ArrayBuffer>, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function fileName(name: string) { return name.replace(/[\\/:*?"<>|]/g, '-').slice(0, 90) || 'AnyVis'; }
