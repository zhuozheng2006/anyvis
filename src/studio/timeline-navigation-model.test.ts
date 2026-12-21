import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { flattenActions, timelineClips, updateAction } from './authoring';
import { getApiEntry } from './core/api-registry';
import { createAction } from './core/catalog';
import { compileProject } from './core/compiler';
import { createEmptyProject, validateProject } from './core/project';
import type { Action } from './core/types';
import { audioClips } from './timeline-model';
import { buildTimelineEntries, searchTimelineEntries, timelineTitle } from './timeline-navigation';

const project = (...actions: Action[]) => ({ ...createEmptyProject(), actions });
const wait = (duration: number) => createAction('wait', { duration });
const repeat = (count: number, ...children: Action[]) => ({ ...createAction('repeat', { count }), children });
const sequence = (label: string, ...children: Action[]) => ({ ...createAction('sequence', { label }), children });
const chapter = validateProject(JSON.parse(readFileSync('examples/geometry-topology/codex/chapter-03.anyvis.json', 'utf8')));

it('reads the twelve shots in the complete chapter, without changing the project or compiled Python', () => {
  const original = JSON.stringify(chapter);
  const compiled = compileProject(chapter);
  const entries = buildTimelineEntries(chapter);
  const roots = entries.filter(e => !e.depth);
  expect(roots).toHaveLength(12);
  expect(roots[11]).toMatchObject({ start: 275, duration: 25, path: [] });
  expect(roots[6]).toMatchObject({ start: 150, duration: 25, title: '3.07 一圈为什么不能变成两圈？' });
  const children = entries.filter(e => e.rootId === roots[6].action.id && e.depth === 1);
  expect(children).toHaveLength(28);
  expect(children[0].path).toEqual([roots[6].action.id]);
  expect(children[0].context).toContain(roots[6].title);
  expect(children.find(e => e.action.id === 'c3s7_s11')).toMatchObject({ start: 162, duration: 4 });
  expect(children.at(-1)).toMatchObject({ start: 175, duration: 0 });
  expect(searchTimelineEntries(entries, '一圈').map(e => e.action.id)).toEqual(['c3s7_sequence', 'c3s7_s2']);
  expect(searchTimelineEntries(entries, ' ３．０７ ')[0]).toBe(roots[6]);
  expect(searchTimelineEntries(entries, 'C3S7_形4')[0].action.id).toBe('c3s7_s4');
  expect(searchTimelineEntries(entries, '所以不能同胚')[0].action.id).toBe('c3s7_s13');
  expect(searchTimelineEntries(entries, '文字 形状不只一种看法 3.07')[0].action.id).toBe('c3s7_s3');
  expect(searchTimelineEntries(entries, '绝无此镜头')).toEqual([]);
  expect(searchTimelineEntries(entries, '   ')).toEqual(entries);
  expect(JSON.stringify(chapter)).toBe(original);
  expect(compileProject(chapter)).toEqual(compiled);
});

it('keeps the navigation projection aligned with the existing visual and audio tracks across v2 examples', () => {
  for (const file of globSync('examples/**/*.anyvis.json')) {
    const input = JSON.parse(readFileSync(file, 'utf8'));
    if (input.version === 1) continue;
    const p = validateProject(input);
    const entries = buildTimelineEntries(p);
    expect(new Set(entries.map(e => e.key)).size, file).toBe(entries.length);
    expect(new Set(entries.map(e => e.action.id)), file).toEqual(new Set(flattenActions(p.actions).map(a => a.id)));
    const visuals = entries.filter(e => e.depth === 0 && e.action.type !== 'audio_play');
    const clips = timelineClips(p.actions).filter(c => c.action.type !== 'audio_play');
    expect(visuals.map(e => [e.action.id, e.start, e.duration]), file).toEqual(clips.map(c => [c.action.id, c.start, c.duration]));
    const voices = entries.filter(e => e.action.type === 'audio_play');
    expect(voices.map(e => e.audioId), file).toEqual(audioClips(p).map(c => c.id));
    expect(voices.map(e => [e.action.id, e.start, e.duration]), file).toEqual(audioClips(p).map(c => [c.action.id, c.start, c.duration]));
  }
});

it('keeps stable keys through edits and save/reopen, while allowing nested duplicate titles', () => {
  const text = createAction('text', { text: '第一幕', name: '字幕' });
  const first = sequence('开头', sequence('开头', text));
  const second = sequence('开头', wait(1));
  const p = project(first, second);
  const entries = buildTimelineEntries(p);
  expect(searchTimelineEntries(entries, '开头')).toHaveLength(3);
  expect(timelineTitle(sequence(' \t '))).toBe('依次执行一组动作');
  expect(timelineTitle(sequence('  这是镜头  '))).toBe('这是镜头');
  const edited = updateAction({ ...p, actions: [second, first] }, text.id, { text: '重写字幕' });
  const reopened = buildTimelineEntries(validateProject(JSON.parse(JSON.stringify(edited))));
  const [match] = searchTimelineEntries(reopened, '重写字幕');
  expect(match.key).toBe(entries[2].key);
  expect(match).toMatchObject({ start: 1, depth: 2, path: [first.id, first.children[0].id] });
  expect(searchTimelineEntries(reopened, '第一幕')).toEqual([]);
});

