import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import type { MediaAsset, Project } from './core/types';
import { validateProject } from './core/project';
import { assetPath } from './core/assets';
import { exportStandalonePython } from './core/export';
import { uploadAsset } from './api';
import { PROJECT_FILE_LIMIT, projectFileBytes } from './storage';

export const BUNDLE_LIMIT = 128 * 1024 * 1024;
const MEDIA_LIMIT = 64 * 1024 * 1024;
const PART_MARKER = 'part.anyvis.json';
const PART_MARKER_LIMIT = 1024;
const PARTS_REQUIRED = '请在“打开项目文件”中同时选择主卷和全部素材卷。';
const TOO_LARGE = '素材包超过 128 MB。请到“素材库”分卷备份或移除未引用的素材。';
const ADD_TOO_LARGE = '加入后素材包将超过 128 MB，请先移除未引用的素材。';
type Files = Record<string, Uint8Array>;
export interface BundleOptions { requireSource?: boolean }

// zipSync at level 0 stores the original bytes. Each entry has a 30-byte local
// header and 46-byte directory header, both with a copy of the UTF-8 filename.
const zipEntryBytes = (name: string, size: number) => size + 76 + 2 * strToU8(name).length;
const zipEndBytes = 22;
const mediaBytes = (asset: MediaAsset) => zipEntryBytes(assetPath(asset), asset.bytes);

function projectFiles(project: Project, options: BundleOptions & { measureOnly?: boolean; split?: boolean } = {}): Files {
  const files: Files = { 'project.anyvis.json': projectFileBytes(project, { measureOnly: options.measureOnly }) };
  // Editable projects may contain drafts with compiler errors; saving must still work.
  try {
    const source = strToU8(exportStandalonePython(project));
    if (source.length > MEDIA_LIMIT) throw Error('源码文件超过 64 MB，请拆分项目后导出。');
    files['scene.py'] = source;
  } catch (error) { if (options.requireSource) throw error; }
  files['README.txt'] = strToU8('AnyVis 项目与原始素材\n'
    + (options.split ? PARTS_REQUIRED + '\n每个分卷都需要保留。手动运行源码前，请把素材卷中的 assets 目录合并到主卷解压目录。\n'
      : '请在 AnyVis 中导入整个 ZIP，以恢复图片和配音。\n')
    + (files['scene.py'] ? '可在解压目录运行：python -m manim render scene.py AnyVisScene\n需要相同版本的 Manim、字体和公式工具。\n' : '已保留可编辑工程。请在 AnyVis 中检查作品后重新导出源码。\n'));
  return files;
}

function sizeOf(project: Project, files: Files) {
  const metadata = Object.entries(files).reduce((n, [name, bytes]) => n + zipEntryBytes(name, bytes.length), zipEndBytes);
  const bytes = (project.assets || []).reduce((n, asset) => n + mediaBytes(asset), metadata);
  return { bytes, remaining: BUNDLE_LIMIT - bytes, projectTooLarge: files['project.anyvis.json'].length > PROJECT_FILE_LIMIT };
}

export function bundleCapacity(project: Project) {
  return sizeOf(project, projectFiles(project, { measureOnly: true }));
}

function checkCapacity(project: Project, files: Files, message: string) {
  const size = sizeOf(project, files);
  if (size.remaining < 0) throw Error(message);
}

// Use an estimate before upload, then include the actual server metadata, any
// automatically created image action and the latest workspace before committing.
export async function preflightAsset(project: Project, file: File) {
  if (file.size > MEDIA_LIMIT) throw Error('单个素材最大 64 MB。');
  const assets = project.assets || [];
  const full = assets.length >= 100;
  if (!full && file.size < bundleCapacity(project).remaining) return;
  // Even when full, re-uploading a missing original should remain possible.
  if (assets.some(a => a.bytes === file.size) && file.arrayBuffer && crypto.subtle) {
    const id = await digest(new Uint8Array(await file.arrayBuffer()));
    if (assets.some(a => a.id === id)) return;
  }
  throw Error(full ? '项目最多包含 100 个素材。' : ADD_TOO_LARGE);
}

export function checkAssetAddition(project: Project) {
  checkCapacity(project, projectFiles(project), ADD_TOO_LARGE);
}

