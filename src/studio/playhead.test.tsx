// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import StudioApp from './StudioApp';
import { createAction } from './core/catalog';
import { createEmptyProject } from './core/project';
import { AUTHORING_PROTOCOL } from './core/protocol';
import { readCurrent, saveProject } from './storage';
import { revisionOf } from './render-revision';
import type { VideoPreview } from './previews';

vi.mock('./blocks/StudioBlocks', () => ({ StudioBlocks: () => <div /> }));
const { preview } = vi.hoisted(() => ({ preview: vi.fn<() => VideoPreview | null>() }));
vi.mock('./previews', () => ({ builtinPreview: preview }));
let seekFromRuler: (time: number) => boolean;
// Keep StudioApp and Timeline real; jsdom cannot lay out virtualized tracks.
vi.mock('@xzdarcy/react-timeline-editor', () => ({
  Timeline: ({ onClickTimeArea }: { onClickTimeArea: typeof seekFromRuler }) => {
    seekFromRuler = onClickTimeArea;
    return <div className="timeline-editor" />;
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  localStorage.clear();
  saveProject({ ...createEmptyProject(), actions: [createAction('wait', { duration: 4 })] });
  preview.mockReturnValue(null);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ available: false }), { status: 200 })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const timecode = () => host.querySelector('.tl-timecode')?.textContent;
async function mount(withVideo = false, currentVideo = false) {
  if (withVideo) preview.mockReturnValue({ url: '/test.mp4', revision: currentVideo ? revisionOf(readCurrent()!) : 'previous', quality: 'preview', format: 'mp4' });
  await act(async () => root.render(<StudioApp />));
  await openTimeline();
}
async function openTimeline() {
  const tab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent?.includes('时间轴'))!;
  await act(async () => { tab.click(); });
  await act(async () => { await vi.dynamicImportSettled(); });
}
async function metadata(duration = 2) {
  const video = host.querySelector('video')!;
  Object.defineProperty(video, 'duration', { configurable: true, value: duration });
  await act(async () => video.dispatchEvent(new Event('loadedmetadata')));
  return video;
}

function mockRender(url: string) {
  vi.stubGlobal('fetch', vi.fn(async (path: string, request?: RequestInit) => {
    if (path === '/api/health') return Response.json({ available: true, authoringProtocol: AUTHORING_PROTOCOL });
    if (path === '/api/session') return Response.json({ token: 'test' });
    if (path === '/api/render') return Response.json({ id: 'rendered', status: 'done', videoUrl: url, revision: JSON.parse(String(request?.body)).revision });
    throw new Error(`Unexpected request: ${path}`);
  }));
}
async function renderPreview() {
  await act(async () => host.querySelector<HTMLButtonElement>('.preview-button')!.click());
}

it('moves the editing playhead and adds a marker before the first render', async () => {
  await mount();
  expect(host.querySelector('video')).toBeNull();
  await act(async () => { seekFromRuler(1.5); });
  expect(timecode()).toBe('00:01:15');
  await act(async () => button('添加时间轴标记').click());
  expect(host.querySelector('.tmb-timecode')?.textContent).toBe('01:15');
});

it('keeps the editing cursor beyond an older preview after its paused seek event', async () => {
  await mount(true);
  const video = await metadata(2);
  await act(async () => { seekFromRuler(3.5); });
  expect(video.currentTime).toBe(2);
  await act(async () => video.dispatchEvent(new Event('timeupdate')));
  expect(timecode()).toBe('00:03:15');
  await act(async () => button('添加时间轴标记').click());
  expect(host.querySelector('.tmb-timecode')?.textContent).toBe('03:15');
});

it.each([1.5, 3.5])('keeps a %s second ruler seek made before metadata, including the next marker', async seconds => {
  await mount(true);
  await act(async () => { seekFromRuler(seconds); });
  const video = host.querySelector('video')!;
  await act(async () => video.dispatchEvent(new Event('timeupdate')));
  await metadata(2);
  await act(async () => video.dispatchEvent(new Event('timeupdate')));
  expect(video.currentTime).toBe(Math.min(seconds, 2));
  await act(async () => button('添加时间轴标记').click());
  expect(host.querySelector('.tmb-timecode')?.textContent).toBe(`0${Math.floor(seconds)}:15`);
});

