'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { app, BrowserWindow, Tray, Menu, dialog, ipcMain, nativeImage, net, protocol, session } = require('electron');
const { loadPreferences, normalizePreferences, savePreferences, rotationDelay } = require('./preferences.cjs');
const { UpdateService } = require('./updates.cjs');

const appId = 'com.ivanhih.cursorstudio';
const page = 'cursorstudio://ui/index.html';
const visibleCommands = new Set([
  'ready', 'select', 'preview', 'pickSkin', 'browseImportPicker', 'submitImportPicker', 'closeImportPicker',
  'cancel', 'example', 'editMap', 'mappingSubmit', 'resetRole', 'mappingCancel', 'mappingDiscard',
  'mappingUpload', 'dirtySize', 'closeWindow', 'rename', 'deleteTheme', 'trash', 'restoreTheme', 'system'
]);
const allowedPaths = new Set(['/index.html', '/app.js', '/style.css', '/startup.css', '/mascot.png']);
const settingsRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CursorStudio');
const testRoot = !app.isPackaged && process.env.CURSOR_STUDIO_TEST_DATA;
const dataRoot = testRoot ? path.resolve(testRoot) : settingsRoot;
const preferencesFile = path.join(dataRoot, 'electron-settings.json');
const nativeDir = app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(app.getAppPath(), 'dist', 'native');
const backendPath = path.join(nativeDir, 'CursorStudio.Backend.exe');
const helperPath = path.join(nativeDir, 'CursorStudio.Update.exe');
const loginOptions = { path: process.execPath, args: ['--hidden-start'] };
const hiddenStart = process.argv.includes('--hidden-start');
let window;
let tray;
let backend;
let backendReady = false;
let quitting = false;
let restartForUpdate = false;
let preferences;
let updater;
let rotationTimer;
let nextRotation = null;
let updateTimer;
let windowBusy = false;
let startupProblem = '';
let rotationFeedback = '';

function appAsset(...parts) { return path.join(app.getAppPath(), ...parts); }
function publish(data) {
  if (window && !window.isDestroyed()) window.webContents.send('cursor:message', data);
}
function notice(message, level = '') { publish({ type: 'notice', message, level }); }
function validSender(event) {
  return window && event.sender === window.webContents && event.senderFrame?.parent === null && event.senderFrame.url === page;
}
function postBackend(command) {
  if (!backend || backend.killed || backend.exitCode !== null || backend.stdin.destroyed) return false;
  const line = JSON.stringify(command);
  if (Buffer.byteLength(line, 'utf8') > 256 * 1024) return false;
  backend.stdin.write(line + '\n');
  return true;
}

