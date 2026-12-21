import { actionDuration, actionTrack } from './authoring';
import { getBlockDefinition } from './core/catalog';
import { expansionError } from './core/project';
import type { Action, Project } from './core/types';
import { audioClips, type AudioClip } from './timeline-model';

/** Navigation is a read-only projection. A repeated instance has its own key
 * and clock position but always points at the original editable definition. */
export interface TimelineEntry {
  key: string;
  audioId?: string;
  action: Action;
  rootId: string;
  depth: number;
  path: string[];
  rounds: number[];
  start: number | null;
  duration: number | null;
  title: string;
  detail: string;
  context: string;
  shared: boolean;
}

export function timelineTitle(action: Action): string {
  const label = action.type === 'sequence' ? String(action.fields.label ?? '').trim() : '';
  return label || getBlockDefinition(action.type)?.label || action.type;
}

function details(action: Action, assets: Map<string, string>): string {
  const fields = action.fields;
  const parts = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) parts.add(value.trim());
  };
  add(fields.name);
  add(fields.text);
  add(fields.tex);
  add(assets.get(String(fields.asset)));
  const definition = getBlockDefinition(action.type);
  for (const field of definition?.fields ?? []) {
    if (field.type === 'object' || field.reference === 'object-list') add(fields[field.name]);
  }
  if (definition?.apiId) {
    const track = actionTrack(action);
    if (track !== '场景与逻辑' && track !== '编排') add(track);
    for (const value of [fields.p_text, fields.p_tex_strings]) {
      if (!value) continue;
      try {
        const parsed = JSON.parse(String(value));
        if (Array.isArray(parsed)) parsed.forEach(add);
        else add(parsed);
      } catch { add(value); }
    }
  }
  return [...parts].join(' · ');
}

interface Parent {
  path: string[];
  rounds: number[];
  context: string;
  shared: boolean;
}

export function buildTimelineEntries(project: Project, audio?: AudioClip[]): TimelineEntry[] {
  if (expansionError(project.actions)) return [];
  const cues = audio ?? audioClips(project);
  const assets = new Map(project.assets?.map(asset => [asset.id, asset.name]));
  const entries: TimelineEntry[] = [];
  let nextCue = 0;
  const walk = (actions: Action[], origin: number | null, parent: Parent): number | null => {
    let cursor = origin;
    for (const action of actions) {
      const { path, rounds, context, shared } = parent;
      const title = timelineTitle(action);
      const duration = actionDuration(action);
      // Audio projection follows the same execution order. A delayed cue uses
      // the audible range (including stops) without advancing the visual clock.
      const voice = action.type === 'audio_play';
      const cue = voice && cues[nextCue]?.action.id === action.id ? cues[nextCue++] : undefined;
      entries.push({
        key: JSON.stringify([path, action.id, rounds]), action, rootId: path[0] ?? action.id,
        path, rounds, depth: path.length, title, detail: details(action, assets), context, shared, audioId: cue?.id,
        start: voice ? cue?.start ?? null : cursor,
        duration: voice ? cue?.duration ?? null : duration,
      });
      if (action.children?.length || action.branches?.length) {
        const children = action.children ?? [];
        const child = { ...parent, path: [...path, action.id] };
        const prefix = context ? context + ' › ' : '';
        if (action.type === 'parallel') {
          const branches = action.branches?.length ? action.branches : children.map(item => [item]);
          branches.forEach((branch, index) => {
            // Multi-step branches are currently rejected by the compiler.
            walk(branch, branch.length === 1 ? cursor : null, { ...child, context: prefix + `分支 ${index + 1}` });
          });
        } else if (action.type === 'repeat') {
          const count = Number(action.fields.count);
          let start = cursor;
          for (let i = 1; i <= count; i++) {
            start = walk(children, start, {
              ...child, rounds: [...rounds, i], context: prefix + `第 ${i} 轮 / 共 ${count} 轮`, shared: shared || count > 1,
            });
          }
        } else {
          walk(children, cursor, { ...child, context: prefix + title });
        }
      }
      cursor = cursor === null || duration === null ? null : cursor + duration;
    }
    return cursor;
  };
  walk(project.actions, 0, { path: [], rounds: [], context: '', shared: false });
  return entries;
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/** Match the entry itself, not every descendant of a matching shot. Preserve
 * execution order within each rank and ignore hard line wraps in captions. */
export function searchTimelineEntries(entries: TimelineEntry[], query: string): TimelineEntry[] {
  const terms = query.trim().split(/\s+/).map(normalize).filter(Boolean);
  if (!terms.length) return entries;
  const shots: TimelineEntry[] = [], names: TimelineEntry[] = [], titles: TimelineEntry[] = [], rest: TimelineEntry[] = [];
  for (const entry of entries) {
    const title = normalize(entry.title);
    const name = normalize(String(entry.action.fields.name ?? ''));
    if (terms.every(term => title.includes(term))) {
      (entry.action.type === 'sequence' ? shots : titles).push(entry);
    } else if (name && name === terms.join('')) {
      names.push(entry);
    } else {
      const detail = normalize(entry.detail);
      if (terms.every(term => title.includes(term) || detail.includes(term))) rest.push(entry);
    }
  }
  return [...shots, ...names, ...titles, ...rest];
}
