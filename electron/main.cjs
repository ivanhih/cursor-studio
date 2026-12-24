'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const { app, BrowserWindow, Tray, Menu, dialog, globalShortcut, ipcMain, nativeImage, net, protocol, session, shell } = require('electron');
const { createShortcuts } = require('./shortcuts.cjs');
const { loadPreferences, normalizePreferences, savePreferences, rotationDelay } = require('./preferences.cjs');
const { UpdateService } = require('./updates.cjs');
const { StoreCatalogManager, storePreview, storeUrl, checkStoreSkinLatest, downloadStoreSkin } = require('./skin-store.cjs');
const { StoreStateManager } = require('./store-state.cjs');
const { StoreDownloadManager } = require('./store-downloads.cjs');
const { AppRulesManager, AppSwitchController } = require('./app-rules.cjs');
const { TrialManager } = require('./trial.cjs');
const { readLibraryRoleMap, stageMixSkin, cleanupMixStage } = require('./mix-skin.cjs');
const { HistoryManager } = require('./history.cjs');
const { fetchGitHub } = require('./network.cjs');

const appId = 'com.ivanhih.cursorstudio';
const page = 'cursorstudio://ui/index.html';
const visibleCommands = new Set([
  'ready', 'select', 'preview', 'pickSkin', 'browseImportPicker', 'submitImportPicker', 'closeImportPicker',
  'importWindowsSchemes', 'dismissWindowsScan', 'skinPreference', 'refreshAvailability',
  'cancel', 'example', 'editMap', 'mappingSubmit', 'resetRole', 'mappingCancel', 'mappingDiscard',
  'mappingUpload', 'dirtySize', 'closeWindow', 'rename', 'deleteTheme', 'trash', 'restoreTheme', 'system'
]);
const allowedPaths = new Set(['/index.html', '/app.js', '/i18n.js', '/style.css', '/startup.css', '/mascot.png']);
const settingsRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CursorStudio');
const testRoot = !app.isPackaged && process.env.CURSOR_STUDIO_TEST_DATA;
const dataRoot = testRoot ? path.resolve(testRoot) : settingsRoot;
const preferencesFile = path.join(dataRoot, 'electron-settings.json');
const nativeDir = app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(app.getAppPath(), 'dist', 'native');
const backendPath = path.join(nativeDir, 'CursorStudio.Backend.exe');
const helperPath = path.join(nativeDir, 'CursorStudio.Update.exe');
const appWatchPath = path.join(nativeDir, 'CursorStudio.AppWatch.exe');
const libraryRoot = path.join(dataRoot, 'library');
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
let shortcutError = '';
const shortcuts = createShortcuts(globalShortcut, action => {
  if (!quitting && !windowBusy && !storeDownloadManager?.isBusy && !trialManager?.isActive && backendReady) postBackend({ command: 'shortcut', action });
});
let windowsScanMode = null;
let firstWindowsScanAttempted = false;
let mainWindowOpened = false;
let storeCatalogManager;
let storeStateManager;
let storeDownloadManager;
let appWatcher = null;
let appRulesManager;
let appSwitchController;
let trialManager;
let historyManager;
let activeLibraryThemes = null;
let activeThemeId = null;
let activeFamilyId = null;
let pendingMixStageDir = null;
let storeCatalogRefreshed = false;
let checkingStoreUpdates = false;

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
  storeDownloadManager?.failActiveImport('指针服务已停止，请重启软件后重试。');
  if (windowsScanMode) {
    publish({ type: 'windowsScan', initial: windowsScanMode === 'first', error: 'Windows 指针服务不可用。' });
    windowsScanMode = null;
  }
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
  if (message.type === 'busy') {
    windowBusy = message.busy;
    trialManager?.onBusyChanged(Boolean(message.busy));
    if (!message.busy && pendingMixStageDir) {
      cleanupMixStage(pendingMixStageDir);
      pendingMixStageDir = null;
    }
  }
  if (message.type === 'applyResult') {
    trialManager?.onApplyResult(Boolean(message.applied));
    if (message.applied && !trialManager?.isActive && typeof message.selected === 'string') {
      recordThemeHistory(message.selected);
    }
  }
  if (message.type === 'status') {
    const previousActive = activeThemeId;
    activeThemeId = message.active || null;
    activeFamilyId = message.family || null;
    if (activeThemeId && activeThemeId !== previousActive && !trialManager?.isActive) {
      recordThemeHistory(activeThemeId);
    }
  }
  if (message.type === 'model') {
    backendReady = true;
    activeThemeId = message.active || null;
    activeFamilyId = message.family || null;
    if (Array.isArray(message.themes)) {
      activeLibraryThemes = message.themes;
      if (storeCatalogManager && storeStateManager) publishStoreState();
      if (historyManager) publishUsageHistory();
    }
  }
  if (message.type === 'model' || message.type === 'skinPreference' && message.field === 'pool') {
    if (rotationFeedback) { rotationFeedback = ''; desktopState(); }
  }
  if (message.type === 'storeImportResult') {
    storeDownloadManager?.completeImport(message.key, message.outcome, { message: message.message, theme: message.theme });
    return;
  }
  if (message.type === 'windowsScan') {
    const initial = windowsScanMode === 'first';
    windowsScanMode = null;
    if (!message.error && !preferences.windowsScanSeen) {
      preferences = { ...preferences, windowsScanSeen: true };
      try { savePreferences(preferencesFile, preferences); }
      catch (error) { console.error('Could not remember first Windows scan:', error.message); }
    }
    publish({ ...message, initial });
    return;
  }
  if (message.type === 'randomResult') {
    if (!message.manual || message.result === 'applied') scheduleRotation(message.result);
    if (message.manual) {
      rotationFeedback = message.result === 'insufficient' ? '换肤池需要至少两套包含有效指针的皮肤。' :
        message.result === 'blocked' ? '请完成当前操作或稍后再试。' : '';
      if (rotationFeedback) notice(rotationFeedback);
      desktopState();
    }
    return;
  }
  publish(message);
  if (message.type === 'model' || message.type === 'busy' && !windowBusy) maybeScanOnFirstUse();
}

