// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import chapterFile from '../../examples/geometry-topology/codex/chapter-03.anyvis.json';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAction } from './core/catalog';
import { createEmptyProject, validateProject } from './core/project';
import type { Project } from './core/types';
import { buildTimelineEntries } from './timeline-navigation';
import { TimelineOverview } from './TimelineOverview';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const chapter = validateProject(chapterFile);
let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.body.appendChild(document.createElement('div')); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

function show(project: Project, duration: number, time = 0, selectedRootId: string | null = null) {
  const entries = buildTimelineEntries(project);
  const props = {
    entries, markers: project.scene.markers ?? [], duration, time, visibleStart: time, visibleEnd: time + 25,
    selectedRootId, onChoose: vi.fn(), onSeek: vi.fn(),
  };
  const onKey = vi.fn();
  act(() => root.render(<div onKeyDown={onKey}><TimelineOverview {...props}/></div>));
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('.tl-overview-shot')];
  return { ...props, entries: entries.filter(entry => !entry.depth), buttons, onKey };
}

it('maps all 12 shots and the last frame boundary of the chapter to the full width', () => {
  const { buttons, entries, onChoose, onSeek } = show(chapter, 300, 150, chapter.actions[6].id);
  expect(buttons).toHaveLength(12);
  expect(buttons.map(b => b.querySelector('b')!.textContent)).toEqual(entries.map(e => e.title.split(' ')[0]));
  expect(buttons[6].getAttribute('aria-label')).toContain('3.07 一圈为什么不能变成两圈？');
  expect(buttons[6].title).toContain('02:30 – 02:55');
  expect(buttons[6].getAttribute('aria-pressed')).toBe('true');
  expect(parseFloat(buttons[6].style.left)).toBeCloseTo(50);
  expect(parseFloat(buttons[11].style.left) + parseFloat(buttons[11].style.width)).toBeCloseTo(100);
  expect(host.querySelector<HTMLElement>('.tl-overview-head')!.style.left).toBe('50%');
  expect(parseFloat(host.querySelector<HTMLElement>('.tl-overview-range')!.style.width)).toBeCloseTo(100 / 12);
  expect(host.querySelector('.tl-overview-end')!.textContent).toContain('05:00 · 300 秒');
  expect(onChoose).not.toHaveBeenCalled();
  act(() => buttons[6].click());
  expect(onChoose).toHaveBeenCalledExactlyOnceWith(entries[6]);
  expect(onSeek).not.toHaveBeenCalled();
});

it('browses by keyboard without sending edit shortcuts to the underlying timeline', () => {
  const { buttons, entries, onChoose, onSeek, onKey } = show(chapter, 300);
  const press = (key: string) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  expect(buttons.filter(b => !b.tabIndex)).toEqual([buttons[0]]);
  act(() => buttons[0].focus());
  press('End');
  expect(document.activeElement).toBe(buttons[11]);
  press('Home');
  for (let i = 0; i < 6; i++) press('ArrowRight');
  expect(document.activeElement).toBe(buttons[6]);
  expect(buttons.filter(b => !b.tabIndex)).toEqual([buttons[6]]);
  expect(host.querySelector('.tl-overview-caption')!.textContent).toContain(entries[6].title);
  press('Delete');
  expect(onKey).not.toHaveBeenCalled();
  press('/');
  expect(onKey).toHaveBeenCalledOnce();
  expect(onChoose).not.toHaveBeenCalled();
  expect(onSeek).not.toHaveBeenCalled();
});

it('preserves proportional shot widths, accurate marker positions and clamped viewport at 600 seconds', () => {
  const project = createEmptyProject();
  project.actions = [createAction('wait', { duration: 100 }), {
    ...createAction('repeat', { count: 5 }), children: [createAction('wait', { duration: 100 })],
  }];
  project.scene.markers = [{ id: 'mid', time: 150, label: '中段' }, { id: 'outside', time: 700, label: '超出' }];
  const { buttons, onSeek, onChoose } = show(project, 600, 590);
  expect(parseFloat(buttons[0].style.width)).toBeCloseTo(100 / 6);
  expect(parseFloat(buttons[1].style.width)).toBeCloseTo(500 / 6);
  const markers = host.querySelectorAll<HTMLElement>('.tl-overview-marker');
  expect(markers).toHaveLength(1);
  expect(markers[0].style.left).toBe('25%');
  expect(markers[0].title).toContain('中段');
  expect(parseFloat(host.querySelector<HTMLElement>('.tl-overview-range')!.style.width)).toBeCloseTo(10 / 6);
  expect(host.querySelector('.tl-overview-end')!.textContent).toContain('10:00 · 600 秒');
  const input = host.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '300');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(onSeek).toHaveBeenCalledExactlyOnceWith(300);
  expect(onChoose).not.toHaveBeenCalled();
});

it('does not assign a time to code or following actions and does not invent a full scene length', () => {
  const project = createEmptyProject();
  project.actions = [createAction('code'), createAction('wait')];
  expect(show(project, 0).buttons).toHaveLength(0);
  expect(host.textContent).toContain('时长未知');
  expect(host.querySelector('input')).toBeNull();
  project.actions.unshift(createAction('wait', { duration: 1.25 }));
  expect(show(project, 1.25).buttons).toHaveLength(1);
  expect(host.querySelector('.tl-overview-end')!.textContent).toContain('已知 00:01.25');
});

it('keeps a delayed audio cue and zero-duration events out of the visual hit targets', () => {
  const project = createEmptyProject();
  project.assets = [{ kind: 'audio', id: 'f'.repeat(64), name: '声音.ogg', bytes: 1200, duration: 4, extension: 'ogg' }];
  project.actions = [createAction('circle', { appear: 'none' }),
    createAction('audio_play', { asset: project.assets[0].id, delay: 1, length: 2 }), createAction('wait', { duration: 5 })];
  const { buttons } = show(project, 5);
  expect(buttons).toHaveLength(1);
  expect(buttons[0].style.width).toBe('100%');
  const clip = host.querySelector<HTMLElement>('.tl-overview-audio')!;
  expect([clip.style.left, clip.style.width]).toEqual(['20%', '40%']);
});

it('combines overlapping nested and repeated cues without covering the top-level shots', () => {
  const project = createEmptyProject();
  const asset = 'a'.repeat(64);
  project.assets = [{ kind: 'audio', id: asset, name: '介绍.ogg', bytes: 1200, duration: 4, extension: 'ogg' }];
  project.actions = [{ ...createAction('sequence', { label: '第一镜' }), children: [
    createAction('audio_play', { asset, name: '甲', delay: 1, length: 2 }),
    { ...createAction('repeat', { count: 2 }), children: [
      createAction('audio_play', { asset, name: '乙', length: 1 }), createAction('wait', { duration: 1 }),
    ] },
    createAction('audio_play', { asset, name: '丙', length: 3, muted: 'yes' }),
    createAction('wait', { duration: 3 }),
  ] }];
  const { buttons } = show(project, 5);
  expect(buttons).toHaveLength(1);
  expect(buttons[0].title).toContain('第一镜');
  const spans = host.querySelectorAll<HTMLElement>('.tl-overview-audio');
  expect(spans).toHaveLength(1);
  expect([spans[0].style.left, spans[0].style.width]).toEqual(['0%', '60%']);
});
