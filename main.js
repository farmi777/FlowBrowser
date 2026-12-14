const { app, BrowserWindow, ipcMain, session, shell, Menu, BrowserView } = require('electron');
const path = require('path');

/* ─────────── Жёсткая оптимизация V8 / Chromium ─────────── */
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('process-per-site');
app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,CanvasOopRasterization,BackForwardCache');
app.commandLine.appendSwitch('disable-features', 'Translate,OptimizationHints');
app.commandLine.appendSwitch('force-color-profile', 'srgb');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

/* ─────────── Список трекеров / рекламных сетей ─────────── */
const TRACKER_DOMAINS = new Set([
  'doubleclick.net', 'googlesyndication.com', 'google-analytics.com',
  'googletagmanager.com', 'googleadservices.com', 'googletagservices.com',
  'adservice.google.com', 'pagead2.googlesyndication.com',
  'mc.yandex.ru', 'metrika.yandex.ru', 'an.yandex.ru',
  'connect.facebook.net', 'graph.facebook.com',
  'criteo.com', 'criteo.net', 'adroll.com', 'adnxs.com',
  'rubiconproject.com', 'pubmatic.com', 'openx.net', 'taboola.com',
  'outbrain.com', 'revcontent.com', 'hotjar.com', 'mixpanel.com',
  'segment.io', 'amplitude.com', 'scorecardresearch.com', 'quantserve.com',
  'comscore.com', 'ads.yahoo.com', 'advertising.com', 'adsafeprotected.com',
  'amazon-adsystem.com', 'bidswitch.net', 'casalemedia.com', 'mgid.com',
  'propellerads.com', 'popads.net', 'popcash.net', 'adsrvr.org',
  'agkn.com', 'mathtag.com', 'smartadserver.com', 'yieldmo.com',
  'advertising.amazon.com', 'ads.linkedin.com', 'analytics.twitter.com',
  'static.ads-twitter.com', 'ads.tiktok.com', 'analytics.tiktok.com',
]);

const trackerStats = new Map(); // webContentsId -> number of blocked requests
const downloads = new Map();

/* ─────────── Утилиты ─────────── */
function isTracker(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    for (const d of TRACKER_DOMAINS) {
      if (host === d || host.endsWith('.' + d)) return true;
    }
  } catch (_) { /* некорректный URL — не трекер */ }
  return false;
}

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function getMemoryInfo() {
  const mu = process.memoryUsage();
  const metrics = app.getAppMetrics();
  let totalMB = 0;
  const processes = metrics.map(m => {
    const mb = Math.round(m.memory.workingSetSize / 1024);
    totalMB += mb;
    return { pid: m.pid, type: m.type, cpu: +(m.cpu.percentCPUUsage || 0).toFixed(1), mb };
  });
  return {
    main: { rss: Math.round(mu.rss / 1048576), heapUsed: Math.round(mu.heapUsed / 1048576) },
    totalMB,
    processCount: processes.length,
    processes,
  };
}

/* ─────────── Блокировщик трекеров ─────────── */
function attachTrackingBlocker(ses) {
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
    if (isTracker(details.url)) {
      const wcId = details.webContentsId;
      if (wcId != null) {
        const next = (trackerStats.get(wcId) || 0) + 1;
        trackerStats.set(wcId, next);
        broadcast('tracker-blocked', { webContentsId: wcId, count: next });
      }
      return cb({ cancel: true });
    }
    cb({});
  });
}

function setupSessions() {
  attachTrackingBlocker(session.defaultSession);
  // Инкогнито-сессия живёт в памяти (без persist:), при закрытии окна данные уничтожаются.
  attachTrackingBlocker(session.fromPartition('incognito'));
}

/* ─────────── Менеджер загрузок ─────────── */
function setupDownloads() {
  const handler = (event, item) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const filename = item.getFilename();
    const savePath = path.join(app.getPath('downloads'), filename);
    item.setSavePath(savePath);
    const dl = {
      id, filename, savePath, url: item.getURL(),
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0, state: 'downloading',
      startTime: Date.now(), speed: 0,
    };
    downloads.set(id, dl);
    broadcast('download-started', dl);

    item.on('updated', (_e, state) => {
      dl.receivedBytes = item.getReceivedBytes();
      const elapsed = (Date.now() - dl.startTime) / 1000;
      dl.speed = elapsed > 0 ? dl.receivedBytes / elapsed : 0;
      dl.state = state === 'interrupted' ? 'interrupted' : 'downloading';
      broadcast('download-progress', { ...dl });
    });
    item.once('done', (_e, state) => {
      dl.state = state;
      dl.receivedBytes = item.getReceivedBytes();
      broadcast('download-done', { ...dl });
    });
  };
  session.defaultSession.on('will-download', handler);
  session.fromPartition('incognito').on('will-download', handler);
}

/* ─────────── Перехват новых окон (webview target=_blank) ─────────── */
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => {
    broadcast('open-new-tab', { url });
    return { action: 'deny' };
  });
  contents.on('destroyed', () => trackerStats.delete(contents.id));
  // Разрешаем полноэкранное видео (YouTube 4K)
  contents.on('enter-html-full-screen', () => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (win) win.setFullScreen(true);
  });
  contents.on('leave-html-full-screen', () => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (win) win.setFullScreen(false);
  });
});

/* ─────────── Окно ─────────── */
function createWindow(query = {}) {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: query.incognito ? '#190d2a' : '#1f1f23',
    frame: false, titleBarStyle: 'hidden', show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webviewTag: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  win.loadFile('index.html', { query });
  win.once('ready-to-show', () => win.show());
  win.on('maximize',   () => win.webContents.send('window-state', 'maximized'));
  win.on('unmaximize', () => win.webContents.send('window-state', 'normal'));
}

/* ─────────── IPC ─────────── */
ipcMain.handle('get-memory', () => getMemoryInfo());
ipcMain.handle('get-tracker-count', (_e, wcId) => trackerStats.get(wcId) || 0);

ipcMain.handle('clear-browser-data', async () => {
  const ses = session.defaultSession;
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearAuthCache();
  return { ok: true };
});

ipcMain.handle('open-external', async (_e, url) => {
  await shell.openExternal(url);
  return { ok: true };
});

ipcMain.handle('show-item', (_e, p) => { shell.showItemInFolder(p); return { ok: true }; });
ipcMain.handle('open-path', async (_e, p) => {
  const err = await shell.openPath(p);
  return { ok: !err, error: err };
});

ipcMain.handle('get-downloads', () => Array.from(downloads.values()));
ipcMain.handle('clear-downloads', () => { downloads.clear(); return { ok: true }; });

ipcMain.handle('window-minimize', () => BrowserWindow.getFocusedWindow()?.minimize());
ipcMain.handle('window-maximize', () => {
  const w = BrowserWindow.getFocusedWindow();
  if (!w) return;
  w.isMaximized() ? w.unmaximize() : w.maximize();
});
ipcMain.handle('window-close', () => BrowserWindow.getFocusedWindow()?.close());

ipcMain.handle('new-incognito-window', () => { createWindow({ incognito: '1' }); });
ipcMain.handle('new-window', () => { createWindow(); });

/* ─────────── Lifecycle ─────────── */
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  setupSessions();
  setupDownloads();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// Отключаем утечки: закрываем сессии инкогнито при закрытии окна
app.on('window-all-closed', () => {
  session.fromPartition('incognito').clearStorageData().catch(() => {});
});
