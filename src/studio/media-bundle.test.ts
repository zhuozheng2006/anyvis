import { afterEach, expect, it, vi } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import * as api from './api';
import { createEmptyProject } from './core/project';
import { projectFileBytes } from './storage';
import { assetVolumes, BUNDLE_LIMIT, bundleCapacity, checkAssetAddition, downloadProjectBundle, importProjectBundle, packProject, packProjectPart, preflightAsset, unpackProject } from './media-bundle';
import { createAction } from './core/catalog';
import { assetPath } from './core/assets';
import type { MediaAsset } from './core/types';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('saves an unfinished draft but refuses to call it a runnable source export', () => {
  const p = createEmptyProject();
  p.actions = [createAction('shift', { target: '不存在' })];
  expect(JSON.parse(new TextDecoder().decode(projectFileBytes(p)))).toEqual(p);
  const draft = unpackProject(packProject(p, {}));
  expect(draft.project).toEqual(p);
  expect(draft.files['scene.py']).toBeUndefined();
  expect(() => packProject(p, {}, { requireSource: true })).toThrow('不存在');
});
it('rejects invalid source before fetching media or starting a download', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    const p = createEmptyProject(); p.actions = [createAction('shift', { target: '不存在' })];
    await expect(downloadProjectBundle(p, { requireSource: true })).rejects.toThrow('不存在');
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});
it('refuses to export a project JSON larger than the importer accepts', () => {
  expect(() => packProject({ ...createEmptyProject(), workspace: { oversized: 'x'.repeat(8 * 1024 * 1024) } }, {})).toThrow('8 MB');
});
it('reports a schema error before saving JSON or ZIP while keeping the capacity display usable', () => {
  const project = { ...createEmptyProject(), actions: [createAction('text', { text: '字'.repeat(4001) })] };
  expect(() => bundleCapacity(project)).not.toThrow();
  expect(() => projectFileBytes(project)).toThrow(/内容.*太长/);
  expect(() => packProject(project, {})).toThrow(/内容.*太长/);
});
it('roundtrips the editable project, original media and runnable source together', () => {
  const asset = { id: 'a'.repeat(64), name: '主角.png', kind: 'image' as const, extension: 'png', width: 2, height: 2, bytes: 4 };
  const p = { ...createEmptyProject(), assets: [asset] }, path = `assets/${asset.id}.png`, image = new Uint8Array([1, 2, 3, 4]);
  p.scene.markers = [{ id: 'chapter', time: 1.25, label: '证明开始', color: '#38bdf8' }];
  const unpacked = unpackProject(packProject(p, { [path]: image }));
  expect(unpacked.project).toEqual(p); expect(unpacked.files[path]).toEqual(image);
  expect(unpacked.files['scene.py']).toBeDefined();
  expect(() => packProject(p, {})).toThrow('素材缺失');
});
it('rejects traversal, oversized expanded entries and missing referenced assets before import', () => {
  const project = strToU8(JSON.stringify(createEmptyProject()));
  expect(() => unpackProject(zipSync({ 'project.anyvis.json': project, '../escape.py': strToU8('bad') }))).toThrow('无效路径');
  expect(() => unpackProject(zipSync({ 'scene.py': strToU8('bad') }))).toThrow('缺少项目');
  const p = { ...createEmptyProject(), assets: [{ id: 'b'.repeat(64), name: '配音.wav', kind: 'audio', extension: 'wav', duration: 1, bytes: 10 }] };
  expect(() => unpackProject(zipSync({ 'project.anyvis.json': strToU8(JSON.stringify(p)) }))).toThrow('素材缺失');
});

const MiB = 1024 ** 2;
const wav = (digit: string, bytes: number): MediaAsset => ({
  id: digit.repeat(64), name: '配音.wav', kind: 'audio', extension: 'wav', duration: 3.2, bytes,
});

it('counts original bytes, filenames, metadata, README and Python exactly as stored', () => {
  const voice = wav('a', 1200);
  const image: MediaAsset = { id: 'b'.repeat(64), kind: 'image', name: '校徽.png', extension: 'png', width: 60, height: 40, bytes: 42 };
  for (const target of ['配音', '尚未创建']) {
    const project = { ...createEmptyProject(), assets: [voice, image], actions: [
      createAction('audio_play', { asset: voice.id, name: '配音' }), createAction('audio_stop', { target }),
    ] };
    const contents = Object.fromEntries(project.assets.map(a => [assetPath(a), new Uint8Array(a.bytes)]));
    expect(bundleCapacity(project).bytes).toBe(packProject(project, contents).length);
  }
});