it('uses the visual clock for nested sequential, parallel and repeated actions with distinct occurrence keys', () => {
  const step = wait(1);
  const pair = { ...createAction('parallel'), branches: [[step], [wait(2)]] };
  const loop = repeat(2, repeat(2, pair, wait(1)));
  const p = project(wait(4), loop, wait(1));
  const entries = buildTimelineEntries(p);
  const occurrences = entries.filter(e => e.action === step);
  expect(occurrences.map(e => e.start)).toEqual([4, 7, 10, 13]);
  expect(occurrences.every(e => e.shared && e.rootId === loop.id && e.depth === 3)).toBe(true);
  expect(occurrences[1].context).toContain('第 2 轮');
  expect(occurrences[1].context).toContain('分支 1');
  expect(new Set(occurrences.map(e => e.context)).size).toBe(4);
  expect(new Set(entries.map(e => e.key)).size).toBe(entries.length);
  expect(entries.at(-1)).toMatchObject({ start: 16, shared: false });
  expect(compileProject(p).duration).toBe(17);
  const flat = { ...createAction('parallel'), children: [wait(2), wait(4)] };
  expect(buildTimelineEntries(project(flat, wait(1))).map(e => e.start)).toEqual([0, 0, 0, 4]);
});

it('preserves unknown times across dynamic APIs and provides paths for unsupported multi-step branches', () => {
  const api = createAction(getApiEntry('Scene.wait')!.type);
  const context = { ...createAction('api_context'), children: [wait(1), api, wait(2)] };
  const entries = buildTimelineEntries(project(wait(3), context, sequence('动态之后', wait(1))));
  expect(entries.map(e => [e.start, e.duration])).toEqual([[0, 3], [3, null], [3, 1], [4, null], [null, 2], [null, 1], [null, 1]]);
  const parallel = { ...createAction('parallel'), branches: [[wait(1), wait(1)], [wait(2)]] };
  const children = buildTimelineEntries(project(parallel)).slice(1);
  expect(children.map(e => e.start)).toEqual([null, null, 0]);
  expect(children[1].path).toEqual([parallel.id]);
});

it('matches formula and API captions, referenced objects and API animation targets', () => {
  const label = createAction(getApiEntry('Text')!.type, { name: 'SceneLabel', p_text: '"时间轴字幕"' });
  const create = createAction(getApiEntry('Create')!.type, { p_mobject: '{"$ref":"SceneLabel"}' });
  const formula = createAction('formula', { tex: 'x^2+y^2' });
  const link = createAction('path_move', { target: '点', path: '循环路径' });
  const entries = buildTimelineEntries(project(label, create, formula, link));
  expect(searchTimelineEntries(entries, 'scenelabel').map(e => e.action)).toEqual([label, create]);
  expect(searchTimelineEntries(entries, '时间轴字幕')[0].action).toBe(label);
  expect(searchTimelineEntries(entries, 'x^2')[0].action).toBe(formula);
  expect(searchTimelineEntries(entries, '循环路径')[0].action).toBe(link);
});

it('uses the projected audible interval after delays and stops without advancing sibling times', () => {
  const asset = { id: 'a'.repeat(64), name: '片头.wav', kind: 'audio' as const, extension: 'wav', bytes: 100, duration: 5 };
  const voice = () => createAction('audio_play', { name: '解说', asset: asset.id, delay: 0.25, length: 1 });
  const stop = createAction('audio_stop', { target: '解说' });
  const p = { ...project(voice(), wait(2), repeat(2, voice(), wait(0.75), stop), createAction('code'), voice()), assets: [asset] };
  const clips = audioClips(p);
  const entries = buildTimelineEntries(p, clips);
  const matches = searchTimelineEntries(entries, '片头.wav');
  expect(matches.map(e => [e.start, e.duration, e.shared])).toEqual([
    [0.25, 1, false], [2.25, 0.5, true], [3, 0.5, true], [null, 1, false],
  ]);
  expect(entries[1].start).toBe(0);
  expect(clips).toEqual(audioClips(p));
});

it('indexes 600 seconds and the full step budget, then stops before unfolding an oversized project', () => {
  const long = buildTimelineEntries(project(...Array.from({ length: 6 }, () => sequence('', wait(100)))));
  expect(long.at(-1)).toMatchObject({ start: 500, duration: 100 });
  // 1 + 39 × (1 + 50) = 1990.
  const loop = repeat(39, repeat(50, wait(0.1)));
  const p = project(loop, ...Array.from({ length: 10 }, () => wait(0.1)));
  expect(buildTimelineEntries(p)).toHaveLength(2000);
  expect(buildTimelineEntries(project(...p.actions, wait(0.1)))).toEqual([]);
  expect(buildTimelineEntries(project(repeat(42, repeat(50, createAction('audio_play')))))).toEqual([]);
});