function startBackend() {
  backend = spawn(backendPath, [dataRoot], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  backend.stderr.on('data', data => { console.error('Cursor backend:', data.toString().trim()); });
  backend.stdin.on('error', () => {});
  backend.on('error', () => backendUnavailable());
  backend.on('exit', () => { if (!quitting) backendUnavailable(); });
  createInterface({ input: backend.stdout, crlfDelay: Infinity }).on('line', line => {
    if (line.length > 8 * 1024 * 1024) return;
    let message;
    try { message = JSON.parse(line); }
    catch { return; }
    handleBackend(message).catch(error => notice(error.message, 'error'));
  });
}

function backendUnavailable() {
  backendReady = false;
  windowBusy = false;
  publish({ type: 'launchFade', animate: false });
  publish({ type: 'busy', busy: false });
  notice(startupProblem || 'Windows 指针服务无法启动，请重新打开软件。', 'error');
}

async function handleBackend(message) {
  if (message.type === 'launchProblem') { startupProblem = message.message; backendUnavailable(); return; }
  if (message.type === 'chooseMappingFiles') {
    const properties = ['openFile'];
    if (message.multiple) properties.push('multiSelections');
    let files = [];
    try {
      const result = await dialog.showOpenDialog(window, {
        title: '选择 CUR 或 ANI 指针', properties, filters: [{ name: '指针文件', extensions: ['cur', 'ani'] }]
      });
      if (!result.canceled) files = result.filePaths.slice(0, 512);
    } finally { postBackend({ command: 'mappingDrop', key: message.key, paths: files }); }
    return;
  }
  if (message.type === 'chooseDuplicate') {
    const choices = ['open', 'copy', 'cancel'];
    try {
      const result = await dialog.showMessageBox(window, {
        type: 'question', title: '皮肤已存在', message: '库中已有相同的角色和文件。',
        buttons: ['打开已有皮肤', '保存副本', '取消'], defaultId: 0, cancelId: 2, noLink: true
      });
      postBackend({ command: 'duplicateResponse', key: message.key, choice: choices[result.response] });
    } catch { postBackend({ command: 'duplicateResponse', key: message.key, choice: 'cancel' }); }
    return;
  }
  if (message.type === 'quitApproved') { await finishQuit(); return; }
  if (message.type === 'quitBlocked') {
    restartForUpdate = false;
    showWindow();
    notice('正在处理指针，请完成后再退出。');
    return;
  }
  if (message.type === 'leaveRequested') showWindow();
  if (message.type === 'busy') windowBusy = message.busy;
  if (message.type === 'model') backendReady = true;
  if (message.type === 'randomResult') {
    if (!message.manual || message.result === 'applied') scheduleRotation(message.result);
    if (message.manual) {
      rotationFeedback = message.result === 'insufficient' ? '需要至少两套包含有效指针的皮肤。' :
        message.result === 'blocked' ? '请完成当前操作或稍后再试。' : '';
      if (rotationFeedback) notice(rotationFeedback);
      desktopState();
    }
    return;
  }
  publish(message);
}

function installMode() {
  if (!app.isPackaged || process.platform !== 'win32' || process.arch !== 'x64') return null;
  const application = path.dirname(process.execPath);
  const marker = path.join(path.dirname(application), '.cursorstudio-portable');
  try {
    if (path.basename(application) === 'app' && fs.statSync(marker).size <= 128 &&
        fs.readFileSync(marker, 'utf8').trim() === 'Cursor Studio portable v1') return 'portable';
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return 'setup';
}

function desktopState() {
  publish({ type: 'desktopSettings', settings: preferences, nextRotation, rotationFeedback, mode: updater.mode, update: updater.state, canLogin: app.isPackaged });
}

function scheduleRotation(result) {
  clearTimeout(rotationTimer);
  nextRotation = null;
  rotationFeedback = '';
  if (preferences.randomEnabled) {
    const delay = rotationDelay(preferences.randomMinutes, result);
    nextRotation = Date.now() + delay;
    rotationTimer = setTimeout(() => {
      if (!backendReady || windowBusy || !postBackend({ command: 'randomApply' })) scheduleRotation('blocked');
    }, delay);
  }
  desktopState();
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Cursor Studio', click: showWindow },
    { label: '立即随机换肤', click: () => randomNow() },
    { label: '定时随机换肤', type: 'checkbox', checked: preferences.randomEnabled,
      click: item => changePreferences({ randomEnabled: item.checked }) },
    { type: 'separator' },
    ...(updater.pending ? [{ label: '重启并安装更新', click: () => requestQuit(true) }] : []),
    { label: '退出 Cursor Studio', click: () => requestQuit(false) }
  ]));
}

function randomNow() {
  if (!backendReady || !postBackend({ command: 'randomApply', manual: 'yes' })) {
    showWindow();
    notice('皮肤库正在加载，请稍后再试。');
  }
}

function changePreferences(value) {
  const previous = preferences;
  const next = normalizePreferences(value, preferences);
  try {
    if (app.isPackaged && next.launchAtLogin !== previous.launchAtLogin) {
      app.setLoginItemSettings({ ...loginOptions, openAtLogin: next.launchAtLogin });
      next.launchAtLogin = app.getLoginItemSettings(loginOptions).openAtLogin;
    } else if (!app.isPackaged) next.launchAtLogin = false;
    savePreferences(preferencesFile, next);
    preferences = next;
    if (next.randomEnabled !== previous.randomEnabled || next.randomMinutes !== previous.randomMinutes) scheduleRotation();
    if (next.autoUpdate && !previous.autoUpdate) updater.check();
  } catch (error) {
    notice('无法保存设置。' + error.message, 'error');
  }
  desktopState();
  refreshTray();
}

function showWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function requestQuit(restart) {
  if (quitting) return;
  restartForUpdate = restart;
  if (!postBackend({ command: 'requestClose' })) finishQuit();
}

