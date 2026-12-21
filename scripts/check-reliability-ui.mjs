/** Run against a fresh build, an isolated profile and the actual Python worker. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createAnyVisServer } from '../server/server.mjs';
import { createAction } from '../src/studio/core/catalog.ts';
import { createEmptyProject } from '../src/studio/core/project.ts';
import { loadPlaywright } from './check-authoring-ui.mjs';

const { chromium } = await loadPlaywright();
assert.ok(process.env.ANYVIS_PYTHON && process.platform !== 'win32', 'Use a POSIX host with ANYVIS_PYTHON set');
const directory = path.resolve(process.env.ANYVIS_UI_OUTPUT || 'artifacts/authoring-ui/reliability');
await mkdir(directory, { recursive: true });
const workspace = await mkdtemp(path.join(tmpdir(), 'anyvis-recheck-'));
const pythonPath = path.join(workspace, 'python');
const service = await createAnyVisServer({ port: 0, cacheRoot: path.join(workspace, 'cache'), pythonPath });
const origin = 'http://127.0.0.1:' + service.port;
const report = { imports: [], renders: [], pageErrors: [] };
const audio = await readFile(new URL('../server/fixtures/voice-tones.ogg', import.meta.url));
const asset = { id: createHash('sha256').update(audio).digest('hex'), kind: 'audio', name: '声音.ogg', extension: 'ogg', bytes: audio.length, duration: 4 };

function fixture(name, radius = 1) {
  const project = createEmptyProject();
  project.name = name;
  Object.assign(project.scene, { width: 1024, height: 576, fps: 12, backgroundMusic: 'none' });
  project.actions = [createAction('circle', { radius, duration: 0.5 })];
  return project;
}

let browser, page;
try {
  browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.ANYVIS_CHROMIUM_BINARY || undefined });
  report.chromium = browser.version();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const title = page.getByRole('textbox', { name: '作品名称' });
  const time = () => page.locator('.tl-timecode').textContent();
  const waitName = name => page.waitForFunction(value => document.querySelector('[aria-label="作品名称"]')?.value === value, name);
  async function open(project, { zip = false, conflict = false } = {}) {
    const bytes = strToU8(JSON.stringify(project));
    await button('我的作品').click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '打开项目文件' }).click()]);
    await chooser.setFiles({
      name: zip ? 'old.anyvis.zip' : 'old.anyvis.json', mimeType: zip ? 'application/zip' : 'application/json',
      buffer: Buffer.from(zip ? zipSync({ 'project.anyvis.json': bytes, ['assets/' + asset.id + '.ogg']: audio }) : bytes),
    });
    if (conflict) await page.getByRole('dialog', { name: '保留本机作品' }).waitFor();
    else {
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await waitName(project.name);
    }
  }
  // Transmit the string. Playwright's object serializer limits the depth of
  // nested next links even for a valid 500-block workspace.
  const current = async () => JSON.parse(await page.evaluate(() => localStorage.getItem('anyvis.studio.v2.current')));
  await page.goto(origin);
  await page.getByRole('checkbox', { name: '自动预览' }).uncheck();
  await page.getByText('Manim 环境需要配置', { exact: true }).waitFor();
  const first = fixture('等待修复环境');
  await open(first);
  const originalEditor = await page.locator('.studio-app').elementHandle();
  await open(first);
  await button('更新预览').click();
  await page.getByText(/渲染引擎尚未就绪/).first().waitFor();
  // Expose the previously absent interpreter, keeping the same service and DOM.
  await writeFile(pythonPath, '#!/bin/sh\nexec "$ANYVIS_PYTHON" "$@"\n', { mode: 0o700 });
  assert.equal((await service.healthPromise).available, false);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + '/api/health' && r.request().method() === 'POST'),
    button('重新检查').click(),
  ]);
  assert.equal((await response.json()).available, true);
  await page.getByText(/Manim .*已连接/).first().waitFor();
  assert.equal(await title.inputValue(), '等待修复环境');
  await button('更新预览').click();
  await page.getByText('真实 Manim 预览', { exact: true }).waitFor();
  report.recovered = await originalEditor.evaluate(el => el.isConnected);
  assert.ok(report.recovered);
  await page.screenshot({ path: path.join(directory, 'recovered.png') });

  for (const length of [36, 119, 120, 128]) {
    const work = fixture('长 ID ' + length, length / 80);
    work.id = 'v'.repeat(length);
    await open(work);
    for (const cached of [false, true]) {
      for (const quality of ['preview', 'final']) {
        const final = quality === 'final';
        if (final) {
          await button('导出').click();
          await page.locator('.video-export select').selectOption(quality);
        }
        const [post] = await Promise.all([
          page.waitForResponse(r => r.url() === origin + '/api/render'),
          button(final ? '生成视频' : '更新预览').click(),
        ]);
        const request = post.request().postDataJSON();
        const reply = await post.json();
        assert.equal(post.status(), 202);
        assert.equal(request.quality, quality);
        assert.ok(request.revision.startsWith(work.id + ':'));
        assert.equal(reply.revision, request.revision);
        assert.equal(reply.cached, cached);
        if (final) {
          await page.getByRole('link', { name: '下载视频' }).waitFor();
          await button('关闭对话框').click();
        }
        await page.getByText(final ? '高清成片' : '真实 Manim 预览', { exact: true }).waitFor();
        await page.waitForFunction(width => {
          const video = document.querySelector('.stage-column video');
          return video?.readyState >= 2 && video.videoWidth === width;
        }, final ? 1024 : 960);
        const job = await (await page.request.get(origin + '/api/jobs/' + reply.id)).json();
        assert.equal(job.status, 'done');
        report.renders.push({ length, quality, cached, revisionLength: reply.revision.length, status: job.status });
      }
    }
  }
  await page.screenshot({ path: path.join(directory, 'long-id.png') });
  // Hold a real completed cache response until the editor has switched projects.
  const release = Promise.withResolvers();
  await page.route('**/api/render', async route => {
    const response = await route.fetch();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  const late = page.waitForResponse(origin + '/api/render');
  try {
    await Promise.all([page.waitForRequest(origin + '/api/render'), button('更新预览').click()]);
    await open(fixture('已切换'));
  } finally { release.resolve(); }
  await late;
  await page.waitForLoadState('networkidle');
  assert.equal(await title.inputValue(), '已切换');
  assert.equal(await page.locator('.stage-column video').count(), 0);
  report.staleRenderIgnored = true;

  for (const zip of [false, true]) for (const active of [true, false]) {
    const tag = (zip ? 'ZIP' : 'JSON') + (active ? '当前' : '其他');
    const old = fixture(tag + '备份');
    if (zip) {
      old.assets = [asset];
      old.actions.push(createAction('audio_play', { asset: asset.id, length: 1 }));
    }
    const draft = { ...old, name: tag + '新版', actions: [...old.actions, createAction('wait', { duration: 2 })] };
    await open(draft, { zip });
    if (!active) await open(fixture(tag + '另一稿'));
    const editing = tag + '正在编辑';
    await title.fill(editing);
    await title.press('Tab');
    await page.getByRole('tab', { name: '时间轴' }).click();
    await button('回到开头').press('Shift+ArrowRight');
    const before = await time();
    assert.notEqual(before, '00:00:00');
    assert.ok(await button('撤销').isEnabled());
    await open(old, { zip, conflict: true });
    if (zip && active) await page.screenshot({ path: path.join(directory, 'import.png') });
    await button('取消').click();
    assert.equal(await title.inputValue(), editing);
    assert.ok(await button('撤销').isEnabled());
    assert.equal(await time(), before);
    await open(old, { zip, conflict: true });
    await button('打开为副本').click();
    const copyName = old.name + '（副本）';
    await waitName(copyName);
    await page.reload();
    await waitName(copyName);
    await page.getByRole('checkbox', { name: '自动预览' }).uncheck();
    const copy = await current();
    assert.notEqual(copy.id, old.id);
    assert.deepEqual(copy.actions.map(item => item.id), old.actions.map(item => item.id));
    if (zip) assert.equal(copy.assets[0].id, asset.id);
    const original = active ? editing : draft.name;
    for (const name of [original, copyName]) {
      await button('我的作品').click();
      await button('打开作品：' + name).click();
      await waitName(name);
      await page.waitForFunction(name => JSON.parse(localStorage.getItem('anyvis.studio.v2.current')).name === name, name);
      const saved = await current();
      assert.equal(saved.id, name === original ? old.id : copy.id);
      assert.equal(saved.actions.length, name === original ? draft.actions.length : old.actions.length);
    }
    report.imports.push({ tag, before, cancelPreserved: true, reopened: [original, copyName] });
  }
  // 500 connected Blockly statements fit the project limit, but indentation
  // of the nested next links used to make the exported JSON too big to open.
  const large = fixture('500 个文字积木');
  large.actions = Array.from({ length: 500 }, (_, i) =>
    createAction('text', { name: '文本' + i, text: '讲义文本', appear: 'none' }));
  await open(large);
  await page.locator('.blocklyBlockCanvas [data-id="' + large.actions.at(-1).id + '"]').first().waitFor({ state: 'attached' });
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByTitle('保存项目文件', { exact: false }).click(),
  ]);
  const filename = path.join(directory, 'large.anyvis.json');
  await download.saveAs(filename);
  const bytes = await readFile(filename);
  const saved = JSON.parse(bytes);
  assert.ok(saved.workspace?.blockly);
  assert.ok(bytes.length <= 8 * 1024 * 1024);
  assert.deepEqual(saved.actions, large.actions);
  // A fresh profile proves that re-opening uses the file, not a library copy.
  await page.close();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(origin);
  await page.getByRole('checkbox', { name: '自动预览' }).uncheck();
  await button('我的作品').click();
  await page.locator('input[type=file][accept*=".anyvis"]').setInputFiles(filename);
  await waitName(large.name);
  await page.locator('.blocklyBlockCanvas [data-id="' + saved.actions.at(-1).id + '"]').first().waitFor({ state: 'attached' });
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('anyvis.studio.v2.current'))?.id === id, large.id);
  assert.deepEqual((await current()).actions, large.actions);
  report.largeProject = { actions: saved.actions.length, bytes: bytes.length, reopened: true };
  assert.deepEqual(report.pageErrors, []);
  console.log(JSON.stringify(report));
} catch (error) {
  await page?.screenshot({ path: path.join(directory, 'failure.png') }).catch(() => {});
  console.error((await page?.locator('body').innerText().catch(() => ''))?.slice(-900));
  throw error;
} finally {
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  try { await browser?.close(); } finally { await service.close(); await rm(workspace, { recursive: true, force: true }); }
}
