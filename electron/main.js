const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, net, session, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const { createAppServer, HOST, isLocalUrl, PORT } = require('./server.js');
const { createUpdateManager, externalHttpUrl } = require('./update.js');

const APP_ID = 'com.karoangus.taghvim';
// Keep the same persistent Chromium profile across development, installed builds and updates.
const userData = path.join(app.getPath('appData'), 'Taghvim');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
let mainWindow = null;
let localServer = null;
let origin = null;
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

function flushStorage() {
  try { session.defaultSession.flushStorageData(); } catch { /* shutdown still proceeds */ }
}

function openExternal(value) {
  const url = externalHttpUrl(value);
  if (!url) return Promise.resolve(false);
  return shell.openExternal(url).then(() => true, () => false);
}

function isLocal(value) {
  return isLocalUrl(value, origin);
}

function trustedSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  const url = event.senderFrame?.url || event.sender.getURL();
  return isLocal(url);
}

function createMenu() {
  const menu = Menu.buildFromTemplate([
    { label: 'ویرایش / Edit', submenu: [
      { role: 'copy', label: 'کپی / Copy' },
      { role: 'paste', label: 'جای‌گذاری / Paste' },
    ] },
    { label: 'ابزارها / Tools', submenu: [
      { role: 'toggleDevTools', label: 'ابزارهای توسعه / Developer Tools' },
    ] },
  ]);
  Menu.setApplicationMenu(menu);
}

function installIpc(manager) {
  ipcMain.handle('taghvim:updates:state', (event) => trustedSender(event) ? manager.getState() : null);
  ipcMain.handle('taghvim:updates:check', (event) => trustedSender(event) ? manager.checkManifest() : null);
  ipcMain.handle('taghvim:updates:download', (event) => trustedSender(event) ? manager.download() : null);
  ipcMain.handle('taghvim:updates:install', (event) => trustedSender(event) ? manager.install() : null);
  ipcMain.handle('taghvim:shell:open-external', (event, value) => trustedSender(event) ? openExternal(value) : false);
  ipcMain.on('taghvim:shell:background', (event, color) => {
    if (trustedSender(event) && typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) {
      mainWindow.setBackgroundColor(color);
    }
  });
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  const icon = path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1280, height: 860, minWidth: 360, minHeight: 520,
    title: 'تقویم | Taghvim', icon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#15151e' : '#f5f6fa',
    show: false, autoHideMenuBar: true, menuBarVisible: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, webSecurity: true,
      allowRunningInsecureContent: false, devTools: true,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => { if (!mainWindow.isDestroyed()) mainWindow.show(); });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocal(url)) mainWindow.loadURL(url).catch(() => {});
    else openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isLocal(url)) return;
    event.preventDefault();
    openExternal(url).catch(() => {});
  });
  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (isLocal(url)) return;
    event.preventDefault();
    openExternal(url).catch(() => {});
  });
  mainWindow.on('close', flushStorage);
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(origin).catch(() => {});
  return mainWindow;
}

if (gotLock) {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return createWindow();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  app.on('before-quit', () => { flushStorage(); localServer?.close().catch(() => {}); });
  app.whenReady().then(async () => {
    try {
      localServer = createAppServer({ rootDir: app.getAppPath(), host: HOST, port: PORT });
      origin = await localServer.listen();
      createMenu();
      const manager = createUpdateManager({
        currentVersion: app.getVersion(), updater: autoUpdater,
        fetchManifest: (url, options) => net.fetch(url, options),
        canDifferential: app.isPackaged && process.platform === 'win32',
        onState: (state) => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('taghvim:updates:state', state);
        },
      });
      installIpc(manager);
      createWindow();
    } catch (error) {
      const portBusy = error?.code === 'EADDRINUSE';
      console.error('Could not start Taghvim:', error);
      dialog.showErrorBox('تقویم | Taghvim', portBusy
        ? `پورت ${PORT} روی این رایانه اشغال است. برنامهٔ دیگر را ببند و دوباره تلاش کن.\nPort ${PORT} is in use. Close the other application and try again.`
        : 'برنامه شروع نشد؛ لطفاً دوباره تلاش کن.\nTaghvim could not start. Please try again.');
      app.quit();
    }
  });
}