async function finishQuit() {
  if (quitting) return;
  quitting = true;
  try {
    if (updater?.pending && (restartForUpdate || preferences.autoUpdate)) await updater.install(restartForUpdate);
  } catch (error) {
    quitting = false;
    restartForUpdate = false;
    showWindow();
    notice('无法启动更新。' + error.message, 'error');
    return;
  }
  clearTimeout(rotationTimer);
  clearInterval(updateTimer);
  if (backend && !backend.stdin.destroyed) backend.stdin.end();
  tray?.destroy();
  app.quit();
}

function registerWindow() {
  window = new BrowserWindow({
    width: 1180, height: 842, minWidth: 650, minHeight: 525, show: false,
    backgroundColor: '#e1e5fd', icon: appAsset('packaging', 'mascot.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, nodeIntegration: false, contextIsolation: true, devTools: !app.isPackaged
    }
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== page) event.preventDefault(); });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.on('focus', () => { if (backendReady) postBackend({ command: 'focused' }); });
  window.on('close', event => {
    if (!quitting && tray) { event.preventDefault(); window.hide(); }
  });
  window.once('ready-to-show', () => { if (!hiddenStart) showWindow(); });
  window.loadURL(page).catch(error => dialog.showErrorBox('Cursor Studio', error.message));
}

protocol.registerSchemesAsPrivileged([{ scheme: 'cursorstudio', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.setAppUserModelId(appId);
app.setPath('userData', path.join(dataRoot, 'electron-profile'));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('before-quit', event => {
    if (!quitting && updater) { event.preventDefault(); requestQuit(false); }
  });
  app.whenReady().then(() => {
    preferences = loadPreferences(preferencesFile);
    if (app.isPackaged) {
      const registered = app.getLoginItemSettings(loginOptions).openAtLogin;
      if (registered !== preferences.launchAtLogin && preferences.launchAtLogin)
        app.setLoginItemSettings({ ...loginOptions, openAtLogin: true });
    }
    protocol.handle('cursorstudio', request => {
      const url = new URL(request.url);
      if (url.hostname !== 'ui' || url.search || !allowedPaths.has(url.pathname)) return new Response('', { status: 404 });
      const file = url.pathname === '/mascot.png' ? appAsset('packaging', 'mascot.png') :
        appAsset('webview', 'ui', url.pathname.slice(1));
      return net.fetch(pathToFileURL(file).href);
    });
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.on('will-download', event => event.preventDefault());
    updater = new UpdateService({
      version: app.getVersion(), mode: installMode(), executable: process.execPath, helper: helperPath,
      directory: path.join(dataRoot, 'updates'), fetcher: (input, options) => net.fetch(input, options),
      publish: state => { desktopState(); if (state.phase === 'ready') refreshTray(); }
    });

    ipcMain.on('cursor:command', (event, request) => {
      if (!validSender(event) || !request || typeof request !== 'object') return;
      const command = request.command;
      if (command === 'desktopState') desktopState();
      else if (command === 'saveDesktopSettings') changePreferences(request.settings);
      else if (command === 'checkUpdates') updater.check();
      else if (command === 'restartUpdate' && updater.pending) requestQuit(true);
      else if (command === 'randomNow') randomNow();
      else if (command === 'cancelQuit') restartForUpdate = false;
      else if (visibleCommands.has(command)) {
        const input = { ...request };
        delete input.paths;
        const sent = postBackend(input);
        if (!sent && command === 'ready') backendUnavailable();
        if (command === 'ready') desktopState();
      }
    });
    ipcMain.on('cursor:drop', (event, request, paths) => {
      if (!validSender(event) || !Array.isArray(paths) || paths.length > 512 ||
          !paths.every(item => typeof item === 'string' && path.isAbsolute(item)) ||
          !['drop', 'mappingDrop'].includes(request?.command)) return;
      postBackend({ command: request.command, key: request.key, paths });
    });

    startBackend();
    registerWindow();
    tray = new Tray(nativeImage.createFromPath(appAsset('packaging', 'mascot.png')).resize({ width: 20, height: 20 }));
    tray.setToolTip('Cursor Studio');
    tray.on('double-click', showWindow);
    refreshTray();
    scheduleRotation();
    if (preferences.autoUpdate) setTimeout(() => { if (preferences.autoUpdate) updater.check(); }, 5000).unref();
    updateTimer = setInterval(() => { if (preferences.autoUpdate) updater.check(); }, 6 * 60 * 60 * 1000);
  }).catch(error => { dialog.showErrorBox('Cursor Studio', error.message); app.exit(1); });
}