function pack(files: Files, assets: MediaAsset[], contents: Files): Uint8Array {
  for (const asset of assets) {
    const bytes = contents[assetPath(asset)];
    if (!bytes || bytes.length !== asset.bytes) throw Error(`素材缺失或不完整：${asset.name}`);
    files[assetPath(asset)] = bytes;
  }
  const archive = zipSync(files, { level: 0 });
  if (archive.length > BUNDLE_LIMIT) throw Error(TOO_LARGE);
  return archive;
}

export function packProject(project: Project, contents: Files, options: BundleOptions = {}): Uint8Array {
  const files = projectFiles(project, options);
  checkCapacity(project, files, TOO_LARGE);
  return pack(files, project.assets || [], contents);
}

function extract(bytes: Uint8Array): Files {
  if (bytes.length > BUNDLE_LIMIT) throw Error('素材包超过 128 MB。');
  let total = 0;
  const names = new Set<string>();
  return unzipSync(bytes, { filter: file => {
    total += file.originalSize;
    const allowed = ['project.anyvis.json', 'scene.py', 'README.txt', PART_MARKER].includes(file.name) || /^assets\/[a-f0-9]{64}\.(png|jpg|webp|svg|wav|mp3|ogg|m4a|flac)$/.test(file.name);
    const limit = file.name === PART_MARKER ? PART_MARKER_LIMIT : file.name === 'project.anyvis.json' ? PROJECT_FILE_LIMIT : MEDIA_LIMIT;
    if (!allowed || total > BUNDLE_LIMIT || file.originalSize > limit || names.size >= 103 || names.has(file.name)
      || (!file.compression && file.size !== file.originalSize)) throw Error('素材包包含无效路径、重复文件或过大文件。');
    names.add(file.name);
    return true;
  } });
}

function readProject(files: Files): Project {
  if (!files['project.anyvis.json']) throw Error('素材包缺少项目。');
  return validateProject(JSON.parse(strFromU8(files['project.anyvis.json'])));
}

export function unpackProject(bytes: Uint8Array): { project: Project; files: Files } {
  const files = extract(bytes);
  if (files[PART_MARKER]) throw Error(PARTS_REQUIRED);
  const project = readProject(files);
  for (const asset of project.assets || []) if (files[assetPath(asset)]?.length !== asset.bytes) throw Error(`素材缺失或不完整：${asset.name}`);
  return { project, files };
}

async function digest(bytes: Uint8Array): Promise<string> {
  const buffer = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(buffer)].map(n => n.toString(16).padStart(2, '0')).join('');
}

async function readAssets(assets: MediaAsset[]): Promise<Files> {
  const contents: Files = {};
  for (const asset of assets) {
    const response = await fetch(`/api/assets/${asset.id}/file`);
    if (!response.ok) throw Error(`无法读取素材：${asset.name}，请重新上传。`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== asset.bytes || await digest(bytes) !== asset.id) throw Error(`素材校验失败：${asset.name}，请重新上传。`);
    contents[assetPath(asset)] = bytes;
  }
  return contents;
}

function downloadZip(project: Project, bytes: Uint8Array, suffix = '') {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }));
  const link = document.createElement('a'); link.href = url; link.download = `${project.name.replace(/[\\/:*?"<>|]/g, '-').slice(0, 90) || 'AnyVis'}${suffix}.anyvis.zip`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadProjectBundle(project: Project, options: BundleOptions = {}) {
  const files = projectFiles(project, options);
  checkCapacity(project, files, TOO_LARGE);
  const assets = project.assets || [];
  downloadZip(project, pack(files, assets, await readAssets(assets)));
}

// The main ZIP contains the complete project manifest, including every original
// asset ID. Subsequent ZIPs store whole files so they can also be extracted by hand.
export function assetVolumes(project: Project): MediaAsset[][] {
  const volumes: MediaAsset[][] = [];
  let remaining = 0;
  for (const asset of project.assets || []) {
    if (remaining < mediaBytes(asset)) {
      volumes.push([]);
      remaining = BUNDLE_LIMIT - zipEndBytes - zipEntryBytes(PART_MARKER, PART_MARKER_LIMIT);
    }
    volumes.at(-1)!.push(asset);
    remaining -= mediaBytes(asset);
  }
  return volumes;
}

interface Part { version: 1; projectHash: string; index: number; count: number }