it('preserves the edit position through the first render and the new video loading', async () => {
  mockRender('/first.mp4');
  await mount();
  await act(async () => { seekFromRuler(3.5); });
  await renderPreview();
  expect(timecode()).toBe('00:03:15');
  expect((await metadata(4)).currentTime).toBe(3.5);
});

it('ignores events from a replaced preview and restores a detached cursor on the longer preview', async () => {
  mockRender('/updated.mp4');
  await mount(true);
  const old = await metadata(2);
  await act(async () => { seekFromRuler(3.5); });
  await renderPreview();
  expect(host.querySelector('video')?.getAttribute('src')).toBe('/updated.mp4');
  await act(async () => {
    old.currentTime = 0;
    old.dispatchEvent(new Event('loadedmetadata'));
    old.dispatchEvent(new Event('pause'));
  });
  expect(timecode()).toBe('00:03:15');
  expect((await metadata(4)).currentTime).toBe(3.5);
});

it('keeps playback running when a render returns the same cached video', async () => {
  mockRender('/test.mp4');
  await mount(true);
  const video = await metadata(4);
  video.currentTime = 1.5;
  await act(async () => video.dispatchEvent(new Event('play')));
  await renderPreview();
  expect(host.querySelector('video')).toBe(video);
  expect(timecode()).toBe('00:01:15');
  expect(button('暂停播放')).toBeTruthy();
});

it('starts another work at zero even when it shares the previous preview URL', async () => {
  await mount(true);
  const old = await metadata(4);
  await act(async () => { seekFromRuler(1.5); });
  await act(async () => button('我的作品').click());
  const create = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('新建作品'))!;
  await act(async () => create.click());
  await openTimeline();
  const video = await metadata(4);
  expect(video).not.toBe(old);
  expect(video.currentTime).toBe(0);
  expect(timecode()).toBe('00:00:00');
});

it('returns the main preview to the presentation exit time and restores focus', async () => {
  await mount(true, true);
  const video = await metadata(4);
  const trigger = button('演播模式'); trigger.focus();
  await act(async () => trigger.click());
  const presentation = host.querySelector<HTMLVideoElement>('.presentation-stage video')!;
  presentation.currentTime = 1.5;
  await act(async () => button('退出演播').click());
  expect(host.querySelector('.presentation-overlay')).toBeNull();
  expect(video.currentTime).toBe(1.5);
  expect(timecode()).toBe('00:01:15');
  expect(document.activeElement).toBe(trigger);
});

it('follows real video playback and the final frame after timeline seeking', async () => {
  await mount(true);
  const video = await metadata(2);
  await act(async () => { seekFromRuler(3.5); });
  Object.defineProperty(video, 'paused', { configurable: true, value: false });
  video.currentTime = 0;
  await act(async () => video.dispatchEvent(new Event('play')));
  expect(timecode()).toBe('00:00:00');
  video.currentTime = 0.5;
  await act(async () => video.dispatchEvent(new Event('timeupdate')));
  expect(timecode()).toBe('00:00:15');
  Object.defineProperty(video, 'paused', { configurable: true, value: true });
  video.currentTime = 2;
  await act(async () => video.dispatchEvent(new Event('ended')));
  expect(timecode()).toBe('00:02:00');
});

it('uses the actual stopped frame when pause follows the last periodic update', async () => {
  await mount(true);
  const video = await metadata(2);
  Object.defineProperty(video, 'paused', { configurable: true, value: false });
  video.currentTime = 0.5;
  await act(async () => video.dispatchEvent(new Event('timeupdate')));
  expect(timecode()).toBe('00:00:15');
  // pause() sets paused synchronously; its final media events arrive later.
  Object.defineProperty(video, 'paused', { configurable: true, value: true });
  video.currentTime = 0.7;
  await act(async () => {
    video.dispatchEvent(new Event('timeupdate'));
    video.dispatchEvent(new Event('pause'));
  });
  expect(timecode()).toBe('00:00:21');
});

