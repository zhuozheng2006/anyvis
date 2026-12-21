// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import chapterFile from '../../examples/geometry-topology/codex/chapter-03.anyvis.json';
import { Timeline } from './Timeline';
import { createAction } from './core/catalog';
import { createEmptyProject, validateProject } from './core/project';
import type { Action, Project } from './core/types';

// Leave selection, search, the inspector and both navigation views connected.
vi.mock('@xzdarcy/react-timeline-editor', () => ({
  Timeline: ({ editorData, getActionRender }: {
    editorData: { id: string; actions: { id: string }[] }[];
    getActionRender: (action: { id: string }, row: { id: string }) => ReactNode;
  }) => <div className="timeline-editor">{editorData.flatMap(row => row.actions.map(action =>
    <div key={action.id} className="timeline-editor-action">{getActionRender(action, row)}</div>))}</div>,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.body.appendChild(document.createElement('div')); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const projectWith = (...actions: Action[]) => ({ ...createEmptyProject(), actions });

function mount(initialProject: Project, initialTime = 0) {
  const onChange = vi.fn(), onSelect = vi.fn(), onSeek = vi.fn(), onShowBlocks = vi.fn(), onError = vi.fn();
  function Parent({ view = 0 }: { view?: number }) {
    const [project, setProject] = useState(initialProject);
    const [time, setTime] = useState(initialTime);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [occurrence, setOccurrence] = useState<string>();
    return <Timeline key={view} project={project} time={time} selectedId={selectedId} selectedIds={selectedIds}
      initialOccurrence={occurrence} onOccurrenceChange={setOccurrence}
      onChange={p => { onChange(p); setProject(p); }} onSeek={t => { onSeek(t); setTime(t); }}
      onSelect={id => { onSelect(id); setSelectedId(id); }} onSelectIds={setSelectedIds}
      onShowBlocks={onShowBlocks} onError={onError} />;
  }
  act(() => root.render(<Parent />));
  const reopen = () => act(() => root.render(<Parent view={1}/>));
  return { onChange, onSelect, onSeek, onShowBlocks, onError, reopen };
}

const get = (selector: string) => host.querySelector<HTMLElement>(selector)!;
const click = (selector: string) => act(() => get(selector).click());
const selectedRow = '.tl-child-row[aria-pressed="true"]';
function key(target: HTMLElement, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  act(() => { target.dispatchEvent(event); });
  return event;
}
function search(query: string) {
  const input = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
  act(() => input.focus());
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}

it('labels repeated audio tracks and explains that mute applies to the shared definition', () => {
  const cue = createAction('audio_play', { name: '讲解', muted: 'no', length: 0.5 });
  const { onChange } = mount(projectWith({ ...createAction('repeat', { count: 3 }), children: [cue, createAction('wait')] }));
  const buttons = host.querySelectorAll<HTMLButtonElement>('.tl-track-mute-btn');
  expect(buttons).toHaveLength(3);
  expect(buttons[1].closest('.tl-track-label')?.textContent).toContain('第 2 轮');
  expect(buttons[1].getAttribute('aria-label')).toContain('所有轮次');
  expect(onChange).not.toHaveBeenCalled();
  act(() => buttons[1].click());
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(host.querySelectorAll('.tl-track-mute-btn[aria-label^="取消静音"]')).toHaveLength(3);
});

it('opens a real chapter shot, seeks to its child and returns with the correct root highlighted', () => {
  const { onChange, onSelect, onSeek, onShowBlocks } = mount(validateProject(chapterFile));
  key(get('.tl-editor'), '/');
  expect(document.activeElement).toBe(get('[role="combobox"]'));
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(12);
  key(search('３．０７'), 'Enter');
  expect(get('.tl-shot header').textContent).toContain('3.07 一圈为什么不能变成两圈？');
  expect(host.querySelectorAll('.tl-child-row')).toHaveLength(28);
  expect(onSeek).toHaveBeenLastCalledWith(150);
  click('.tl-child-row[data-action-id="c3s7_s11"]');
  expect(onSelect).toHaveBeenLastCalledWith('c3s7_s11');
  expect(onSeek).toHaveBeenLastCalledWith(162);
  expect(get('.tl-child-axis input').getAttribute('aria-valuetext')).toBe('02:42:00');
  click('[aria-label="定位到积木"]');
  click('[aria-label="定位镜头积木"]');
  expect(onShowBlocks.mock.calls).toEqual([['c3s7_s11'], ['c3s7_sequence']]);
  click('[aria-label="返回全章总览"]');
  expect(host.querySelector('.tl-shot')).toBeNull();
  expect(get('.tl-overview-shot[aria-pressed="true"]').dataset.rootId).toBe('c3s7_sequence');
  expect(get('.tl-timecode').textContent).toBe('02:42:00');
  expect(onChange).not.toHaveBeenCalled();
});

it('ignores IME confirmation, handles an empty result and closes search before the shot on Escape', () => {
  const child = createAction('text', { name: '片头', text: '春天来了' });
  const { onSeek, onSelect } = mount(projectWith({ ...createAction('sequence', { label: '第一幕' }), children: [child] }));
  const input = search('春天');
  key(input, 'Enter', { isComposing: true });
  key(input, 'Enter', { keyCode: 229 });
  expect(input.getAttribute('aria-expanded')).toBe('true');
  expect(onSelect).not.toHaveBeenCalled();
  click('[role="option"]');
  expect(get(selectedRow).dataset.actionId).toBe(child.id);
  search('片头');
  expect(get('[role="option"]').dataset.actionId).toBe(child.id);
  search('没有这个字幕');
  key(input, 'Enter');
  expect(get('.tl-search-popup').textContent).toContain('没有匹配');
  expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  click('[aria-label="清空时间轴搜索"]');
  expect(input.value).toBe('');
  expect(get('[role="option"]').textContent).toContain('第一幕');
  key(input, 'Escape');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(document.activeElement).toBe(get(selectedRow));
  key(document.activeElement as HTMLElement, 'Escape');
  expect(host.querySelector('.tl-shot')).toBeNull();
  expect(onSeek).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledTimes(1);
});

it('locates a child after dynamic code without inventing a time or moving the playhead', () => {
  const child = createAction('text', { name: '结束语' });
  const shot = { ...createAction('sequence'), children: [createAction('code'), child] };
  const { onSeek, onShowBlocks } = mount(projectWith(createAction('wait', { duration: 5 }), shot), 3);
  const input = search('结束语');
  expect(get('[role="option"] time').textContent).toBe('时间未知');
  key(input, 'Enter');
  expect(get(selectedRow).textContent).toContain('开始未知');
  expect(host.querySelector('.tl-child-axis input')).toBeNull();
  expect(get('.tl-timecode').textContent).toBe('00:03:00');
  click('[aria-label="定位到积木"]');
  expect(onShowBlocks).toHaveBeenCalledWith(child.id);
  expect(onSeek).not.toHaveBeenCalled();
});

it('keeps the chosen occurrence of a shared action across search, row selection and reopening', () => {
  const wait = createAction('wait', { duration: 2 });
  const { onSeek, onSelect } = mount(projectWith({ ...createAction('repeat', { count: 3 }), children: [wait] }));
  const input = search('等待');
  key(input, 'ArrowDown');
  const active = get('[role="option"][aria-selected="true"]');
  expect(input.getAttribute('aria-activedescendant')).toBe(active.id);
  expect(active.textContent).toContain('第 2 轮');
  key(input, 'Enter');
  expect(get(selectedRow).textContent).toContain('第 2 轮');
  expect(get('.tl-shared').textContent).toContain('修改参数会影响所有轮次');
  expect(onSeek).toHaveBeenLastCalledWith(2);
  click('.tl-child-row:last-child');
  expect(onSeek).toHaveBeenLastCalledWith(4);
  click('[aria-label="返回全章总览"]');
  click('.tl-expand');
  expect(host.querySelectorAll(selectedRow)).toHaveLength(1);
  expect(get(selectedRow).textContent).toContain('第 3 轮');
  expect(onSelect).toHaveBeenLastCalledWith(wait.id);
  expect(onSeek).toHaveBeenLastCalledWith(4);
});

it('guards structural shortcuts on child selections even after returning to the top-level tracks', () => {
  const wait = createAction('wait', { duration: 4 });
  const shot = { ...createAction('sequence'), children: [wait] };
  const { onChange, onError } = mount(projectWith(shot));
  key(search('等待'), 'Enter');
  for (const shortcut of ['Delete', 'Backspace', 'c', 'D']) {
    expect(key(get(selectedRow), shortcut).defaultPrevented).toBe(true);
  }
  expect(host.querySelector('[aria-label="删除所选片段"]')).toBeNull();
  click('[aria-label="返回全章总览"]');
  expect(key(get('.tl-expand'), 'Delete').defaultPrevented).toBe(true);
  expect(get('.tl-status').textContent).toContain('请在积木中调整子动作的结构');
  expect(onChange).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

it('keeps the exact repeat occurrence across view changes even when the playhead moved', () => {
  const child = createAction('wait', { duration: 1 });
  const { reopen } = mount(projectWith({ ...createAction('repeat', { count: 3 }), children: [child] }));
  const input = search('等待');
  key(input, 'ArrowDown');
  key(input, 'Enter');
  key(get(selectedRow), 'ArrowLeft');
  expect(get('.tl-timecode').textContent).toBe('00:00:29');
  reopen();
  expect(get(selectedRow).textContent).toContain('第 2 轮');
  expect(get('.tl-timecode').textContent).toBe('00:00:29');
});

it('excludes a retained child from batch edits while allowing top-level audio and animation', () => {
  const child = createAction('wait', { duration: 1 });
  const repeat = { ...createAction('repeat', { count: 3 }), children: [child] };
  const wait = createAction('wait', { duration: 2 });
  const voice = createAction('audio_play', { name: '讲解' });
  const { onChange } = mount(projectWith(repeat, wait, voice));
  key(search('等待'), 'Enter');
  click('[aria-label="返回全章总览"]');
  const shiftClick = (id: string) => act(() => {
    get('[data-action-id="' + id + '"].tl-item').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  });
  shiftClick(wait.id);
  expect(host.querySelector('.tl-batch-bar')).toBeNull();
  shiftClick(voice.id);
  expect(get('.tl-batch-count').textContent).toContain('2 个片段');
  click('[aria-label="批量加速所选片段 2x"]');
  expect(onChange.mock.calls[0][0].actions[0]).toEqual(repeat);
  expect(onChange.mock.calls[0][0].actions[1].fields.duration).toBe(1);
  click('[aria-label="批量删除所选片段"]');
  expect(onChange.mock.calls[1][0].actions).toEqual([repeat]);
});

it('switches to another shot from a result beyond the initial search page', () => {
  const sequence = (label: string) => ({
    ...createAction('sequence', { label }),
    children: Array.from({ length: 30 }, () => createAction('wait', { duration: 1 })),
  });
  const first = sequence('上半场'), second = sequence('下半场');
  const { onSeek, onSelect } = mount(projectWith(first, second));
  key(search('上半场'), 'Enter');
  expect(get('.tl-shot').dataset.rootId).toBe(first.id);
  search('等待');
  const list = get('[role="listbox"]');
  expect(list.children).toHaveLength(50);
  expect(list.firstElementChild?.getAttribute('aria-setsize')).toBe('60');
  act(() => { list.dispatchEvent(new Event('scroll')); });
  expect(list.children).toHaveLength(60);
  click('[role="option"]:last-child');
  const last = second.children.at(-1)!;
  expect(get('.tl-shot').dataset.rootId).toBe(second.id);
  expect(get(selectedRow).dataset.actionId).toBe(last.id);
  expect(onSelect).toHaveBeenLastCalledWith(last.id);
  expect(onSeek).toHaveBeenLastCalledWith(59);
});