export async function packProjectPart(project: Project, index: number): Promise<Uint8Array> {
  const volumes = assetVolumes(project);
  if (!Number.isInteger(index) || index < 0 || index > volumes.length || !volumes.length) throw Error('分卷编号无效。');
  const files = projectFiles(project, { split: true });
  const projectHash = await digest(files['project.anyvis.json']);
  const part: Part = { version: 1, projectHash, index, count: volumes.length + 1 };
  const assets = index ? volumes[index - 1] : [];
  return pack({ ...(index ? {} : files), [PART_MARKER]: strToU8(JSON.stringify(part)) }, assets, await readAssets(assets));
}

export async function downloadProjectPart(project: Project, index: number) {
  downloadZip(project, await packProjectPart(project, index), index ? `.素材卷-${index}` : '.主卷');
}

async function uploadChecked(asset: MediaAsset, bytes: Uint8Array): Promise<MediaAsset> {
  const uploaded = await uploadAsset(new File([bytes as Uint8Array<ArrayBuffer>], `asset.${asset.extension}`));
  if (uploaded.id !== asset.id) throw Error(`素材校验失败：${asset.name}`);
  return { ...uploaded, name: asset.name };
}

// Validate every part before uploading anything. Retain only original file
// handles and checksums between passes, even for a library of 100 large assets.
async function importParts(selection: File[]): Promise<Project> {
  if (selection.length > 101) throw Error('分卷数量过多。');
  const parts = new Map<number, File>();
  const inventory = new Map<string, { bytes: number; id: string }>();
  let project: Project | undefined, hash: string | undefined;
  for (const file of selection) {
    const files = extract(new Uint8Array(await file.arrayBuffer()));
    if (!files[PART_MARKER]) throw Error('多选仅适用于同一作品的分卷备份。');
    const part: Part = JSON.parse(strFromU8(files[PART_MARKER]));
    if (part?.version !== 1 || !/^[a-f0-9]{64}$/.test(part.projectHash) || !Number.isInteger(part.index)
      || part.count !== selection.length || part.index < 0 || part.index >= part.count || parts.has(part.index)
      || (hash && hash !== part.projectHash)) throw Error('分卷缺失、重复或来自不同备份。' + PARTS_REQUIRED);
    hash = part.projectHash;
    parts.set(part.index, file);
    if (!part.index) {
      project = readProject(files);
      if (await digest(files['project.anyvis.json']) !== hash || Object.keys(files).some(name => name.startsWith('assets/'))) throw Error('主卷清单校验失败。');
    } else {
      const names = Object.keys(files).filter(name => name !== PART_MARKER);
      if (!names.length) throw Error('素材卷为空。');
      for (const name of names) {
        if (!name.startsWith('assets/') || inventory.has(name) || inventory.size >= 100) throw Error('素材卷包含无效或重复文件。');
        inventory.set(name, { bytes: files[name].length, id: await digest(files[name]) });
      }
    }
  }
  if (!project || inventory.size !== project.assets?.length) throw Error('分卷素材与主卷清单不符。');
  const declared = new Map(project.assets.map(asset => [assetPath(asset), asset]));
  for (const [name, asset] of declared) {
    const stored = inventory.get(name);
    if (stored?.id !== asset.id || stored.bytes !== asset.bytes) throw Error(`素材校验失败：${asset.name}`);
  }
  const imported = new Map<string, MediaAsset>();
  for (const [index, file] of parts) {
    if (!index) continue;
    const files = extract(new Uint8Array(await file.arrayBuffer()));
    for (const [name, asset] of declared) {
      if (files[name]) imported.set(asset.id, await uploadChecked(asset, files[name]));
    }
  }
  return { ...project, assets: project.assets.map(a => imported.get(a.id)!) };
}

export async function importProjectBundle(file: File, otherFiles: File[] = []): Promise<Project> {
  const selection = [file, ...otherFiles];
  if (selection.some(f => f.size > BUNDLE_LIMIT)) throw Error('素材包超过 128 MB。');
  if (otherFiles.length) return importParts(selection);
  const { project, files } = unpackProject(new Uint8Array(await file.arrayBuffer()));
  for (const asset of project.assets || []) {
    if (await digest(files[assetPath(asset)]) !== asset.id) throw Error(`素材校验失败：${asset.name}`);
  }
  const assets: MediaAsset[] = [];
  for (const asset of project.assets || []) assets.push(await uploadChecked(asset, files[assetPath(asset)]));
  return { ...project, assets };
}