it('accepts exactly 128 MiB, rejects a byte more and does not fetch media for an oversized bundle', async () => {
  const project = { ...createEmptyProject(), assets: [wav('a', 64 * MiB), wav('b', 64 * MiB)] };
  const fetch = vi.spyOn(globalThis, 'fetch');
  expect(assetVolumes(project)).toHaveLength(2);
  expect(() => checkAssetAddition(project)).toThrow('128 MB');
  await expect(downloadProjectBundle(project)).rejects.toThrow('分卷备份');
  expect(fetch).not.toHaveBeenCalled();
  project.assets[1].bytes += bundleCapacity(project).remaining;
  expect(bundleCapacity(project)).toMatchObject({ bytes: BUNDLE_LIMIT, remaining: 0 });
  expect(() => checkAssetAddition(project)).not.toThrow();
  project.assets[1].bytes++;
  expect(() => checkAssetAddition(project)).toThrow('128 MB');
  // The manifest is moved into the main ZIP when splitting the archive.
  expect(assetVolumes(project)).toHaveLength(1);
});

async function hashedVoice(content: string) {
  const id = Buffer.from(await crypto.subtle.digest('SHA-256', strToU8(content))).toString('hex');
  return { ...wav('a', strToU8(content).length), id };
}

it('allows identical content to be re-uploaded at capacity without charging the same asset twice', async () => {
  const original = await hashedVoice('DATA');
  const project = { ...createEmptyProject(), assets: [wav('a', 64 * MiB), wav('b', 64 * MiB), original] };
  project.assets[1].bytes += bundleCapacity(project).remaining;
  await expect(preflightAsset(project, new File(['DATA'], 'renamed.wav'))).resolves.toBeUndefined();
  await expect(preflightAsset(project, new File(['data'], 'renamed.wav'))).rejects.toThrow('128 MB');
});

const zipFile = (data: Uint8Array) => new File([data], '素材.anyvis.zip');
async function splitExample() {
  const voice = await hashedVoice('DATA');
  const project = { ...createEmptyProject(), assets: [voice], actions: [createAction('audio_play', { asset: voice.id })] };
  const upload = vi.spyOn(api, 'uploadAsset').mockResolvedValue({ ...voice, name: 'asset.wav' });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('DATA')));
  const main = await packProjectPart(project, 0);
  const media = await packProjectPart(project, 1);
  return { project, upload, main, media };
}

it('restores all files, names and references from unordered volumes and preserves ordinary ZIP import', async () => {
  const { project, upload, main, media } = await splitExample();
  expect(unzipSync(main)['scene.py']).toBeDefined();
  const reopened = await importProjectBundle(zipFile(media), [zipFile(main)]);
  expect(reopened).toEqual(project);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(await upload.mock.calls[0][0].text()).toBe('DATA');
  const normal = packProject(project, { [assetPath(project.assets[0])]: strToU8('DATA') });
  expect(await importProjectBundle(zipFile(normal))).toEqual(project);
  expect(upload).toHaveBeenCalledTimes(2);
});

it('does not upload incomplete, mixed, duplicate or corrupt split backups', async () => {
  const { project, upload, main, media } = await splitExample();
  const other = await packProjectPart({ ...project, name: '另一份' }, 0);
  const normal = packProject({ ...createEmptyProject() }, {});
  await expect(importProjectBundle(zipFile(main))).rejects.toThrow('全部素材卷');
  await expect(importProjectBundle(zipFile(media))).rejects.toThrow('全部素材卷');
  await expect(importProjectBundle(zipFile(main), [zipFile(main)])).rejects.toThrow('重复');
  await expect(importProjectBundle(zipFile(other), [zipFile(media)])).rejects.toThrow('不同备份');
  await expect(importProjectBundle(zipFile(normal), [zipFile(media)])).rejects.toThrow('多选');
  const files = unzipSync(media);
  files[assetPath(project.assets[0])][0] ^= 1;
  await expect(importProjectBundle(zipFile(main), [zipFile(zipSync(files))])).rejects.toThrow('素材校验失败');
  expect(upload).not.toHaveBeenCalled();
});