function startWindowsScan(initial) {
  if (windowsScanMode) {
    if (!initial) windowsScanMode = 'settings';
    return;
  }
  if (!backendReady || windowBusy || !postBackend({ command: 'scanWindowsSchemes' })) {
    if (!initial) publish({ type: 'windowsScan', initial: false, error: '正在处理其他操作，请稍后再试。' });
    return;
  }
  windowsScanMode = initial ? 'first' : 'settings';
  if (initial) firstWindowsScanAttempted = true;
}

function maybeScanOnFirstUse() {
  if (mainWindowOpened && !preferences.windowsScanSeen && !firstWindowsScanAttempted) startWindowsScan(true);
}

function publishStoreState() {
  if (!storeCatalogManager || !storeStateManager) return;
  publish({ type: 'storeState', state: storeStateManager.snapshot(storeCatalogManager.entries, activeLibraryThemes) });
}

function publishStoreCatalog() {
  if (!storeCatalogManager || !storeStateManager || !storeDownloadManager) return;
  publish({
    type: 'skinStoreCatalog',
    entries: storeCatalogManager.publicCatalog(),
    meta: storeCatalogManager.meta,
    state: storeStateManager.snapshot(storeCatalogManager.entries, activeLibraryThemes),
    downloads: storeDownloadManager.snapshot()
  });
}

async function refreshStoreCatalog() {
  if (!storeCatalogManager) return;
  publish({ type: 'storeCatalogLoading', loading: true });
  await storeCatalogManager.refresh(fetchGitHub);
  storeCatalogRefreshed = true;
  publish({ type: 'storeCatalogLoading', loading: false });
  publishStoreCatalog();
}

