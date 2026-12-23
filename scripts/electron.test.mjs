import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import YAML from 'yaml';
import { bumpVersion } from './bump-version.mjs';
import { decideRelease } from './release-check.mjs';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { HOST, PORT, createAppServer, isLocalUrl } = require('../electron/server.js');
const { CHECK_INTERVAL, MANIFEST_URL, RELEASES_URL, artifactName, createUpdateManager, downloadUrl, externalHttpUrl, parseManifest } = require('../electron/update.js');
const { compareVersions, normalizeTag } = require('../electron/version.js');
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'update-manifest.json'), 'utf8'));
const renderer = readFileSync(join(root, 'app/public/js/shell-update.js'), 'utf8');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function response(value, ok = true) { return { ok, async json() { return value; } }; }

class FakeUpdater extends EventEmitter {
  constructor(version = '1.6.1') { super(); this.version = version; this.installs = []; }
  async checkForUpdates() { return { updateInfo: { version: this.version } }; }
  async downloadUpdate() {
    this.emit('download-progress', { percent: 42 });
    this.emit('update-downloaded', { version: this.version });
    return [];
  }
  quitAndInstall(...args) { this.installs.push(args); }
}

test('manifest, builder and icon agree on the deterministic Windows release', () => {
  assert.equal(manifest.version, packageJson.version);
  assert.equal(manifest.url, downloadUrl(packageJson.version));
  assert.equal(manifest.downloadUrl, manifest.url);
  assert.equal(artifactName(packageJson.version), `Taghvim-${packageJson.version}-setup.exe`);
  assert.ok(manifest.notes && manifest.notes_en);
  assert.ok(Buffer.byteLength(JSON.stringify(manifest)) < 700);
  assert.deepEqual(parseManifest({ ...manifest, url: undefined, downloadUrl: manifest.url }), parseManifest(manifest));
  assert.throws(() => parseManifest({ ...manifest, url: 'https://example.com/other.exe' }));
  assert.equal(packageJson.build.publish.provider, 'github');
  assert.equal(packageJson.build.publish.owner, 'karoangus');
  assert.equal(packageJson.build.publish.repo, 'Taghvim');
  assert.equal(packageJson.build.nsis.differentialPackage, true);
  assert.equal(packageJson.build.win.verifyUpdateCodeSignature, false);
  assert.deepEqual(packageJson.build.win.target, [{ target: 'nsis', arch: ['x64'] }]);
  assert.equal(packageJson.build.win.artifactName.replace('${version}', packageJson.version).replace('${ext}', 'exe'), artifactName(packageJson.version));
  for (const entry of ['package.json', 'electron/**/*', 'assets/**/*', 'css/**/*', 'js/**/*', 'app-version.json']) assert.ok(packageJson.build.files.includes(entry));
  assert.equal(readFileSync(join(root, 'electron/icon.ico')).subarray(0, 4).toString('hex'), '00000100');
  assert.equal(readFileSync(join(root, 'electron/icon.png')).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(readFileSync(join(root, 'app/public/app-version.json'), 'utf8').includes('__LP_APP_VERSION__'));
  assert.ok(readFileSync(join(root, 'app/public/sw.js'), 'utf8').includes('__TAGHVIM_BUILD_ID__'));
});

test('version comparison and release gating skip published versions unless forced', () => {
  assert.equal(compareVersions('1.6.1', '1.6.0'), 1);
  assert.equal(compareVersions('1.6.0', '1.6.0'), 0);
  assert.equal(compareVersions('1.6.0-beta.2', '1.6.0-beta.10'), -1);
  assert.equal(compareVersions('1.6.0', '1.6.0-beta.10'), 1);
  assert.equal(normalizeTag('v1.6.0'), '1.6.0');
  assert.equal(decideRelease('1.6.0', []).shouldBuild, true);
  assert.equal(decideRelease('1.6.0', [{ tag_name: 'v1.6.0', draft: false, prerelease: false }]).shouldBuild, false);
  assert.equal(decideRelease('1.6.0', [{ tag_name: '1.6.0', draft: false, prerelease: false }]).shouldBuild, false);
  assert.equal(decideRelease('1.6.0', [{ tag_name: 'v1.6.0', draft: true, prerelease: false }]).shouldBuild, true);
  assert.equal(decideRelease('1.6.0', [{ tag_name: 'v1.6.0', draft: false, prerelease: true }]).shouldBuild, true);
  assert.equal(decideRelease('1.6.0', [{ tag_name: 'v1.6.1', draft: false, prerelease: false }]).shouldBuild, false);
  assert.equal(decideRelease('1.6.0', [{ tag_name: 'v1.6.0', draft: false, prerelease: false }], true).shouldBuild, true);
});

test('local HTTP server preserves a fixed origin and serves only app assets', async () => {
  assert.equal(HOST, '127.0.0.1');
  assert.equal(PORT, 17863);
  assert.equal(isLocalUrl('http://127.0.0.1:17863/', 'http://127.0.0.1:17863/'), true);
  assert.equal(isLocalUrl('blob:http://127.0.0.1:17863/uuid', 'http://127.0.0.1:17863/'), true);
  assert.equal(isLocalUrl('https://example.com/', 'http://127.0.0.1:17863/'), false);
  assert.equal(isLocalUrl('file:///etc/passwd', 'http://127.0.0.1:17863/'), false);
  const app = createAppServer({ rootDir: root, port: 0 });
  const origin = await app.listen();
  try {
    const index = await fetch(origin);
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /text\/html/);
    assert.match(await index.text(), /id="root"/);
    const worker = await fetch(new URL('sw.js', origin));
    assert.equal(worker.status, 200);
    assert.match(worker.headers.get('content-type'), /javascript/);
    assert.equal(worker.headers.get('service-worker-allowed'), '/');
    const helper = await fetch(new URL('js/shell-update.js', origin));
    assert.equal(helper.status, 200);
    assert.match(helper.headers.get('content-type'), /javascript/);
    const head = await fetch(new URL('index.html', origin), { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal((await fetch(new URL('package.json', origin))).status, 404);
    assert.equal((await fetch(new URL('electron/main.js', origin))).status, 404);
    assert.equal((await fetch(new URL('js/%2e%2e%2fpackage.json', origin))).status, 404);
    assert.equal((await fetch(origin, { method: 'POST' })).status, 405);
    const badHost = await new Promise((resolve, reject) => {
      const request = http.request(new URL(origin), { headers: { Host: 'evil.example' } }, (result) => { result.resume(); result.on('end', () => resolve(result.statusCode)); });
      request.on('error', reject); request.end();
    });
    assert.equal(badHost, 403);
  } finally { await app.close(); }
});

test('manifest checks are isolated, differential downloads are opt-in, and install is guarded', async () => {
  assert.equal(CHECK_INTERVAL, 15 * 60 * 1000);
  assert.equal(externalHttpUrl('javascript:alert(1)'), null);
  assert.equal(externalHttpUrl('file:///tmp/a'), null);
  assert.equal(externalHttpUrl('https://user:pass@example.com'), null);
  const updater = new FakeUpdater();
  const calls = [];
  const states = [];
  const manager = createUpdateManager({ currentVersion: '1.6.0', updater, canDifferential: true, onState: (state) => states.push(state), fetchManifest: async (url, options) => {
    calls.push({ url, options });
    return response({ version: '1.6.1', url: downloadUrl('1.6.1'), notes: 'فارسی', notes_en: 'English' });
  } });
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.disableDifferentialDownload, false);
  assert.equal(updater.disableWebInstaller, true);
  assert.equal(manager.install().status, 'idle');
  const state = await manager.checkManifest();
  assert.equal(state.status, 'available');
  assert.equal(state.latestVersion, '1.6.1');
  assert.equal(calls[0].url, MANIFEST_URL);
  assert.equal(calls[0].options.cache, 'no-store');
  assert.equal((await manager.download()).status, 'downloaded');
  assert.ok(states.some((entry) => entry.status === 'downloading' && entry.progress === 42));
  assert.deepEqual(manager.install(), manager.getState());
  assert.deepEqual(updater.installs, [[true, true]]);
  assert.equal((await manager.checkManifest()).status, 'downloaded');

  const current = createUpdateManager({ currentVersion: '1.6.0', fetchManifest: async () => response({ version: '1.6.0', url: downloadUrl('1.6.0') }) });
  assert.equal((await current.checkManifest()).status, 'current');
  assert.equal(current.getState().downloadUrl, null);
  const unavailable = createUpdateManager({ currentVersion: '1.6.0', fetchManifest: () => { throw new Error('offline'); } });
  assert.equal((await unavailable.checkManifest()).status, 'unavailable');
  assert.equal(unavailable.getState().releasesUrl, RELEASES_URL);
  assert.equal((await unavailable.checkManifest()).status, 'unavailable');
  const dev = createUpdateManager({ currentVersion: '1.6.0', canDifferential: false, fetchManifest: async () => response({ version: '1.6.1', url: downloadUrl('1.6.1') }) });
  await dev.checkManifest();
  assert.equal((await dev.download()).status, 'download-error');
});

test('the updater module is completely inert in an ordinary browser', () => {
  const dom = new JSDOM('<!doctype html><html lang="fa"><body><section class="settings-modal"><div class="offline-setting"></div></section></body></html>', { runScripts: 'outside-only', url: 'https://karoangus.github.io/Taghvim/' });
  const { window } = dom;
  window.fetch = () => { throw new Error('browser fetch must not run'); };
  window.setInterval = () => { throw new Error('browser interval must not run'); };
  window.MutationObserver = class { constructor() { throw new Error('browser observer must not run'); } };
  assert.doesNotThrow(() => window.eval(renderer));
  assert.equal(window.document.getElementById('shellUpdateCard'), null);
  assert.equal(window.document.getElementById('shell-update-style'), null);
  window.close();
});

test('Electron settings are additive, bilingual, accessible and expose every update action', async () => {
  const dom = new JSDOM('<!doctype html><html lang="fa" dir="rtl"><body><section class="settings-modal"><div class="offline-setting"></div><div id="after"></div></section></body></html>', { runScripts: 'outside-only', url: 'http://127.0.0.1:17863/' });
  const { window } = dom;
  let listener = null;
  let timer = null;
  let interval = null;
  let checks = 0;
  let downloads = 0;
  let installs = 0;
  const opened = [];
  const initial = { status: 'available', currentVersion: '1.6.0', latestVersion: '1.6.1', downloadUrl: downloadUrl('1.6.1'), notes: 'یادداشت فارسی', notesEn: 'English notes', canDifferential: true, releasesUrl: RELEASES_URL };
  window.setInterval = (callback, delay) => { timer = callback; interval = delay; return 1; };
  window.clearInterval = () => {};
  window.electronAPI = {
    updates: {
      getState: async () => ({ status: 'idle', currentVersion: '1.6.0' }),
      check: async () => { checks += 1; return initial; },
      download: async () => { downloads += 1; return { status: 'downloading', progress: 0 }; },
      install: async () => { installs += 1; return { status: 'downloaded' }; },
      onState: (callback) => { listener = callback; return () => {}; },
    },
    openExternal: (url) => { opened.push(url); return Promise.resolve(true); },
    setBackgroundColor() {},
  };
  window.eval(renderer);
  await tick();
  const card = window.document.getElementById('shellUpdateCard');
  assert.ok(card);
  assert.equal(window.document.querySelector('.offline-setting').nextElementSibling, card);
  assert.equal(window.document.getElementById('after').previousElementSibling, card);
  assert.match(card.textContent, /🔄 به‌روزرسانی برنامه/);
  assert.match(card.textContent, /🆕 نسخه جدید منتشر شده است/);
  assert.match(card.textContent, /۱۰۰٪ آفلاین/);
  assert.equal(card.querySelector('[role="status"]').getAttribute('aria-live'), 'polite');
  assert.equal(interval, 15 * 60 * 1000);
  timer(); await tick(); assert.equal(checks, 2);
  window.document.documentElement.lang = 'en'; await tick();
  assert.match(card.textContent, /App updates/);
  assert.match(card.textContent, /English notes/);
  assert.match(card.textContent, /Direct download \(small\)/);
  const direct = [...card.querySelectorAll('button')].find((node) => node.textContent.includes('Direct download'));
  direct.click(); await tick(); assert.equal(downloads, 1);
  listener({ status: 'downloading', progress: 42 });
  assert.equal(card.querySelector('progress').value, 42);
  listener({ status: 'downloaded', progress: 100 });
  const install = [...card.querySelectorAll('button')].find((node) => node.textContent.includes('Install and restart'));
  assert.equal(install.hidden, false);
  install.click(); await tick(); assert.equal(installs, 1);
  listener({ status: 'unavailable' });
  const releases = card.querySelector('.shell-update-release');
  assert.equal(releases.hidden, false);
  releases.click(); assert.equal(opened.at(-1), RELEASES_URL);
  card.remove(); await tick();
  assert.equal(window.document.querySelectorAll('#shellUpdateCard').length, 1);
  window.close();
});

test('preload exposes only contextBridge methods and never exposes Node', () => {
  let api = null;
  const calls = [];
  const listeners = new Map();
  const ipcRenderer = {
    invoke: (channel, ...args) => { calls.push([channel, ...args]); return Promise.resolve(channel); },
    send: (channel, ...args) => calls.push([channel, ...args]),
    on: (channel, listener) => listeners.set(channel, listener),
    removeListener: (channel, listener) => { assert.equal(listeners.get(channel), listener); listeners.delete(channel); },
  };
  vm.runInNewContext(readFileSync(join(root, 'electron/preload.js'), 'utf8'), {
    require: (name) => { assert.equal(name, 'electron'); return { ipcRenderer, contextBridge: { exposeInMainWorld(name, value) { assert.equal(name, 'electronAPI'); api = value; } } }; },
  });
  assert.deepEqual(Object.keys(api), ['updates', 'openExternal', 'setBackgroundColor']);
  assert.deepEqual(Object.keys(api.updates), ['getState', 'check', 'download', 'install', 'onState']);
  api.updates.check(); api.updates.download(); api.updates.install(); api.openExternal('https://example.com'); api.setBackgroundColor('#15151e');
  assert.ok(calls.some(([channel]) => channel === 'taghvim:updates:check'));
  assert.ok(calls.some(([channel]) => channel === 'taghvim:shell:open-external'));
  let received = null;
  const unsubscribe = api.updates.onState((state) => { received = state; });
  listeners.get('taghvim:updates:state')({ secret: true }, { status: 'current' });
  assert.equal(received.status, 'current');
  unsubscribe(); assert.equal(listeners.size, 0);
});

test('version bump synchronizes a temporary copy and leaves historical versions intact', () => {
  const temp = mkdtempSync(join(tmpdir(), 'taghvim-bump-test-'));
  try {
    mkdirSync(join(temp, 'app'));
    writeFileSync(join(temp, 'package.json'), JSON.stringify({ name: 'taghvim', version: '1.6.0' }, null, 2));
    writeFileSync(join(temp, 'package-lock.json'), JSON.stringify({ version: '1.5.1', packages: { '': { version: '1.5.1' } } }, null, 2));
    writeFileSync(join(temp, 'README.md'), '![Version](https://img.shields.io/badge/version-1.6.0-282549)\n\n## تاریخچه نسخه‌ها\n\n- **1.6.0** — قدیمی. `CACHE_NAME`: `taghvim-v1.6.0-old`.\n');
    writeFileSync(join(temp, 'update-manifest.json'), JSON.stringify({ version: '1.6.0', url: downloadUrl('1.6.0'), notes: 'یادداشت' }, null, 2));
    writeFileSync(join(temp, 'app/index.html'), '<script src="/js/offline.js?v=1.4.0"></script>');
    writeFileSync(join(temp, 'app-version.json'), '{"version":"1.6.0"}');
    const changed = bumpVersion(temp, '1.6.1', { build: false, notes: 'یادداشت تازه' });
    assert.ok(changed.includes('package-lock.json'));
    assert.equal(JSON.parse(readFileSync(join(temp, 'package.json'))).version, '1.6.1');
    const lock = JSON.parse(readFileSync(join(temp, 'package-lock.json')));
    assert.equal(lock.version, '1.6.1'); assert.equal(lock.packages[''].version, '1.6.1');
    assert.equal(JSON.parse(readFileSync(join(temp, 'update-manifest.json'))).url, downloadUrl('1.6.1'));
    assert.match(readFileSync(join(temp, 'README.md'), 'utf8'), /version-1\.6\.1-282549/);
    assert.match(readFileSync(join(temp, 'README.md'), 'utf8'), /\*\*1\.6\.0\*\*/);
    assert.match(readFileSync(join(temp, 'app/index.html'), 'utf8'), /v=1\.6\.1/);
    assert.equal(JSON.parse(readFileSync(join(temp, 'app-version.json'))).version, '1.6.1');
    assert.throws(() => bumpVersion(temp, '1.5.0', { build: false }), /downgrade/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('release workflow YAML is valid and enforces tests before Windows build and publishing', () => {
  const workflow = YAML.parse(readFileSync(join(root, '.github/workflows/build-releases.yml'), 'utf8'));
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.equal(workflow.on.workflow_dispatch.inputs.force.type, 'boolean');
  assert.equal(workflow.on.workflow_dispatch.inputs.force.default, false);
  assert.equal(workflow.jobs['check-release'].outputs.should_build, '${{ steps.release.outputs.should_build }}');
  assert.deepEqual(workflow.jobs.test.needs, 'check-release');
  assert.ok(workflow.jobs.test.steps.some((step) => step.run === 'npm test'));
  assert.deepEqual(workflow.jobs['build-windows'].needs, ['check-release', 'test']);
  assert.equal(workflow.jobs['build-windows']['runs-on'], 'windows-latest');
  assert.ok(workflow.jobs['build-windows'].steps.some((step) => step.run === 'npm run desktop:build'));
  assert.deepEqual(workflow.jobs.publish.needs, ['check-release', 'build-windows']);
  assert.match(workflow.jobs.publish.steps.at(-1).run, /gh release create/);
  assert.match(workflow.jobs.publish.steps.at(-1).run, /gh release upload/);
  assert.match(workflow.jobs.publish.steps.at(-1).run, /latest\.yml/);
  assert.ok(workflow.jobs['build-windows'].steps.some((step) => step.with?.path?.includes('setup.exe.blockmap')));
  assert.equal(existsSync(join(root, 'electron/main.js')), true);
  const main = readFileSync(join(root, 'electron/main.js'), 'utf8');
  assert.match(main, /path\.join\(app\.getPath\('appData'\), 'Taghvim'\)/);
  assert.match(main, /app\.setPath\('userData', userData\)/);
  assert.match(main, /session\.defaultSession\.flushStorageData\(\)/);
  assert.match(main, /mainWindow\.on\('close', flushStorage\)/);
  assert.match(main, /nodeIntegration: false/);
  assert.match(main, /sandbox: true/);
  const guide = readFileSync(join(root, 'docs/windows-setup-fa.md'), 'utf8');
  assert.equal((guide.match(/^## [۱-۸]\./gm) || []).length, 8);
  assert.match(guide, /dir="rtl"/);
});
