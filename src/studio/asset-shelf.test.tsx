// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { AssetShelf } from './AssetShelf';
import { uploadAsset } from './api';
import { createEmptyProject } from './core/project';
import { createAction } from './core/catalog';
import { compileProject } from './core/compiler';
import { audioClips } from './timeline-model';
import { projectHistory } from './project-history';
import { actionSignature, actionsToWorkspace } from './blocks/workspace-state';
import type { MediaAsset, Project } from './core/types';

vi.mock('./api', () => ({ uploadAsset: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const image: MediaAsset = { id: 'a'.repeat(64), name: '图片.png', kind: 'image', extension: 'png', width: 2, height: 2, bytes: 4 };
const voice: MediaAsset = { id: 'b'.repeat(64), name: '配音.wav', kind: 'audio', extension: 'wav', duration: 1, bytes: 4 };
const host = document.createElement('div'); document.body.appendChild(host);
let root = createRoot(host);
afterEach(async () => { await act(async () => root.unmount()); root = createRoot(host); vi.clearAllMocks(); });
const callbacks = () => ({ onProjectChange: vi.fn(), onError: vi.fn(), onClose: vi.fn(), onSelectObject: vi.fn() });
async function chooseFile(file = new File(['data'], 'fixture.wav')) {
  const input = host.querySelector('input')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
}

it('adds an explicitly bounded excerpt of a long source without extending an existing scene beyond its budget', async () => {
  const longVoice = { ...voice, duration: 720 };
  const waits = [120, 120, 120, 120, 110].map(duration => createAction('wait', { duration }));
  const project = { ...createEmptyProject(), assets: [longVoice], actions: waits };
  const props = callbacks();
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  const add = host.querySelector<HTMLButtonElement>('.om-asset-btn-track')!;
  expect(add.textContent).toContain('加入前 10 分钟');
  expect(host.textContent).toContain('原文件保持完整');
  await act(async () => add.click());
  expect(props.onError).not.toHaveBeenCalled();
  expect(props.onProjectChange).toHaveBeenCalledOnce();
  const next: Project = props.onProjectChange.mock.calls[0][0];
  expect(next.actions[0].fields).toMatchObject({ delay: 0, offset: 0, length: 600 });
  expect(audioClips(next)[0]).toMatchObject({ start: 0, duration: 600 });
  expect(next.actions.slice(1)).toEqual(waits);
  expect(next.assets).toEqual([longVoice]);
  expect(project.actions).toEqual(waits);
  expect(compileProject(next).diagnostics).toEqual([]);
  expect(compileProject(next).duration).toBe(600);
});

it.each([12, 600])('keeps complete playback for an audio source within the scene budget: %s seconds', async duration => {
  const shortVoice = { ...voice, duration };
  const project = { ...createEmptyProject(), assets: [shortVoice] };
  const props = callbacks();
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  expect(host.querySelector('.om-asset-trim-notice')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.om-asset-btn-track')!.click());
  expect(props.onError).not.toHaveBeenCalled();
  const next: Project = props.onProjectChange.mock.calls[0][0];
  expect(next.actions[0].fields.length).toBe(0);
  expect(audioClips(next)[0].duration).toBe(duration);
  expect(compileProject(next).diagnostics).toEqual([]);
});

for (const asset of [image, voice]) it(`rejects adding ${asset.kind} beyond the action limit without changing or closing the project`, async () => {
  const project = { ...createEmptyProject(), assets: [asset], actions: Array.from({ length: 500 }, () => createAction('wait', { duration: 0 })) };
  const props = callbacks();
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  await act(async () => host.querySelector<HTMLButtonElement>(asset.kind === 'image' ? '.om-asset-btn-primary' : '.om-asset-btn-track')!.click());
  expect(props.onProjectChange).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('500');
});

it('rejects an upload that would exceed the asset limit and retains the saved project', async () => {
  const project = { ...createEmptyProject(), assets: Array.from({ length: 100 }, (_, i) => ({ ...voice, id: i.toString(16).padStart(64, '0') })) };
  vi.mocked(uploadAsset).mockResolvedValue(voice);
  const props = callbacks();
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  await chooseFile();
  expect(props.onProjectChange).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('100');
});

it('does not commit a newly uploaded image if automatic object creation exceeds the limit', async () => {
  const project = { ...createEmptyProject(), actions: Array.from({ length: 500 }, () => createAction('wait', { duration: 0 })) };
  vi.mocked(uploadAsset).mockResolvedValue(image);
  const props = callbacks();
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  await chooseFile();
  expect(props.onProjectChange).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('500');
});

it('merges an upload into current edits and ignores a result after switching projects', async () => {
  let resolve!: (asset: MediaAsset) => void;
  vi.mocked(uploadAsset).mockImplementation(() => new Promise(done => { resolve = done; }));
  const props = callbacks();
  const initial = createEmptyProject();
  await act(async () => root.render(<AssetShelf project={initial} {...props} />));
  await chooseFile();
  const edited: Project = { ...initial, name: '编辑期间的新名字', actions: [createAction('wait')] };
  await act(async () => root.render(<AssetShelf project={edited} {...props} />));
  await act(async () => resolve(voice));
  expect(props.onProjectChange.mock.calls[0][0]).toMatchObject({ name: edited.name, actions: edited.actions, assets: [voice] });
  props.onProjectChange.mockClear();
  await chooseFile();
  await act(async () => root.render(<AssetShelf project={createEmptyProject()} {...props} />));
  await act(async () => resolve(voice));
  expect(props.onProjectChange).not.toHaveBeenCalled();
});

it('opens the upload chooser with Enter or Space and prevents duplicate uploads while pending', async () => {
  vi.mocked(uploadAsset).mockImplementation(() => new Promise(() => {}));
  await act(async () => root.render(<AssetShelf project={createEmptyProject()} {...callbacks()} />));
  const input = host.querySelector('input')!;
  const click = vi.spyOn(input, 'click');
  const dropzone = host.querySelector('[role="button"]')!;
  for (const key of ['Enter', ' ']) await act(async () => dropzone.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  expect(click).toHaveBeenCalledTimes(2);
  await chooseFile();
  await act(async () => dropzone.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(click).toHaveBeenCalledTimes(2);
  expect(dropzone.getAttribute('aria-disabled')).toBe('true');
});

const largeClips = (count: number, size: number) => Array.from({ length: count }, (_, index) =>
  ({ ...voice, id: String(index + 1).repeat(64), name: `clip${index + 1}.wav`, bytes: size * 1024 ** 2 }));

it.each([[2, 45], [1, 64]])('rejects a new %i + 1 asset set at %i MiB including the container overhead', async (count, size) => {
  const project = { ...createEmptyProject(), assets: largeClips(count, size) };
  const props = callbacks();
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  expect(host.querySelector('.om-asset-capacity')?.textContent).toContain('剩余');
  if (size === 64) expect(host.querySelector('.om-asset-capacity')?.textContent).toContain('剩余 63.99 MiB');
  const file = new File(['other'], 'another.wav');
  Object.defineProperty(file, 'size', { value: size * 1024 ** 2 });
  await chooseFile(file);
  expect(uploadAsset).not.toHaveBeenCalled();
  expect(props.onProjectChange).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('128 MB');
  expect(project.assets).toHaveLength(count);
});

it('rechecks the actual uploaded bytes and latest edits before changing anything', async () => {
  const project = { ...createEmptyProject(), assets: largeClips(1, 45) };
  const props = callbacks();
  let resolve!: (value: MediaAsset) => void;
  vi.mocked(uploadAsset).mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  await chooseFile();
  const edited = { ...project, assets: largeClips(2, 45) };
  await act(async () => root.render(<AssetShelf project={edited} {...props} />));
  await act(async () => resolve(largeClips(3, 45)[2]));
  expect(props.onProjectChange).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('128 MB');
});

it('merges an identical upload by ID even when a third distinct clip would exceed the budget', async () => {
  const project = { ...createEmptyProject(), assets: largeClips(2, 45) };
  const props = callbacks();
  vi.mocked(uploadAsset).mockResolvedValue({ ...project.assets[1], name: 'renamed.wav' });
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  await chooseFile();
  expect(props.onProjectChange.mock.calls[0][0].assets).toEqual(project.assets);
  expect(props.onError).not.toHaveBeenCalled();
});

it('relinks a lost original in an oversized legacy project without changing its manifest or adding an image', async () => {
  const file = new File(['data'], 'copy.png');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('data').buffer });
  const project = { ...createEmptyProject(), assets: [...largeClips(3, 45), image] };
  const props = callbacks();
  vi.mocked(uploadAsset).mockResolvedValue({ ...image, name: file.name });
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  vi.stubGlobal('crypto', { subtle: { digest: async () => new Uint8Array(32).fill(0xaa).buffer } });
  try { await chooseFile(file); }
  finally { vi.unstubAllGlobals(); }
  expect(uploadAsset).toHaveBeenCalledOnce();
  expect(props.onProjectChange).not.toHaveBeenCalled();
  expect(props.onError).not.toHaveBeenCalled();
  expect(host.textContent).toContain('已重新关联“图片.png”原件');
});

it('offers a full split backup for old projects and permits undoable, project-local removal only', async () => {
  const shared = largeClips(3, 45);
  const otherProject = { ...createEmptyProject(), assets: shared };
  const project = { ...createEmptyProject(), assets: shared };
  const props = callbacks();
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  expect(Array.from(host.querySelectorAll('.om-asset-volumes button'), el => el.textContent))
    .toEqual(['下载主卷', '下载素材卷 1', '下载素材卷 2']);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="从作品移除 clip1.wav"]')!.click());
  const result: Project = props.onProjectChange.mock.calls[0][0];
  expect(result.assets).toEqual(shared.slice(1));
  expect(otherProject.assets).toHaveLength(3);
  const edit = projectHistory({ present: project, past: [], future: [] }, { type: 'edit', value: result });
  expect(projectHistory(edit, { type: 'undo' }).present.assets).toEqual(shared);
  await act(async () => root.render(<AssetShelf project={result} {...props} />));
  expect(host.querySelector('.om-asset-volumes')).toBeNull();
});

it('protects assets referenced in nested actions, disabled branches and disconnected drafts', async () => {
  const [active, disabled, detached, unused, recoveryOnly] = largeClips(5, 1);
  const actions = [{ ...createAction('sequence'), children: [createAction('audio_play', { asset: active.id })] }];
  const blockly = actionsToWorkspace(actions) as { blocks: { blocks: unknown[] } };
  blockly.blocks.blocks.push(
    { type: 'anyvis2_sequence', disabledReasons: ['draft'], inputs: {
      BODY: { block: { type: 'anyvis2_audio_play', fields: { asset: disabled.id } } },
    } },
    { type: 'anyvis2_wait', next: { block: { type: 'anyvis2_audio_play', fields: { asset: detached.id } } } },
    { type: 'anyvis2_image_asset', fields: { asset: image.id } },
  );
  const recovery = { blocks: { blocks: [{ type: 'anyvis2_audio_play', fields: { asset: recoveryOnly.id } }] } };
  const workspace = { version: 1, actionSignature: actionSignature(actions), blockly, recovery };
  const project = { ...createEmptyProject(), assets: [active, disabled, detached, unused, image, recoveryOnly], actions, workspace };
  const props = callbacks();
  await act(async () => root.render(<AssetShelf project={project} {...props} />));
  expect(host.querySelectorAll('.om-asset-remove:disabled')).toHaveLength(5);
  expect(host.querySelectorAll('.om-asset-remove:enabled')).toHaveLength(1);
  await act(async () => host.querySelector<HTMLButtonElement>('.om-asset-remove:enabled')!.click());
  expect(props.onProjectChange.mock.calls[0][0].assets).toEqual([active, disabled, detached, image, recoveryOnly]);
  expect(props.onProjectChange.mock.calls[0][0].workspace).toEqual(workspace);
});