async function checkStoreUpdates(targetId) {
  if (!storeCatalogManager || !storeStateManager || checkingStoreUpdates) return;
  checkingStoreUpdates = true;
  publish({ type: 'storeUpdateCheck', checking: true, targetId: targetId || null });
  let checked = 0;
  let failed = 0;
  try {
    const installed = storeStateManager.reconcileInstalled(activeLibraryThemes);
    const targets = targetId
      ? [storeCatalogManager.find(targetId)].filter(Boolean)
      : storeCatalogManager.entries.filter(entry => Boolean(installed[entry.id]));
    for (const entry of targets) {
      try {
        const result = await checkStoreSkinLatest(entry, fetchGitHub);
        if (result?.tag) storeStateManager.recordLatestVersion(entry.id, result.tag, result.checkedAt);
        checked++;
      } catch {
        failed++;
      }
    }
    const snapshot = storeStateManager.snapshot(storeCatalogManager.entries, activeLibraryThemes);
    publish({
      type: 'storeUpdateCheck',
      checking: false,
      targetId: targetId || null,
      checked,
      failed,
      updatesCount: Object.keys(snapshot.updates).length
    });
    publish({ type: 'storeState', state: snapshot });
  } finally {
    checkingStoreUpdates = false;
  }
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
  publish({ type: 'desktopSettings', settings: preferences, nextRotation, rotationFeedback, shortcutError, mode: updater.mode, update: updater.state, canLogin: app.isPackaged });
}

function startAppWatcher() {
  if (appWatcher || !fs.existsSync(appWatchPath)) return;
  try {
    appWatcher = spawn(appWatchPath, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    appWatcher.stdin.on('error', () => {});
    appWatcher.on('error', () => { appWatcher = null; });
    appWatcher.on('exit', () => { appWatcher = null; });
    createInterface({ input: appWatcher.stdout, crlfDelay: Infinity }).on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.type === 'foreground') appSwitchController?.handleForeground(msg);
      else if (msg.type === 'runningApps') publish({ type: 'runningApps', apps: Array.isArray(msg.apps) ? msg.apps : [] });
    });
  } catch {
    appWatcher = null;
  }
}

function publishAppRulesState() {
  if (!appRulesManager || !appSwitchController) return;
  publish({ type: 'appRulesState', rules: appRulesManager.snapshot(), status: appSwitchController.status() });
}

function recordThemeHistory(themeId) {
  if (!historyManager || !Array.isArray(activeLibraryThemes) || !themeId) return;
  const theme = activeLibraryThemes.find(item => item.id === themeId);
  if (!theme) return;
  historyManager.record({ id: theme.id, family: theme.family, name: theme.name });
  publishUsageHistory();
}

function publishUsageHistory() {
  if (!historyManager) return;
  publish({ type: 'usageHistory', items: historyManager.list(activeLibraryThemes) });
  refreshTray();
}

function requestRandom(manual) {
  if (storeDownloadManager?.isBusy || trialManager?.isActive) {
    if (manual) {
      rotationFeedback = trialManager?.isActive ? '正在试用皮肤，请结束试用后再试。' : '正在下载皮肤，请完成导入后再试。';
      desktopState();
      notice(rotationFeedback);
    }
    return manual;
  }
  return postBackend({ command: 'randomApply', manual: manual ? 'yes' : 'no', pool: preferences.selectedPool ? 'selected' : 'all' });
}

function scheduleRotation(result) {
  clearTimeout(rotationTimer);
  nextRotation = null;
  rotationFeedback = '';
  if (preferences.randomEnabled) {
    const delay = rotationDelay(preferences.randomMinutes, result);
    nextRotation = Date.now() + delay;
    rotationTimer = setTimeout(() => {
      if (!backendReady || windowBusy || !requestRandom(false)) scheduleRotation('blocked');
    }, delay);
  }
  desktopState();
}

function refreshTray() {
  if (!tray) return;
  const recent = historyManager ? historyManager.list(activeLibraryThemes).slice(0, 5) : [];
  const recentMenu = recent.length
    ? [{
        label: '最近使用的皮肤',
        submenu: recent.map(item => ({
          label: item.name,
          type: 'radio',
          checked: item.id === activeThemeId || (item.family && item.family === activeFamilyId),
          click: () => {
            if (!backendReady || windowBusy || trialManager?.isActive) {
              showWindow();
              notice('正在处理其他操作，请稍后再试。');
              return;
            }
            postBackend({ command: 'system', action: 'Apply', theme: item.id, size: 0 });
          }
        }))
      }]
    : [];
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Cursor Studio', click: showWindow },
    ...recentMenu,
    { label: '立即随机换肤', click: () => randomNow() },
    { label: '定时随机换肤', type: 'checkbox', checked: preferences.randomEnabled,
      click: item => changePreferences({ randomEnabled: item.checked }) },
    { type: 'separator' },
    ...(updater.pending ? [{ label: '重启并安装更新', click: () => requestQuit(true) }] : []),
    { label: '退出 Cursor Studio', click: () => requestQuit(false) }
  ]));
}

