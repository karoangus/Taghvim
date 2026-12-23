const { compareVersions, parseVersion } = require('./version.js');

const MANIFEST_URL = 'https://karoangus.github.io/Taghvim/update-manifest.json';
const RELEASES_URL = 'https://github.com/karoangus/Taghvim/releases';
const REPOSITORY = 'karoangus/Taghvim';
const CHECK_INTERVAL = 15 * 60 * 1000;
const TIMEOUT = 10000;

function artifactName(version) {
  return `Taghvim-${version}-setup.exe`;
}

function downloadUrl(version) {
  return `https://github.com/${REPOSITORY}/releases/download/v${version}/${artifactName(version)}`;
}

function externalHttpUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function parseManifest(value) {
  if (!value || typeof value !== 'object' || !parseVersion(value.version)) throw new Error('Invalid version');
  const url = externalHttpUrl(value.url || value.downloadUrl);
  if (!url || url !== downloadUrl(value.version)) throw new Error('Invalid download URL');
  if (value.downloadUrl && externalHttpUrl(value.downloadUrl) !== url) throw new Error('Conflicting download URLs');
  const notes = typeof value.notes === 'string' ? value.notes.trim().slice(0, 500) : value.notes?.fa;
  const notesEn = typeof value.notes_en === 'string' ? value.notes_en.trim().slice(0, 500) : value.notes?.en;
  return {
    version: value.version,
    url,
    notes: typeof notes === 'string' ? notes.trim().slice(0, 500) : '',
    notesEn: typeof notesEn === 'string' ? notesEn.trim().slice(0, 500) : '',
  };
}

function createUpdateManager({ currentVersion, updater, fetchManifest, canDifferential = false, onState = () => {} }) {
  if (!parseVersion(currentVersion)) throw new Error('Invalid installed version');
  let state = {
    status: 'idle', currentVersion, latestVersion: null, downloadUrl: null,
    notes: '', notesEn: '', progress: 0, releasesUrl: RELEASES_URL, canDifferential,
  };
  let checking = null;
  let downloading = null;

  const publish = (patch) => {
    state = { ...state, ...patch };
    onState({ ...state });
    return { ...state };
  };

  if (updater) {
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.disableDifferentialDownload = false;
    updater.disableWebInstaller = true;
    updater.on?.('download-progress', (progress) => {
      if (state.status !== 'downloading') return;
      const percent = Number(progress?.percent);
      publish({ progress: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0 });
    });
    updater.on?.('update-downloaded', (info) => {
      if (state.status !== 'downloading') return;
      const version = info?.version?.replace(/^v/, '');
      if (version && version !== state.latestVersion) return;
      publish({ status: 'downloaded', progress: 100 });
    });
    updater.on?.('error', () => {
      if (state.status === 'downloading') publish({ status: 'download-error', progress: 0 });
    });
  }

  async function checkManifest() {
    if (checking) return checking;
    if (state.status === 'downloading' || state.status === 'downloaded') return { ...state };
    publish({ status: 'checking' });
    checking = Promise.resolve().then(async () => {
      try {
        const response = await fetchManifest(MANIFEST_URL, {
          cache: 'no-store', headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
          signal: AbortSignal.timeout(TIMEOUT),
        });
        if (!response?.ok) throw new Error('Manifest unavailable');
        const manifest = parseManifest(await response.json());
        const newer = compareVersions(manifest.version, currentVersion) > 0;
        return publish({
          status: newer ? 'available' : 'current', latestVersion: manifest.version,
          downloadUrl: newer ? manifest.url : null, notes: manifest.notes,
          notesEn: manifest.notesEn, progress: 0,
        });
      } catch {
        return publish({ status: 'unavailable', latestVersion: null, downloadUrl: null, notes: '', notesEn: '', progress: 0 });
      } finally { checking = null; }
    });
    return checking;
  }

  async function download() {
    if (state.status === 'downloaded') return { ...state };
    if (downloading) return downloading;
    if (!state.latestVersion || !state.downloadUrl || compareVersions(state.latestVersion, currentVersion) <= 0) return { ...state };
    if (!canDifferential || !updater) return publish({ status: 'download-error', progress: 0 });
    publish({ status: 'downloading', progress: 0 });
    downloading = Promise.resolve().then(async () => {
      try {
        const result = await updater.checkForUpdates();
        const version = result?.updateInfo?.version?.replace(/^v/, '');
        if (!version || version !== state.latestVersion) throw new Error('Release metadata is not ready');
        await updater.downloadUpdate();
        if (state.status === 'downloading') publish({ status: 'downloaded', progress: 100 });
        return { ...state };
      } catch {
        return publish({ status: 'download-error', progress: 0 });
      } finally { downloading = null; }
    });
    return downloading;
  }

  function install() {
    if (state.status !== 'downloaded' || !updater || !canDifferential) return { ...state };
    try { updater.quitAndInstall(true, true); } catch { return publish({ status: 'download-error', progress: 0 }); }
    return { ...state };
  }

  return { getState: () => ({ ...state }), checkManifest, download, install };
}

module.exports = { CHECK_INTERVAL, MANIFEST_URL, RELEASES_URL, REPOSITORY, TIMEOUT, artifactName, createUpdateManager, downloadUrl, externalHttpUrl, parseManifest };