it.each([
  { id: 'old', status:'queued', revision:'wrong-revision' },
  { id: '', status:'queued' },
  { id: 'broken', status:'done' },
  { id: 'unknown', status:'submitted' },
])('ends a malformed current render request and permits a retry ($id)', async invalid => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/health') return Response.json({ available: true, authoringProtocol: AUTHORING_PROTOCOL });
    if (url === '/api/session') return Response.json({ token:'test' });
    return Response.json({ revision: revisionOf(readCurrent()!), ...invalid });
  }));
  await mount();
  await renderPreview();
  expect(host.querySelector<HTMLButtonElement>('.preview-button')!.disabled).toBe(false);
  expect(host.querySelector('.diagnostic-list')?.textContent).toContain('重试');
  mockRender('/retry.mp4');
  await renderPreview();
  expect(host.querySelector('video')?.getAttribute('src')).toBe('/retry.mp4');
});

it.each(['preview', 'final'] as const)('reuses the current %s when auto preview is enabled and renders the next edit', async quality => {
  mockRender('/edited.mp4');
  preview.mockReturnValue({ url: '/current.mp4', revision: revisionOf(readCurrent()!), quality, format: 'mp4' });
  await mount();
  const auto = host.querySelector<HTMLInputElement>('.auto-preview input')!;
  await act(async () => auto.click());
  const renders = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/render');
  vi.useFakeTimers();
  try {
    await act(async () => auto.click());
    await act(async () => { seekFromRuler(2); await vi.advanceTimersByTimeAsync(1600); });
    expect(renders()).toHaveLength(0);
    expect(host.querySelector('video')!.getAttribute('src')).toBe('/current.mp4');
    await act(async () => button('等待').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(renders()).toHaveLength(1);
    expect(host.querySelector('video')!.getAttribute('src')).toBe('/edited.mp4');
  } finally { vi.useRealTimers(); }
});

it('rejects a polling response for a different job even at the same revision', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/health') return Response.json({ available: true, authoringProtocol: AUTHORING_PROTOCOL });
    if (url === '/api/session') return Response.json({ token: 'test' });
    const revision = revisionOf(readCurrent()!);
    if (url === '/api/render') return Response.json({ id: 'live', status: 'queued', revision });
    if (url === '/api/jobs/live') return Response.json({ id: 'other', status: 'done', revision, videoUrl: '/wrong.mp4' });
    throw Error('unexpected request ' + url);
  }));
  await mount();
  vi.useFakeTimers();
  try {
    await renderPreview();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(host.querySelector('video')).toBeNull();
    expect(host.querySelector('.diagnostic-list')?.textContent).toContain('重试');
    expect(host.querySelector<HTMLButtonElement>('.preview-button')!.disabled).toBe(false);
  } finally { vi.useRealTimers(); }
});

it('reprobes the runtime on manual checks, keeps the playhead and clears the obsolete environment error', async () => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url:string, opts:RequestInit={}) => {
    if (url==='/api/session') return Response.json({token:'test'});
    if (url==='/api/health') {
      requests.push(opts.method || 'GET');
      return Response.json({available:opts.method==='POST',authoringProtocol:AUTHORING_PROTOCOL});
    }
    throw Error('unexpected request');
  }));
  await mount();
  await act(async()=>{seekFromRuler(1.5);});
  await renderPreview();
  expect(host.textContent).toContain('渲染引擎尚未就绪');
  await act(async()=>host.querySelector<HTMLButtonElement>('.engine-status button')!.click());
  expect(requests).toEqual(['GET','POST']);
  expect(host.textContent).toContain('已连接');
  expect(host.textContent).not.toContain('渲染引擎尚未就绪');
  expect(timecode()).toBe('00:01:15');
});
