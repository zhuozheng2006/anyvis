/** Production UI checks for the long chapter. Never reuse the user's library. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnyVisServer } from '../server/server.mjs';
import { exportStandalonePython } from '../src/studio/core/export.ts';
import { loadPlaywright } from './check-authoring-ui.mjs';

const fixture = fileURLToPath(new URL('../examples/geometry-topology/codex/chapter-03.anyvis.json', import.meta.url));
const chapter = JSON.parse(await readFile(fixture, 'utf8'));
const shot = chapter.actions[6], caption = shot.children.find(a => a.fields.name === 'c3s7_文2');
const hash = text => createHash('sha256').update(text).digest('hex');

export async function checkChapter(page, directory, { countAutoPreview = false } = {}) {
  await mkdir(directory, { recursive: true });
  const report = { errors: [], steps: [] };
  const step = detail => { report.steps.push(detail); console.log(detail); };
  const errorListener = error => report.errors.push(error.message);
  page.on('pageerror', errorListener);
  page.setDefaultTimeout(15000);
  const button = name => page.getByRole('button', { name, exact: true });
  const timeline = page.getByRole('tab', { name: '时间轴' });
  const auto = page.getByRole('checkbox', { name: '自动预览' });
  const undo = button('撤销');
  const inspector = page.getByRole('region', { name: '对象管理器' });
  const field = name => inspector.getByRole('textbox', { name, exact: true });
  const expectField = async (name, expected) => {
    await page.waitForFunction(([name, expected]) =>
      Array.from(document.querySelectorAll('.object-manager-panel [aria-label]')).some(el =>
        el.getAttribute('aria-label') === name && el.value === expected), [name, expected]);
    assert.equal(await field(name).inputValue(), expected);
  };
  const query = page.getByRole('combobox', { name: '搜索镜头、对象或字幕' });
  const time = () => page.locator('.tl-timecode').textContent();
  const selected = page.locator('.tl-child-row[aria-pressed="true"]');
  const shotView = page.locator('.tl-shot');
  const screenshot = name => page.screenshot({ path: path.join(directory, name + '.png') });
  const download = async (control, file) => {
    const [download] = await Promise.all([page.waitForEvent('download'), control.click()]);
    const destination = path.join(directory, file);
    await download.saveAs(destination);
    return readFile(destination, 'utf8');
  };
  const python = async filename => {
    await button('导出').click();
    const result = await download(page.getByRole('button', { name: /导出 Manim 源码/ }), filename);
    await button('关闭对话框').click();
    return result;
  };
  const open = async filename => {
    await button('我的作品').click();
    await page.locator('input[type=file][accept*=".anyvis"]').setInputFiles(filename);
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(name => document.querySelector('[aria-label="作品名称"]')?.value === name, chapter.name);
    await timeline.click();
    await page.locator('.tl-timecode').waitFor();
  };
  const find = async name => {
    await query.fill(name);
    await page.locator('.tl-search [role=option]').first().waitFor();
    await query.press('Enter');
  };
  const renders = [];
  const countRender = request => {
    if (request.url().endsWith('/api/render') && request.method() === 'POST') renders.push(request.postDataJSON().revision);
  };
  page.on('request', countRender);
  try {
    await auto.uncheck();
    await open(fixture);
    await button('适合全部片段').click();
    await page.locator('.tl-overview-shot').first().waitFor();
    const before = await python('before.py');
    assert.equal(hash(before), hash(exportStandalonePython(chapter)));
    assert.ok(await undo.isDisabled());
    if (countAutoPreview) {
      // Let the real auto-preview timer submit once. Intercept the render only:
      // a navigation check should not produce a five-minute Manim video.
      await page.route('**/api/render', route => route.fulfill({ json: {
        id: 'count-only', status: 'cancelled', revision: route.request().postDataJSON().revision,
      } }));
      await page.getByText(/Manim .*已连接/).first().waitFor();
      await Promise.all([page.waitForRequest('**/api/render'), auto.check()]);
    }
    const initialRequests = renders.length;
    const shots = page.locator('.tl-overview-shot');
    const positions = await shots.evaluateAll(nodes => nodes.map(node => {
      const b = node.querySelector('b'), r = node.getBoundingClientRect(), map = node.parentElement.parentElement.getBoundingClientRect();
      return { name: node.getAttribute('aria-label'), number: b.innerText, width: r.width,
        visible: b.offsetWidth > 0 && b.scrollWidth <= r.width + 1 && r.left >= map.left - 1 && r.right <= map.right + 1 };
    }));
    assert.equal(positions.length, 12);
    positions.forEach(({ name, number, visible }, i) => {
      assert.ok(visible && name.startsWith(chapter.actions[i].fields.label), name);
      assert.equal(number, name.split(' ')[0]);
    });
    assert.match(await page.locator('.tl-overview-end').innerText(), /05:00.*300 秒/);
    const titles = await page.locator('.tl-item-title').allTextContents();
    assert.ok(titles.includes(shot.fields.label));
    const main = page.locator('.tl-item[data-action-id="' + shot.id + '"]');
    assert.ok((await main.getAttribute('aria-label')).includes(shot.fields.label));
    assert.ok((await main.getAttribute('title')).includes(shot.fields.label));
    await screenshot('01-overview');
    step({ shots: positions.length, first: positions[0].number, last: positions.at(-1).number, duration: 300, width: positions[0].width });
    await button('节奏标记助手').click();
    await page.getByText('画面转场对齐', { exact: true }).click();
    const marker = page.locator('.smm-preview-pill').nth(6);
    assert.equal(await marker.locator('.smm-preview-time').textContent(), '02:30:00');
    assert.ok((await marker.locator('.smm-preview-txt').textContent()).includes(shot.fields.label));
    await page.getByRole('dialog', { name: '节奏标记助手' }).getByRole('button', { name: '取消', exact: true }).click();
    await shots.nth(6).click();
    await shotView.waitFor();
    assert.equal(await time(), '02:30:00');
    assert.equal(await page.locator('.tl-child-row').count(), 28);
    assert.match(await page.locator('.tl-child-axis').textContent(), /02:30:00.*02:55:00/);
    await screenshot('02-shot');
    step({ enteredByMouse: shot.fields.label, children: 28, range: [150, 175] });
    await button('返回全章总览').click();
    assert.equal(await time(), '02:30:00');
    await shots.first().focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await shotView.waitFor();
    assert.equal(await shotView.getAttribute('data-root-id'), shot.id);
    await button('返回全章总览').click();
    for (const word of ['3.07', '一圈']) {
      await query.fill(word);
      const first = page.locator('.tl-search [role=option]').first();
      assert.equal(await first.getAttribute('data-action-id'), shot.id);
      if (word === '一圈') await screenshot('03-search');
      await query.press('Enter');
      await shotView.waitFor();
      assert.equal(await shotView.getAttribute('data-root-id'), shot.id);
      assert.equal(await time(), '02:30:00');
    }
    step({ keyboard: true, queries: ['3.07', '一圈'] });
    assert.ok(await page.locator('.tl-child-row').first().evaluate(node => node === document.activeElement));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await selected.getAttribute('data-action-id'), shot.children[1].id);
    const flash = shot.children.find(a => a.type === 'passing_flash');
    await page.locator('.tl-child-row[data-action-id="' + flash.id + '"]').click();
    await expectField('命名', flash.fields.target);
    assert.equal(await time(), '02:42:00');
    await page.keyboard.press('Escape');
    await shotView.waitFor({ state: 'hidden' });
    assert.ok(await shots.nth(6).evaluate(node => node === document.activeElement));
    assert.equal(await time(), '02:42:00');
    await page.locator('.tl-expand').click();
    assert.equal(await selected.getAttribute('data-action-id'), flash.id);
    assert.equal(await time(), '02:42:00');
    await screenshot('03-action');
    step({ selectedTarget: flash.fields.target, retainedSecond: 162, keyboardChild: true });
    await find('c3s7_形4');
    await expectField('命名', 'c3s7_形4');
    await find('同胚保留连通性');
    await expectField('内容', shot.children.find(a => a.fields.text?.includes('同胚保留连通性')).fields.text);
    await page.locator('.tl-child-row[data-action-id="' + caption.id + '"]').click();
    assert.equal(await selected.getAttribute('data-action-id'), caption.id);
    await expectField('内容', caption.fields.text);
    await screenshot('04-child');
    const playhead = await time();
    await button('返回全章总览').click();
    assert.equal(await time(), playhead);
    await expectField('内容', caption.fields.text);
    assert.equal(await shots.nth(6).getAttribute('aria-pressed'), 'true');
    await page.locator('.tl-expand').click();
    assert.equal(await selected.getAttribute('data-action-id'), caption.id);
    await button('定位到积木').click();
    const block = page.locator('.blocklySelected[data-id="' + caption.id + '"]');
    await block.waitFor();
    await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.getAttribute('data-id') === id, caption.id);
    const visible = await block.evaluate(node => {
      const r = node.getBoundingClientRect(), v = document.querySelector('.av-block-canvas').getBoundingClientRect();
      return r.left < v.right && r.right > v.left && r.top >= v.top - 2 && r.top < v.bottom - 10;
    });
    assert.ok(visible, 'Selected block heading is outside the viewport');
    await screenshot('05-block');
    await timeline.click();
    assert.equal(await time(), playhead);
    assert.equal(await selected.getAttribute('data-action-id'), caption.id);
    step({ objectSearch: true, subtitleSearch: true, focusedBlock: caption.id, playhead });
    if (countAutoPreview) await page.waitForTimeout(1650);
    assert.equal(renders.length, initialRequests);
    await auto.uncheck();
    assert.ok(await undo.isDisabled(), 'Navigation must not enter undo history');
    const after = await python('after.py');
    assert.equal(hash(after), hash(before));
    step({ pythonSha256: hash(after), additionalRenders: renders.length - initialRequests, undoDisabled: true });
    const edited = '把一个圆周分成两个？';
    await field('内容').fill(edited);
    await field('内容').press('Tab');
    await undo.click();
    await expectField('内容', caption.fields.text);
    assert.ok(await undo.isDisabled());
    await button('重做').click();
    await expectField('内容', edited);
    const saved = JSON.parse(await download(page.getByTitle('保存项目文件', { exact: false }), 'edited.anyvis.json'));
    const text = saved.actions[6].children.find(a => a.id === caption.id);
    assert.equal(text.fields.text, edited);
    await button('我的作品').click();
    await button('新建作品').click();
    await open(path.join(directory, 'edited.anyvis.json'));
    await find(edited);
    assert.equal(await selected.getAttribute('data-action-id'), caption.id);
    await expectField('内容', edited);
    await screenshot('06-reopened');
    step({ undo: true, redo: true, reopened: caption.id, edited });
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    await screenshot('failure').catch(() => {});
    console.error((await page.locator('.tl-editor').innerText({ timeout: 500 }).catch(() => '')).slice(0, 480));
    throw error;
  } finally {
    page.off('request', countRender);
    page.off('pageerror', errorListener);
    await writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { chromium } = await loadPlaywright();
  const cacheRoot = await mkdtemp(path.join(tmpdir(), 'anyvis-timeline-'));
  const service = await createAnyVisServer({ port: 0, cacheRoot, pythonPath: process.env.ANYVIS_PYTHON });
  let browser;
  try {
    browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.ANYVIS_CHROMIUM_BINARY || undefined });
    const directory = path.resolve(process.env.ANYVIS_UI_OUTPUT || 'artifacts/authoring-ui/timeline');
    for (const [width, height] of [[1440, 900], [1126, 819]]) {
      const page = await browser.newPage({ viewport: { width, height }, acceptDownloads: true });
      await page.goto('http://127.0.0.1:' + service.port);
      await checkChapter(page, path.join(directory, String(width)), { countAutoPreview: true });
      await page.close();
    }
  } finally {
    try { await browser?.close(); } finally { await service.close(); await rm(cacheRoot, { force: true, recursive: true }); }
  }
}