function randomNow() {
  if (!backendReady || !requestRandom(true)) {
    showWindow();
    notice('皮肤库正在加载，请稍后再试。');
  }
}

function changePreferences(value) {
  const previous = preferences;
  const next = normalizePreferences(value, preferences);
  try {
    if (next.shortcutsEnabled && !previous.shortcutsEnabled) {
      shortcutError = shortcuts.enable();
      if (shortcutError) { desktopState(); return; }
    }
    if (app.isPackaged && next.launchAtLogin !== previous.launchAtLogin) {
      app.setLoginItemSettings({ ...loginOptions, openAtLogin: next.launchAtLogin });
      next.launchAtLogin = app.getLoginItemSettings(loginOptions).openAtLogin;
    } else if (!app.isPackaged) next.launchAtLogin = false;
    savePreferences(preferencesFile, next);
    preferences = next;
    if (!next.shortcutsEnabled && previous.shortcutsEnabled) shortcuts.disable();
    if (next.selectedPool !== previous.selectedPool) rotationFeedback = '';
    if (next.randomEnabled !== previous.randomEnabled || next.randomMinutes !== previous.randomMinutes) scheduleRotation();
    if (next.autoUpdate && !previous.autoUpdate) updater.check();
  } catch (error) {
    if (next.shortcutsEnabled && !previous.shortcutsEnabled) shortcuts.disable();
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
  mainWindowOpened = true;
  maybeScanOnFirstUse();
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
  if (trialManager?.isActive) trialManager.revert();
  trialManager?.dispose();
  appSwitchController?.dispose();
  if (appWatcher && !appWatcher.stdin.destroyed) appWatcher.stdin.end();
  if (appWatcher && !appWatcher.killed) appWatcher.kill();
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
  app.on('will-quit', () => shortcuts.disable());
  app.on('second-instance', showWindow);
  app.on('before-quit', event => {
    if (!quitting && updater) { event.preventDefault(); requestQuit(false); }
  });
  app.whenReady().then(() => {
    preferences = loadPreferences(preferencesFile);
    if (preferences.shortcutsEnabled) {
      shortcutError = shortcuts.enable();
      if (shortcutError) preferences = { ...preferences, shortcutsEnabled: false };
    }
    if (app.isPackaged) {
      const registered = app.getLoginItemSettings(loginOptions).openAtLogin;
      if (registered !== preferences.launchAtLogin && preferences.launchAtLogin)
        app.setLoginItemSettings({ ...loginOptions, openAtLogin: true });
    }
    protocol.handle('cursorstudio', request => {
      const url = new URL(request.url);
      if (url.hostname !== 'ui' || url.search) return new Response('', { status: 404 });
      if (url.pathname.startsWith('/store-preview/'))
        return storePreview(url.pathname, (input, options) => net.fetch(input, options), storeCatalogManager?.entries);
      if (!allowedPaths.has(url.pathname)) return new Response('', { status: 404 });
      const file = url.pathname === '/mascot.png' ? appAsset('packaging', 'mascot.png') :
        appAsset('webview', 'ui', url.pathname.slice(1));
      return net.fetch(pathToFileURL(file).href);
    });
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.on('will-download', event => event.preventDefault());
    updater = new UpdateService({
      version: app.getVersion(), mode: installMode(), executable: process.execPath, helper: helperPath,
      directory: path.join(dataRoot, 'updates'), fetcher: fetchGitHub,
      publish: state => { desktopState(); if (state.phase === 'ready') refreshTray(); }
    });

    storeCatalogManager = new StoreCatalogManager({ cacheFile: path.join(dataRoot, 'store-catalog-cache.json') });
    storeStateManager = new StoreStateManager(path.join(dataRoot, 'store-state.json'));
    storeDownloadManager = new StoreDownloadManager({
      directory: path.join(dataRoot, 'store-downloads'),
      downloader: (entry, destination, onProgress, signal) => downloadStoreSkin(entry, destination, onProgress, fetchGitHub, signal),
      importer: command => postBackend(command),
      canImport: () => backendReady && !windowBusy,
      onUpdate: ({ item, list }) => {
        if (item) publish({ type: 'storeDownload', ...item });
        publish({ type: 'storeDownloads', items: list });
      },
      onInstalled: ({ id, themeId, version }) => {
        const matched = Array.isArray(activeLibraryThemes) ? activeLibraryThemes.find(t => t.id === themeId) : null;
        storeStateManager.recordInstalled(id, { themeId, familyId: matched?.family || '', version });
        if (version && version !== '仓库版') storeStateManager.recordLatestVersion(id, version);
        publishStoreState();
      }
    });

    historyManager = new HistoryManager(path.join(dataRoot, 'usage-history.json'), 15);
    appRulesManager = new AppRulesManager(path.join(dataRoot, 'app-rules.json'));
    appSwitchController = new AppSwitchController({
      rulesManager: appRulesManager,
      getThemes: () => activeLibraryThemes || [],
      getActiveState: () => ({ active: activeThemeId, family: activeFamilyId }),
      canSwitch: () => backendReady && !windowBusy && !storeDownloadManager?.isBusy && !trialManager?.isActive && !quitting,
      applyTheme: themeId => postBackend({ command: 'system', action: 'Apply', theme: themeId, size: 0 }),
      undoSystem: () => postBackend({ command: 'system', action: 'Undo' }),
      onStatus: status => publish({ type: 'appRulesState', rules: appRulesManager.snapshot(), status })
    });
    trialManager = new TrialManager({
      applyTheme: themeId => postBackend({ command: 'system', action: 'Apply', theme: themeId, size: 0 }),
      undoSystem: () => postBackend({ command: 'system', action: 'Undo' }),
      onChange: state => {
        publish({ type: 'trialState', trial: state });
        if (state.outcome === 'kept') notice(`已保留皮肤「${state.lastThemeName}」。`);
        else if (state.outcome === 'reverted') notice('限时试用结束，已恢复原来的皮肤。');
        else if (state.outcome === 'failed') notice('无法启动限时试用，请稍后再试。', 'error');
      }
    });

    ipcMain.on('cursor:command', (event, request) => {
      if (!validSender(event) || !request || typeof request !== 'object') return;
      const command = request.command;
      if (command === 'desktopState') desktopState();
      else if (command === 'saveDesktopSettings') changePreferences(request.settings);
      else if (command === 'getUsageHistory') publishUsageHistory();
      else if (command === 'clearUsageHistory') {
        historyManager?.clear();
        publishUsageHistory();
      }
      else if (command === 'appRulesState') publishAppRulesState();
      else if (command === 'saveAppRulesSettings') {
        appRulesManager.setSettings(request.settings);
        if (!appRulesManager.state.enabled) appSwitchController.resetOverride();
        publishAppRulesState();
      }
      else if (command === 'saveAppRule') {
        try {
          appRulesManager.upsertRule(request.rule);
          publishAppRulesState();
          publish({ type: 'appRuleSaved', ok: true });
        } catch (error) {
          publish({ type: 'appRuleSaved', ok: false, message: error.message });
        }
      }
      else if (command === 'toggleAppRule' && typeof request.id === 'string') {
        appRulesManager.toggleRule(request.id, request.enabled);
        publishAppRulesState();
      }
      else if (command === 'deleteAppRule' && typeof request.id === 'string') {
        appRulesManager.deleteRule(request.id);
        publishAppRulesState();
      }
      else if (command === 'listRunningApps') {
        if (!appWatcher) startAppWatcher();
        if (appWatcher && !appWatcher.stdin.destroyed) appWatcher.stdin.write('{"command":"listApps"}\n');
        else publish({ type: 'runningApps', apps: [] });
      }
      else if (command === 'startTrial' && typeof request.theme === 'string') {
        if (!backendReady || windowBusy || storeDownloadManager?.isBusy) {
          notice('正在处理其他操作，请完成后再试用。');
          return;
        }
        appSwitchController.resetOverride();
        trialManager.start({ themeId: request.theme, themeName: request.name, durationSeconds: request.duration || 15 });
      }
      else if (command === 'keepTrial') trialManager.keep();
      else if (command === 'revertTrial') trialManager.revert();
      else if (command === 'mixStudioData') {
        const roleMap = readLibraryRoleMap(libraryRoot, activeLibraryThemes || []);
        publish({ type: 'mixStudioData', roleMap });
      }
      else if (command === 'createMixSkin') {
        if (!backendReady || windowBusy) {
          publish({ type: 'mixSkinResult', ok: false, message: '正在处理其他操作，请稍后再试。' });
          return;
        }
        try {
          const staged = stageMixSkin({ dataRoot, libraryRoot, name: request.name, picks: request.picks });
          pendingMixStageDir = staged.stageDir;
          if (!postBackend({ command: 'drop', paths: [staged.importPath] })) {
            cleanupMixStage(pendingMixStageDir);
            pendingMixStageDir = null;
            throw new Error('指针服务暂不可用，请重试。');
          }
          publish({ type: 'mixSkinResult', ok: true, count: staged.count });
        } catch (error) {
          publish({ type: 'mixSkinResult', ok: false, message: error.message || '创建混搭皮肤失败。' });
        }
      }
      else if (command === 'scanWindowsSchemes') startWindowsScan(false);
      else if (command === 'skinStoreCatalog') {
        publishStoreCatalog();
        if (!storeCatalogRefreshed) refreshStoreCatalog();
      }
      else if (command === 'refreshStoreCatalog') refreshStoreCatalog();
      else if (command === 'checkStoreUpdates') checkStoreUpdates(typeof request.id === 'string' ? request.id : null);
      else if (command === 'toggleStoreWishlist' && typeof request.id === 'string') {
        if (storeCatalogManager.find(request.id)) {
          storeStateManager.toggleWishlist(request.id);
          publishStoreState();
        }
      }
      else if (command === 'downloadStoreSkin' && typeof request.id === 'string') {
        const entry = storeCatalogManager.find(request.id);
        if (entry) storeDownloadManager.enqueue(entry, { isUpdate: Boolean(request.update) });
      }
      else if (command === 'cancelStoreDownload' && typeof request.id === 'string') {
        storeDownloadManager.cancel(request.id);
      }
      else if (command === 'retryStoreDownload' && typeof request.id === 'string') {
        storeDownloadManager.retry(request.id, id => storeCatalogManager.find(id));
      }
      else if (command === 'clearStoreDownloads') {
        storeDownloadManager.clearFinished();
      }
      else if (command === 'openSkinRelease' || command === 'searchSkinGitHub' || command === 'openStoreSubmit') {
        try {
          const url = storeUrl(request, storeCatalogManager.entries);
          if (url) shell.openExternal(url).catch(() => notice('无法打开默认浏览器。', 'error'));
        } catch (error) {
          notice(error.message || '无法打开链接。', 'error');
        }
      }
      else if (command === 'checkUpdates') updater.check();
      else if (command === 'restartUpdate' && updater.pending) requestQuit(true);
      else if (command === 'randomNow') randomNow();
      else if (command === 'cancelQuit') restartForUpdate = false;
      else if (visibleCommands.has(command)) {
        const input = { ...request };
        delete input.paths;
        const sent = postBackend(input);
        if (!sent && command === 'ready') backendUnavailable();
        if (command === 'ready') {
          desktopState();
          publishUsageHistory();
        }
      }
    });
    ipcMain.on('cursor:drop', (event, request, paths) => {
      if (!validSender(event) || !Array.isArray(paths) || paths.length > 512 ||
          !paths.every(item => typeof item === 'string' && path.isAbsolute(item)) ||
          !['drop', 'mappingDrop'].includes(request?.command)) return;
      postBackend({ command: request.command, key: request.key, paths });
    });

    startBackend();
    startAppWatcher();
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
