import { expect, it } from 'vitest';
import { createAction } from './core/catalog';
import { compileProject } from './core/compiler';
import { createEmptyProject, MAX_ACTION_DEPTH, validateProject } from './core/project';
import type { Action } from './core/types';
import { audioClips } from './timeline-model';
import { buildStoryboard, estimateProjectDuration } from './storyboard';
import { generateSmartMarkers } from './smart-marker';

const wait = () => createAction('wait', { duration: 0.1 });
const repeat = (count: number, ...children: Action[]) => ({ ...createAction('repeat', { count }), children });
const voice = { id: 'c'.repeat(64), name: 'test.wav', kind: 'audio' as const, extension: 'wav', duration: 1, bytes: 100 };
const audio = () => createAction('audio_play', { asset: voice.id, length: 1 });

it.each([1999, 2000, 2001])('counts %i steps globally, including containers, siblings and parallel branches', steps => {
  // 1 + 39 * (1 + 50) = 1990. The sequence, parallel and both waits add four more steps.
  const loop = repeat(39, repeat(50, wait()));
  const parallel = { ...createAction('parallel'), branches: [[wait()], [wait()]] };
  const sequence = { ...createAction('sequence'), children: [parallel] };
  const actions = [loop, sequence, ...Array.from({ length: steps - 1994 }, wait)];
  const project = validateProject({ ...createEmptyProject(), actions });
  const compiled = compileProject(project);
  if (steps <= 2000) {
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.duration).toBeCloseTo((1951 + steps - 1994) / 10);
    expect(estimateProjectDuration(project)).toBeCloseTo(compiled.duration!);
    expect(buildStoryboard(project)[0].duration).toBeCloseTo(compiled.duration!);
  } else {
    expect(compiled.diagnostics).toEqual([{ blockId: loop.id, severity: 'error', message: expect.stringContaining('2000') }]);
    expect(compiled.code).toBe('');
    expect(compiled.duration).toBeNull();
    expect(estimateProjectDuration(project)).toBeNull();
    expect(buildStoryboard(project)).toEqual([]);
  }
});

it.each([1999, 2000, 2001])('keeps the audio track and compiler on the same side of the limit for %i steps', steps => {
  const loop = repeat(39, repeat(50, audio()));
  const actions = [loop, ...Array.from({ length: steps - 1990 }, wait)];
  const project = validateProject({ ...createEmptyProject(), actions, assets: [voice] });
  const compiled = compileProject(project);
  expect(compiled.diagnostics).toHaveLength(steps <= 2000 ? 0 : 1);
  expect(audioClips(project)).toHaveLength(steps <= 2000 ? 1950 : 0);
  expect(estimateProjectDuration(project)).toBe(steps <= 2000 ? 1 : null);
  expect(buildStoryboard(project)).toHaveLength(steps <= 2000 ? 1 : 0);
});

it('rejects deeply nested waits before calculating durations or generating markers', () => {
  let action: Action = wait();
  for (let depth = 0; depth < MAX_ACTION_DEPTH; depth++) action = repeat(50, action);
  const project = validateProject({ ...createEmptyProject(), actions: [action] });
  expect(compileProject(project).diagnostics[0].blockId).toBe(action.id);
  expect(audioClips(project)).toEqual([]);
  expect(estimateProjectDuration(project)).toBeNull();
  expect(buildStoryboard(project)).toEqual([]);
  expect(generateSmartMarkers(project, { mode: 'interval', cadenceSeconds: 1 })).toEqual([]);
});

it('rejects the whole 42 × 50 audio projection before expanding, and resumes after a count edit', () => {
  const loop = repeat(42, repeat(50, audio()));
  const markers = [{ id: 'edit', label: '已有标记', time: 0.5 }];
  const p = createEmptyProject();
  const project = validateProject({ ...p, scene: { ...p.scene, markers }, assets: [voice], actions: [loop] });
  const original = JSON.stringify(project);
  expect(audioClips(project)).toHaveLength(0);
  expect(compileProject(project).diagnostics).toEqual([{ blockId: loop.id, severity: 'error', message: expect.stringContaining('2000') }]);
  expect(buildStoryboard(project)).toEqual([]);
  expect(generateSmartMarkers(project, { mode: 'cuts', replaceExisting: true })).toEqual(markers);
  expect(JSON.stringify(project)).toBe(original);

  project.actions[0].fields.count = 2;
  expect(compileProject(project).diagnostics).toEqual([]);
  expect(audioClips(project)).toHaveLength(100);
  expect(estimateProjectDuration(project)).toBe(1);
  expect(buildStoryboard(project).map(c => c.startTime)).toEqual([0, 0.5]);
});
