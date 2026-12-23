/* Desktop-only settings updater. The ordinary PWA returns before touching the DOM or network. */
(() => {
  if (typeof window === 'undefined' || !window.electronAPI?.updates) return;

  const bridge = window.electronAPI;
  // Main fetches update-manifest.json through Electron net.fetch to avoid GitHub Pages CORS restrictions.
  const intervalMs = 15 * 60 * 1000;
  const releasesUrl = 'https://github.com/karoangus/Taghvim/releases';
  const translations = {
    fa: {
      title: '🔄 به‌روزرسانی برنامه', check: 'بررسی', checking: 'در حال بررسی به‌روزرسانی…',
      installed: 'نسخهٔ نصب‌شده: {version}', current: '✅ شما آخرین نسخه را دارید (نسخهٔ {version}).',
      available: '🆕 نسخه جدید منتشر شده است', version: 'نسخهٔ جدید: {version}',
      download: '⬇️ دانلود نسخه جدید', direct: '⚡ دانلود مستقیم (کم‌حجم)', install: '✅ نصب با ریستارت',
      downloading: 'در حال دانلود مستقیم… {percent}٪', downloaded: '✅ دانلود کامل شد؛ آمادهٔ نصب با ریستارت.',
      unavailable: 'دسترسی به سرور به‌روزرسانی ممکن نیست؛ شاید اینترنت جهانی محدود باشد. برنامه همچنان آفلاین کار می‌کند؛ بعداً دوباره بررسی کن یا صفحهٔ انتشارها را باز کن.',
      downloadError: 'دانلود مستقیم انجام نشد؛ دوباره تلاش کن یا فایل کامل را از صفحهٔ انتشارها بگیر.',
      releases: 'صفحهٔ انتشارها (Releases)',
      note: 'این برنامه ۱۰۰٪ آفلاین و روی اینترنت ملی کار می‌کند؛ فقط دریافت به‌روزرسانی به اینترنت جهانی نیاز دارد.',
      dev: 'دانلود مستقیم فقط در نسخهٔ نصب‌شدهٔ ویندوز در دسترس است؛ می‌توانی فایل کامل را دانلود کنی.',
    },
    en: {
      title: '🔄 App updates', check: 'Check now', checking: 'Checking for updates…',
      installed: 'Installed version: {version}', current: '✅ You have the latest version ({version}).',
      available: '🆕 A new version is available', version: 'New version: {version}',
      download: '⬇️ Download new version', direct: '⚡ Direct download (small)', install: '✅ Install and restart',
      downloading: 'Downloading directly… {percent}%', downloaded: '✅ Download complete; ready to install and restart.',
      unavailable: 'The update server is unreachable; global internet may be restricted. The app still works offline. Try again later or open the Releases page.',
      downloadError: 'The direct download failed; try again or get the full file from the Releases page.',
      releases: 'Releases page',
      note: 'The app works 100% offline and on the national network; only receiving updates requires global internet.',
      dev: 'Direct downloads are available only in the installed Windows version; you can download the full file instead.',
    },
  };

  const css = `
    .shell-update-card { border-color: color-mix(in srgb, var(--brand, #6357df) 28%, var(--line, #e6e4ef)); }
    .shell-update-card .shell-update-status { display:block; margin-top:6px; line-height:1.8; }
    .shell-update-card .shell-update-status[data-state="unavailable"], .shell-update-card .shell-update-status[data-state="download-error"] { color:var(--warning-strong, #b64f1c); }
    .shell-update-card .shell-update-status[data-state="current"], .shell-update-card .shell-update-status[data-state="downloaded"] { color:var(--success, #168a69); }
    .shell-update-card .shell-update-note { margin:0; color:var(--text-soft, #68697c); line-height:1.8; }
    .shell-update-card .shell-update-progress { width:100%; height:10px; accent-color:var(--brand, #6357df); }
    .shell-update-card .shell-update-release { align-self:start; color:var(--brand-strong, #5145c8); text-underline-offset:3px; }
    .shell-update-card [hidden] { display:none !important; }
  `;

  let state = { status: 'idle', currentVersion: '', latestVersion: null, downloadUrl: null, notes: '', notesEn: '', progress: 0, releasesUrl };
  let card = null;
  let elements = null;
  let observer = null;
  let unsubscribe = null;
  let timer = null;
  let checking = false;
  let language = '';
  let lastTheme = null;
  let lastBackground = '';

  const translate = (key, values = {}) => {
    const text = translations[language]?.[key] || translations.fa[key] || '';
    return text.replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match);
  };
  const formatPercent = (value) => language === 'fa'
    ? new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 0 }).format(value)
    : new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(value);

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(text, className) {
    const node = element('button', className, text);
    node.type = 'button';
    return node;
  }

  function open(url) {
    if (!url) return;
    try { Promise.resolve(bridge.openExternal?.(url)).catch(() => {}); } catch { /* the app remains usable */ }
  }

  function createCard() {
    const style = document.createElement('style');
    style.id = 'shell-update-style';
    style.textContent = css;
    document.head.append(style);
    card = element('div', 'setting-block shell-update-card');
    card.id = 'shellUpdateCard';
    card.setAttribute('aria-labelledby', 'shellUpdateTitle');
    const copy = element('div', 'setting-copy');
    const title = element('b');
    title.id = 'shellUpdateTitle';
    const status = element('span', 'shell-update-status');
    status.id = 'shellUpdateStatus';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    const version = element('span', 'settings-version');
    const notes = element('span', 'shell-update-note');
    const note = element('p', 'shell-update-note');
    copy.append(title, status, version, notes, note);
    const actions = element('div', 'offline-actions');
    const check = button('', 'button secondary');
    const download = element('a', 'button secondary');
    download.target = '_blank';
    download.rel = 'noopener noreferrer';
    const direct = button('', 'button secondary');
    const install = button('', 'button primary');
    actions.append(check, download, direct, install);
    const progress = element('progress', 'shell-update-progress');
    progress.max = 100;
    progress.value = 0;
    const releases = element('a', 'shell-update-release');
    releases.target = '_blank';
    releases.rel = 'noopener noreferrer';
    const dev = element('span', 'shell-update-note');
    card.append(copy, actions, progress, releases, dev);
    check.addEventListener('click', () => checkNow());
    download.addEventListener('click', (event) => { event.preventDefault(); open(state.downloadUrl); });
    direct.addEventListener('click', () => { try { Promise.resolve(bridge.updates.download?.()).then(applyState).catch(() => {}); } catch { /* retry remains available */ } });
    install.addEventListener('click', () => { try { Promise.resolve(bridge.updates.install?.()).then(applyState).catch(() => {}); } catch { /* retry remains available */ } });
    releases.addEventListener('click', (event) => { event.preventDefault(); open(state.releasesUrl || releasesUrl); });
    elements = { title, status, version, notes, note, check, download, direct, install, progress, releases, dev };
  }

  function render() {
    if (!card || !elements) return;
    const currentLanguage = document.documentElement.lang === 'en' ? 'en' : 'fa';
    if (language !== currentLanguage) language = currentLanguage;
    const e = elements;
    e.title.textContent = translate('title');
    e.note.textContent = translate('note');
    e.check.textContent = translate('check');
    e.download.textContent = translate('download');
    e.direct.textContent = translate('direct');
    e.install.textContent = translate('install');
    e.releases.textContent = translate('releases');
    e.dev.textContent = translate('dev');
    e.status.dataset.state = state.status;
    const statusKey = state.status === 'idle' ? 'installed' : state.status === 'download-error' ? 'downloadError' : state.status;
    e.status.textContent = translate(statusKey, { version: state.currentVersion || '', percent: formatPercent(state.progress || 0) });
    e.version.hidden = !state.latestVersion || !state.downloadUrl;
    e.version.textContent = translate('version', { version: state.latestVersion || '' });
    const notes = language === 'en' ? state.notesEn || state.notes : state.notes || state.notesEn;
    e.notes.hidden = !notes || !state.downloadUrl;
    e.notes.textContent = notes || '';
    e.check.disabled = checking || state.status === 'checking' || state.status === 'downloading' || state.status === 'downloaded';
    e.download.hidden = !state.downloadUrl;
    e.download.href = state.downloadUrl || '#';
    e.direct.hidden = !state.downloadUrl || state.status === 'downloaded';
    e.direct.disabled = state.status === 'downloading' || state.canDifferential === false;
    e.install.hidden = state.status !== 'downloaded';
    e.progress.hidden = state.status !== 'downloading';
    e.progress.value = state.progress || 0;
    e.progress.setAttribute('aria-label', translate('downloading', { percent: formatPercent(state.progress || 0) }));
    e.releases.hidden = !['unavailable', 'download-error'].includes(state.status);
    e.releases.href = state.releasesUrl || releasesUrl;
    e.dev.hidden = state.canDifferential !== false || !state.downloadUrl;
  }

  function applyState(next) {
    if (!next || typeof next !== 'object') return;
    if (checking && next.status === 'idle') {
      if (next.currentVersion) state.currentVersion = next.currentVersion;
      if (typeof next.canDifferential === 'boolean') state.canDifferential = next.canDifferential;
      render();
      return;
    }
    state = { ...state, ...next };
    if (state.status !== 'checking') checking = false;
    render();
  }

  function checkNow() {
    if (checking || state.status === 'downloading' || state.status === 'downloaded') return;
    checking = true;
    state = { ...state, status: 'checking' };
    render();
    try {
      Promise.resolve(bridge.updates.check?.()).then((next) => {
        if (next) applyState(next);
        else applyState({ status: 'unavailable' });
      }).catch(() => applyState({ status: 'unavailable' }));
    } catch { applyState({ status: 'unavailable' }); }
  }

  function syncBackground() {
    const color = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (/^#[0-9a-f]{6}$/i.test(color) && color !== lastBackground) {
      lastBackground = color;
      try { bridge.setBackgroundColor?.(color); } catch { /* cosmetic only */ }
    }
  }

  function mount() {
    const anchor = document.querySelector('.settings-modal .offline-setting');
    if (anchor && !document.getElementById('shellUpdateCard')) {
      if (!card) createCard();
      anchor.insertAdjacentElement('afterend', card);
      render();
    }
  }

  function sync() {
    const currentLanguage = document.documentElement.lang === 'en' ? 'en' : 'fa';
    if (currentLanguage !== language) { language = currentLanguage; render(); }
    const theme = document.documentElement.dataset.theme || '';
    if (theme !== lastTheme) { lastTheme = theme; syncBackground(); }
    mount();
  }

  language = document.documentElement.lang === 'en' ? 'en' : 'fa';
  observer = new MutationObserver(sync);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['lang', 'dir', 'data-theme'] });
  try { unsubscribe = bridge.updates.onState?.(applyState); } catch { /* polling still works */ }
  try { Promise.resolve(bridge.updates.getState?.()).then(applyState).catch(() => {}); } catch { /* polling still works */ }
  timer = setInterval(checkNow, intervalMs);
  checkNow();
  sync();
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    observer?.disconnect();
    if (typeof unsubscribe === 'function') unsubscribe();
  }, { once: true });
})();
