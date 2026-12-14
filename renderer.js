const { ipcRenderer } = require('electron');

/* ============================================================
   ГЛОБАЛЬНОЕ СОСТОЯНИЕ
   ============================================================ */
const params = new URLSearchParams(window.location.search);
const state = {
  incognito: params.get('incognito') === '1',
  tabs: [],
  activeTabId: null,
  closedTabs: [],        // стек для Ctrl+Shift+T
  nextTabId: 1,
  splitTabId: null,
  splitActive: false,
  settings: {
    theme: 'graphite',
    accent: '#4a9eff',
    turbo: false,
    bookmarksBar: true,
    tabSleepMin: 5,      // 0=off, иначе минуты
    defaultEngine: 'google',
    forceDark: false,
    wallpaper: 'default',
    wallpaperCustom: null,
    wallpaperBlur: 0,
    wallpaperDim: 0,
    effects: 'none',
    notes: '',
    speedDial: [
      { title: 'YouTube', url: 'https://youtube.com' },
      { title: 'Google', url: 'https://google.com' },
      { title: 'ВКонтакте', url: 'https://vk.com' },
      { title: 'Telegram', url: 'https://web.telegram.org' },
      { title: 'GitHub', url: 'https://github.com' },
      { title: 'Wikipedia', url: 'https://wikipedia.org' },
      { title: 'Яндекс', url: 'https://ya.ru' },
      { title: 'TikTok', url: 'https://tiktok.com' },
    ],
  },
  history: [],
  bookmarks: [],
};

const SEARCH_ENGINES = {
  google:     { name: 'Google',     url: 'https://www.google.com/search?q=' },
  yandex:     { name: 'Яндекс',     url: 'https://yandex.ru/search/?text=' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  bing:       { name: 'Bing',       url: 'https://www.bing.com/search?q=' },
  brave:      { name: 'Brave',      url: 'https://search.brave.com/search?q=' },
};

const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const UA_MOBILE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

/* ============================================================
   УТИЛИТЫ
   ============================================================ */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

function loadStorage(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
}
function saveStorage(key, value) {
  if (state.incognito) return;
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

function formatBytes(b) {
  if (!b) return '0 Б';
  const k = 1024, sizes = ['Б', 'КБ', 'МБ', 'ГБ'];
  const i = Math.floor(Math.log(b) / Math.log(k));
  return (b / Math.pow(k, i)).toFixed(1) + ' ' + sizes[i];
}
function formatSpeed(bps) { return formatBytes(bps) + '/с'; }
function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const diff = (now - d) / 1000;
  if (diff < 60) return 'только что';
  if (diff < 3600) return `${Math.floor(diff/60)} мин назад`;
  if (diff < 86400) return `${Math.floor(diff/3600)} ч назад`;
  return d.toLocaleDateString('ru-RU') + ' ' + d.toLocaleTimeString('ru-RU', {hour:'2-digit', minute:'2-digit'});
}
function uid() { return Math.random().toString(36).slice(2, 10); }

function isLikelyUrl(text) {
  const t = text.trim();
  if (!t) return false;
  if (/^https?:\/\//i.test(t)) return true;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#].*)?$/i.test(t)) return true;
  if (/^localhost(:\d+)?/i.test(t)) return true;
  return false;
}
function toUrl(text) {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) return t;
  if (isLikelyUrl(t)) return 'https://' + t;
  const eng = SEARCH_ENGINES[state.settings.defaultEngine] || SEARCH_ENGINES.google;
  return eng.url + encodeURIComponent(t);
}
function hostOf(url) { try { return new URL(url).hostname; } catch { return ''; } }
function faviconFor(url) { return `https://www.google.com/s2/favicons?domain=${hostOf(url)}&sz=32`; }

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

/* ============================================================
   ТЕМА / НАСТРОЙКИ
   ============================================================ */
function applySettings() {
  const root = document.documentElement;
  root.setAttribute('data-theme', state.settings.theme === 'graphite' ? '' : state.settings.theme);
  root.style.setProperty('--accent', state.settings.accent);
  document.body.setAttribute('data-turbo', state.settings.turbo ? '1' : '0');
  document.body.classList.toggle('incognito', state.incognito);
  if (state.incognito) root.setAttribute('data-theme', 'incognito');

  $('#bookmarksbar').classList.toggle('hidden', !state.settings.bookmarksBar);
  applyWallpaper();
  applyEffects();
  renderBookmarksBar();
  renderSpeedDial();
  renderNTPEngine();
}

function applyWallpaper() {
  const bg = $('#ntp-bg');
  bg.classList.remove('custom');
  if (state.settings.wallpaper === 'default') {
    bg.style.background = '';
  } else if (state.settings.wallpaper === 'custom' && state.settings.wallpaperCustom) {
    bg.classList.add('custom');
    bg.style.backgroundImage = `url(${state.settings.wallpaperCustom})`;
    const blur = state.settings.wallpaperBlur || 0;
    const dim = state.settings.wallpaperDim || 0;
    bg.style.filter = `blur(${blur}px) brightness(${1 - dim/100})`;
    bg.style.transform = blur > 0 ? 'scale(1.05)' : '';
  } else {
    const walls = {
      'wall-1': 'linear-gradient(135deg, #1a1a2e 0%, #16213e 50%, #0f3460 100%)',
      'wall-2': 'linear-gradient(135deg, #232526 0%, #414345 100%)',
      'wall-3': 'linear-gradient(135deg, #0f2027 0%, #203a43 50%, #2c5364 100%)',
      'wall-4': 'linear-gradient(135deg, #134e5e 0%, #71b280 100%)',
    };
    bg.style.background = walls[state.settings.wallpaper] || '';
  }
}

/* ============================================================
   CANVAS-ЭФФЕКТЫ
   ============================================================ */
let effectsRAF = null;
function applyEffects() {
  if (effectsRAF) { cancelAnimationFrame(effectsRAF); effectsRAF = null; }
  const canvas = $('#ntp-effects-canvas');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const kind = state.settings.effects;
  if (kind === 'none' || state.settings.turbo) return;

  function resize() {
    canvas.width = canvas.clientWidth * devicePixelRatio;
    canvas.height = canvas.clientHeight * devicePixelRatio;
  }
  resize();
  window.addEventListener('resize', resize);

  const particles = [];
  const COUNT = kind === 'matrix' ? 80 : 120;

  if (kind === 'snow' || kind === 'rain') {
    for (let i = 0; i < COUNT; i++) {
      particles.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        vx: (Math.random() - 0.5) * (kind === 'snow' ? 0.6 : 0.2),
        vy: kind === 'snow' ? 0.5 + Math.random() * 0.8 : 4 + Math.random() * 6,
        size: kind === 'snow' ? 1 + Math.random() * 2.5 : 1 + Math.random(),
        alpha: 0.4 + Math.random() * 0.6,
      });
    }
  } else if (kind === 'stars') {
    for (let i = 0; i < COUNT; i++) {
      particles.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        r: Math.random() * 1.4 + 0.3,
        phase: Math.random() * Math.PI * 2,
        speed: 0.005 + Math.random() * 0.02,
      });
    }
  } else if (kind === 'matrix') {
    const cols = Math.floor(canvas.width / (14 * devicePixelRatio));
    for (let i = 0; i < cols; i++) {
      particles.push({ x: i * 14 * devicePixelRatio, y: Math.random() * canvas.height, speed: 2 + Math.random() * 6 });
    }
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (kind === 'snow') {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      for (const p of particles) {
        ctx.globalAlpha = p.alpha;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * devicePixelRatio, 0, Math.PI * 2); ctx.fill();
        p.x += p.vx * devicePixelRatio; p.y += p.vy * devicePixelRatio;
        if (p.y > canvas.height) { p.y = -10; p.x = Math.random() * canvas.width; }
        if (p.x < 0 || p.x > canvas.width) p.vx *= -1;
      }
    } else if (kind === 'rain') {
      ctx.strokeStyle = 'rgba(150,200,255,0.5)';
      ctx.lineWidth = 1 * devicePixelRatio;
      for (const p of particles) {
        ctx.globalAlpha = p.alpha;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, p.y + p.size * 6 * devicePixelRatio); ctx.stroke();
        p.x += p.vx * devicePixelRatio; p.y += p.vy * devicePixelRatio;
        if (p.y > canvas.height) { p.y = -10; p.x = Math.random() * canvas.width; }
      }
    } else if (kind === 'stars') {
      for (const p of particles) {
        p.phase += p.speed;
        ctx.globalAlpha = 0.5 + 0.5 * Math.sin(p.phase);
        ctx.fillStyle = '#e0e0ff';
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * devicePixelRatio, 0, Math.PI * 2); ctx.fill();
      }
    } else if (kind === 'matrix') {
      ctx.font = `${14 * devicePixelRatio}px monospace`;
      for (const p of particles) {
        ctx.fillStyle = `rgba(80,255,120,${0.3 + Math.random() * 0.4})`;
        ctx.fillText(String.fromCharCode(0x30A0 + Math.random() * 96 | 0), p.x, p.y);
        p.y += p.speed * devicePixelRatio;
        if (p.y > canvas.height) p.y = -10;
      }
    }
    ctx.globalAlpha = 1;
    effectsRAF = requestAnimationFrame(draw);
  }
  draw();
}

/* ============================================================
   ВКЛАДКИ
   ============================================================ */
function createTab(url = 'flow://newtab', opts = {}) {
  const id = 'tab-' + state.nextTabId++;
  const tab = {
    id,
    title: 'Новая вкладка',
    favicon: null,
    url,
    state: url.startsWith('flow://') ? 'ntp' : 'web',
    pinned: false,
    muted: false,
    sleeping: false,
    audible: false,
    webview: null,
    webContentsId: null,
    lastActive: Date.now(),
    zoomFactor: 1,
    uaMode: 'desktop',
    canBack: false,
    canForward: false,
    incognito: state.incognito,
    created: Date.now(),
  };
  state.tabs.push(tab);
  renderTabs();
  activateTab(tab.id);

  if (tab.state === 'web') {
    ensureWebview(tab, url);
  }
  if (!opts.skipHistory) addHistory(url, tab.title);
  return tab;
}

function activateTab(id) {
  const tab = state.tabs.find(t => t.id === id);
  if (!tab) return;
  const prev = state.activeTabId;
  state.activeTabId = id;
  tab.lastActive = Date.now();

  if (tab.sleeping) wakeTab(tab);
  if (tab.state === 'web' && !tab.webview) ensureWebview(tab, tab.url);

  updateVisibility();
  renderTabs();
  updateNavFromActive();
  updateShieldBadge();
  updateOmniboxDisplay();
}

function closeTab(id, opts = {}) {
  const idx = state.tabs.findIndex(t => t.id === id);
  if (idx === -1) return;
  const tab = state.tabs[idx];

  if (!opts.noHistoryStack && !state.incognito) {
    state.closedTabs.push({ url: tab.url, title: tab.title, favicon: tab.favicon });
    if (state.closedTabs.length > 25) state.closedTabs.shift();
  }
  destroyWebview(tab);
  state.tabs.splice(idx, 1);

  if (state.activeTabId === id) {
    const next = state.tabs[idx] || state.tabs[idx - 1] || state.tabs[0];
    if (next) activateTab(next.id);
    else createTab();
  } else {
    renderTabs();
    updateVisibility();
  }
}

function restoreClosedTab() {
  if (!state.closedTabs.length) return;
  const last = state.closedTabs.pop();
  createTab(last.url);
}

/* ─────────── Webview ─────────── */
function ensureWebview(tab, url) {
  if (tab.webview) return tab.webview;

  const pane = document.createElement('div');
  pane.className = 'webview-pane';
  pane.dataset.tabId = tab.id;
  if (tab.id !== state.activeTabId) pane.classList.add('hidden');

  const wv = document.createElement('webview');
  wv.setAttribute('src', url);
  wv.setAttribute('partition', tab.incognito ? 'incognito' : 'persist:main');
  wv.setAttribute('allowpopups', 'false');
  wv.setAttribute('useragent', tab.uaMode === 'mobile' ? UA_MOBILE : UA_DESKTOP);
  pane.appendChild(wv);
  $('#webviews-container').appendChild(pane);
  tab.webview = wv;
  tab.pane = pane;

  wv.addEventListener('did-attach', () => {
    try { tab.webContentsId = wv.getWebContentsId(); } catch {}
  });
  wv.addEventListener('dom-ready', () => {
    try { tab.webContentsId = wv.getWebContentsId(); } catch {}
    applyForceDarkToWebview(tab);
    try { wv.setZoomFactor(tab.zoomFactor || 1); } catch {}
    try { wv.setAudioMuted(!!tab.muted); } catch {}
  });
  wv.addEventListener('did-start-loading', () => {
    if (tab.id === state.activeTabId) setReloadButton('stop');
  });
  wv.addEventListener('did-stop-loading', () => {
    if (tab.id === state.activeTabId) setReloadButton('reload');
    updateNavFromActive();
    // Проверка звука
    setTimeout(() => updateAudible(tab), 500);
  });
  wv.addEventListener('did-fail-load', e => {
    if (e.errorCode !== -3 && e.errorCode !== -1) {
      tab.title = 'Ошибка загрузки';
      renderTabs();
    }
  });
  wv.addEventListener('page-title-updated', e => {
    tab.title = e.title || hostOf(tab.url) || 'Без названия';
    renderTabs();
    if (tab.id === state.activeTabId) updateOmniboxDisplay();
  });
  wv.addEventListener('page-favicon-updated', e => {
    if (e.favicons && e.favicons[0]) {
      tab.favicon = e.favicons[0];
      renderTabs();
      renderBookmarksBar();
    }
  });
  wv.addEventListener('did-navigate', e => {
    tab.url = e.url;
    updateNavFromActive();
    updateOmniboxDisplay();
    updateShieldBadge();
    if (tab.id === state.activeTabId) addHistory(e.url, tab.title);
    updateAudible(tab);
  });
  wv.addEventListener('did-navigate-in-page', e => {
    tab.url = e.url;
    updateNavFromActive();
    updateOmniboxDisplay();
  });
  wv.addEventListener('found-in-page', e => {
    if (e.result) {
      $('#find-counter').textContent = `${e.result.activeMatchOrdinal || 0}/${e.result.matches || 0}`;
    }
  });
  wv.addEventListener('media-started-playing', () => updateAudible(tab));
  wv.addEventListener('media-paused', () => setTimeout(() => updateAudible(tab), 300));
  return wv;
}

function destroyWebview(tab) {
  if (tab.webview) {
    try { tab.webview.remove(); } catch {}
    tab.webview = null;
  }
  if (tab.pane) {
    try { tab.pane.remove(); } catch {}
    tab.pane = null;
  }
  tab.webContentsId = null;
}

function updateAudible(tab) {
  if (!tab.webview) return;
  let audible = false;
  try { audible = tab.webview.isCurrentlyAudible?.() || false; } catch { audible = false; }
  if (tab.audible !== audible) {
    tab.audible = audible;
    renderTabs();
  }
}

function setReloadButton(mode) {
  const btn = $('#btn-reload');
  btn.innerHTML = mode === 'stop'
    ? '<svg width="16" height="16"><use href="#i-stop"/></svg>'
    : '<svg width="16" height="16"><use href="#i-reload"/></svg>';
}

function updateNavFromActive() {
  const tab = activeTab();
  if (!tab) return;
  const canBack = tab.webview ? (() => { try { return tab.webview.canGoBack(); } catch { return false; } })() : false;
  const canFwd  = tab.webview ? (() => { try { return tab.webview.canGoForward(); } catch { return false; } })() : false;
  $('#btn-back').disabled = !canBack;
  $('#btn-fwd').disabled = !canFwd;
  $('#btn-ua').innerHTML = tab.uaMode === 'mobile'
    ? '<svg width="16" height="16"><use href="#i-mobile"/></svg>'
    : '<svg width="16" height="16"><use href="#i-desktop"/></svg>';
  $('#btn-ua').title = `Режим: ${tab.uaMode === 'mobile' ? 'Мобильный' : 'ПК'}`;
  $('#sb-zoom-indicator').textContent = Math.round((tab.zoomFactor || 1) * 100) + '%';
  $('#sb-zoom-indicator').classList.toggle('hidden', (tab.zoomFactor || 1) === 1);

  const isBookmarked = state.bookmarks.some(b => b.url === tab.url);
  $('#btn-bookmark').innerHTML = isBookmarked
    ? '<svg width="16" height="16"><use href="#i-star-fill"/></svg>'
    : '<svg width="16" height="16"><use href="#i-star"/></svg>';
}

function updateOmniboxDisplay() {
  const tab = activeTab();
  const disp = $('#omnibox-display');
  const input = $('#omnibox-input');
  if (!tab || tab.state === 'ntp') {
    disp.querySelector('.omni-host').textContent = 'flow://newtab';
    disp.querySelector('.omni-path').textContent = '';
    input.value = '';
    return;
  }
  try {
    const u = new URL(tab.url);
    const secure = u.protocol === 'https:';
    disp.querySelector('.omni-lock').style.display = secure ? 'block' : 'none';
    disp.querySelector('.omni-host').textContent = u.hostname + (u.port ? ':' + u.port : '');
    disp.querySelector('.omni-path').textContent = u.pathname + u.search + u.hash;
    input.value = tab.url;
  } catch {
    disp.querySelector('.omni-host').textContent = tab.url;
    disp.querySelector('.omni-path').textContent = '';
    input.value = tab.url;
  }
}

function activeTab() { return state.tabs.find(t => t.id === state.activeTabId); }

/* ─────────── Рендер вкладок ─────────── */
function renderTabs() {
  const container = $('#tabs-container');
  container.innerHTML = '';
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className = 'tab';
    if (tab.id === state.activeTabId) el.classList.add('active');
    if (tab.pinned) el.classList.add('pinned');
    if (tab.sleeping) el.classList.add('sleeping');
    if (tab.audible && !tab.muted) el.classList.add('sound-on');
    el.dataset.tabId = tab.id;

    const fav = document.createElement('div');
    fav.className = 'tab-favicon';
    if (tab.sleeping) {
      fav.innerHTML = '<span class="tab-sleep-icon">☾</span>';
    } else if (tab.favicon) {
      fav.innerHTML = `<img src="${escapeHtml(tab.favicon)}" onerror="this.parentElement.textContent='${escapeHtml((tab.title||'?')[0].toUpperCase())}';this.remove()">`;
    } else {
      fav.textContent = (tab.title || '?')[0].toUpperCase();
    }

    const title = document.createElement('div');
    title.className = 'tab-title';
    title.textContent = tab.muted ? '🔇 ' + tab.title : tab.title;

    const close = document.createElement('button');
    close.className = 'tab-close';
    close.innerHTML = '<svg width="10" height="10"><use href="#i-close"/></svg>';
    close.addEventListener('click', e => { e.stopPropagation(); closeTab(tab.id); });

    el.append(fav, title, close);
    el.addEventListener('click', () => activateTab(tab.id));
    el.addEventListener('contextmenu', e => {
      e.preventDefault();
      showTabContextMenu(e.clientX, e.clientY, tab);
    });
    container.appendChild(el);
  }
}

/* ─────────── Видимость webview/NTP ─────────── */
function updateVisibility() {
  const tab = activeTab();
  const ntp = $('#ntp-container');
  if (!tab || tab.state === 'ntp') {
    ntp.classList.remove('hidden');
    $$('.webview-pane').forEach(p => p.classList.add('hidden'));
  } else {
    ntp.classList.add('hidden');
    $$('.webview-pane').forEach(p => p.classList.toggle('hidden', p.dataset.tabId !== tab.id));
  }
  // Split view
  if (state.splitActive && state.splitTabId && state.splitTabId !== state.activeTabId) {
    const splitPane = $$('.webview-pane').find(p => p.dataset.tabId === state.splitTabId);
    if (splitPane) splitPane.classList.remove('hidden');
  }
}

/* ─────────── Сон вкладок ─────────── */
function sleepTab(tab) {
  if (tab.sleeping || tab.pinned || tab.audible || tab.id === state.activeTabId || tab.state === 'ntp') return;
  if (!tab.webview) return;
  tab.sleeping = true;
  tab.url = tab.webview.getAttribute('src') || tab.url;
  try { tab.title = tab.webview.getAttribute('src') ? tab.title : tab.title; } catch {}
  destroyWebview(tab);
  renderTabs();
}

function wakeTab(tab) {
  if (!tab.sleeping) return;
  tab.sleeping = false;
  ensureWebview(tab, tab.url);
}

function sleepCheck() {
  const min = state.settings.tabSleepMin;
  if (!min || min <= 0) return;
  const threshold = min * 60 * 1000;
  const now = Date.now();
  for (const tab of state.tabs) {
    if (tab.id === state.activeTabId) continue;
    if (tab.pinned || tab.audible || tab.sleeping || tab.state === 'ntp') continue;
    if (now - tab.lastActive > threshold) sleepTab(tab);
  }
}

function freeMemoryNow() {
  for (const tab of state.tabs) {
    if (tab.id === state.activeTabId) continue;
    if (tab.pinned || tab.audible) continue;
    sleepTab(tab);
  }
}

/* ─────────── NTP ─────────── */
function renderSpeedDial() {
  const cont = $('#speed-dial');
  cont.innerHTML = '';
  for (const d of state.settings.speedDial) {
    const el = document.createElement('div');
    el.className = 'sd-item';
    el.innerHTML = `
      <div class="sd-favicon"><img src="${escapeHtml(faviconFor(d.url))}" onerror="this.style.display='none';this.parentElement.textContent='${escapeHtml(d.title[0]?.toUpperCase()||'?')}'"></div>
      <div class="sd-title">${escapeHtml(d.title)}</div>
      <button class="sd-remove" title="Удалить">×</button>
    `;
    el.addEventListener('click', e => {
      if (e.target.classList.contains('sd-remove')) return;
      navigateActiveTab(d.url);
    });
    el.querySelector('.sd-remove').addEventListener('click', e => {
      e.stopPropagation();
      state.settings.speedDial = state.settings.speedDial.filter(x => x.url !== d.url);
      saveStorage('settings', state.settings);
      renderSpeedDial();
    });
    cont.appendChild(el);
  }
}

function renderNTPEngine() {
  const sel = $('#ntp-engine');
  sel.innerHTML = '';
  for (const [key, eng] of Object.entries(SEARCH_ENGINES)) {
    const o = document.createElement('option');
    o.value = key;
    o.textContent = eng.name;
    if (key === state.settings.defaultEngine) o.selected = true;
    sel.appendChild(o);
  }
}

function navigateActiveTab(textOrUrl) {
  const tab = activeTab();
  if (!tab) return;
  const url = isLikelyUrl(textOrUrl) ? toUrl(textOrUrl) : toUrl(textOrUrl);
  tab.state = 'web';
  tab.url = url;
  tab.sleeping = false;
  if (!tab.webview) ensureWebview(tab, url);
  else { try { tab.webview.loadURL(url); } catch {} }
  updateVisibility();
  updateOmniboxDisplay();
  addHistory(url, tab.title);
}

/* ─────────── История ─────────── */
function addHistory(url, title) {
  if (state.incognito) return;
  if (url.startsWith('flow://')) return;
  state.history.unshift({ url, title: title || hostOf(url), timestamp: Date.now() });
  if (state.history.length > 1000) state.history.length = 1000;
  saveStorage('history', state.history);
  renderSidebarHistory();
}

function renderSidebarHistory() {
  const list = $('#sb-history-list');
  list.innerHTML = '';
  for (const h of state.history.slice(0, 50)) {
    const el = document.createElement('div');
    el.className = 'sb-history-item';
    el.innerHTML = `<div class="sb-history-title">${escapeHtml(h.title)}</div><div class="sb-history-url">${escapeHtml(hostOf(h.url))}</div>`;
    el.addEventListener('click', () => navigateActiveTab(h.url));
    list.appendChild(el);
  }
}

/* ─────────── Закладки ─────────── */
function renderBookmarksBar() {
  const cont = $('#bookmarksbar-items');
  cont.innerHTML = '';
  for (const b of state.bookmarks) {
    const el = document.createElement('div');
    el.className = 'bookmark-item';
    el.innerHTML = `<div class="bookmark-favicon"><img src="${escapeHtml(b.favicon || faviconFor(b.url))}" style="width:100%;height:100%" onerror="this.remove()"></div><span>${escapeHtml(b.title)}</span>`;
    el.addEventListener('click', () => navigateActiveTab(b.url));
    el.addEventListener('contextmenu', e => {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, [
        { label: 'Открыть в новой вкладке', action: () => createTab(b.url) },
        { label: 'Удалить', action: () => { state.bookmarks = state.bookmarks.filter(x => x.url !== b.url); saveStorage('bookmarks', state.bookmarks); renderBookmarksBar(); updateNavFromActive(); } }
      ]);
    });
    cont.appendChild(el);
  }
}

function toggleBookmark() {
  const tab = activeTab();
  if (!tab || tab.state === 'ntp') return;
  const idx = state.bookmarks.findIndex(b => b.url === tab.url);
  if (idx >= 0) {
    state.bookmarks.splice(idx, 1);
  } else {
    state.bookmarks.push({ url: tab.url, title: tab.title || hostOf(tab.url), favicon: tab.favicon || faviconFor(tab.url) });
  }
  saveStorage('bookmarks', state.bookmarks);
  renderBookmarksBar();
  updateNavFromActive();
}

/* ─────────── Щит трекеров ─────────── */
function updateShieldBadge() {
  const tab = activeTab();
  const badge = $('#shield-count');
  if (!tab || !tab.webContentsId) { badge.classList.add('zero'); return; }
  ipcRenderer.invoke('get-tracker-count', tab.webContentsId).then(count => {
    badge.textContent = count;
    badge.classList.toggle('zero', count === 0);
  });
}

ipcRenderer.on('tracker-blocked', (_e, { webContentsId, count }) => {
  const tab = state.tabs.find(t => t.webContentsId === webContentsId);
  if (tab && tab.id === state.activeTabId) {
    const badge = $('#shield-count');
    badge.textContent = count;
    badge.classList.remove('zero');
  }
});

/* ─────────── Force Dark Mode ─────────── */
function applyForceDarkToWebview(tab) {
  if (!tab.webview || !state.settings.forceDark) return;
  const css = `
    html { filter: invert(1) hue-rotate(180deg) !important; background: #fff !important; }
    img, video, iframe, canvas, svg, embed, object,
    [style*="background-image"] {
      filter: invert(1) hue-rotate(180deg) !important;
    }
  `;
  try { tab.webview.insertCSS(css, { cssOrigin: 'user' }); } catch {}
}

function reapplyForceDarkAll() {
  for (const tab of state.tabs) {
    if (tab.webview) {
      if (state.settings.forceDark) applyForceDarkToWebview(tab);
      else { try { tab.webview.reload(); } catch {} }
    }
  }
}

/* ─────────── Поиск по странице ─────────── */
let findRequestId = null;
function openFindBar() {
  $('#find-bar').classList.remove('hidden');
  $('#find-input').focus();
  $('#find-input').select();
}
function closeFindBar() {
  $('#find-bar').classList.add('hidden');
  const tab = activeTab();
  if (tab && tab.webview) {
    try { tab.webview.stopFindInPage('clearSelection'); } catch {}
  }
  findRequestId = null;
}

/* ─────────── Загрузки ─────────── */
function renderDownloadsModal() {
  const modal = createModal('Загрузки', `
    <div id="dl-list"></div>
    <div style="margin-top:12px;text-align:right">
      <button class="btn-secondary" id="dl-clear">Очистить список</button>
    </div>
  `);
  const renderList = async () => {
    const list = await ipcRenderer.invoke('get-downloads');
    const cont = modal.body.querySelector('#dl-list');
    cont.innerHTML = '';
    if (list.length === 0) {
      cont.innerHTML = '<div style="color:var(--text-2);padding:20px;text-align:center">Нет загрузок</div>';
      return;
    }
    for (const dl of list.reverse()) {
      const percent = dl.totalBytes ? Math.round(dl.receivedBytes / dl.totalBytes * 100) : 0;
      const stateClass = dl.state === 'completed' ? 'done' : dl.state === 'interrupted' ? 'error' : '';
      const row = document.createElement('div');
      row.className = 'list-row';
      row.innerHTML = `
        <div class="list-icon">↓</div>
        <div class="list-body">
          <div class="list-title">${escapeHtml(dl.filename)}</div>
          <div class="list-sub">
            ${dl.state === 'completed' ? formatBytes(dl.totalBytes) + ' — завершено' :
              dl.state === 'interrupted' ? 'Ошибка' :
              `${formatBytes(dl.receivedBytes)} / ${formatBytes(dl.totalBytes)} • ${formatSpeed(dl.speed)}`}
          </div>
          <div class="dl-progress"><div class="dl-progress-fill ${stateClass}" style="width:${percent}%"></div></div>
        </div>
        <div>
          ${dl.state === 'completed' ? `<button class="list-action" data-open="${escapeHtml(dl.savePath)}">Открыть</button>
            <button class="list-action" data-show="${escapeHtml(dl.savePath)}">Папка</button>` : ''}
        </div>
      `;
      row.querySelectorAll('[data-open]').forEach(btn => btn.addEventListener('click', () => ipcRenderer.invoke('open-path', btn.dataset.open)));
      row.querySelectorAll('[data-show]').forEach(btn => btn.addEventListener('click', () => ipcRenderer.invoke('show-item', btn.dataset.show)));
      cont.appendChild(row);
    }
  };
  renderList();
  modal.body.querySelector('#dl-clear').addEventListener('click', async () => {
    await ipcRenderer.invoke('clear-downloads');
    renderList();
  });
  modal.onUpdate = renderList;
  currentDownloadsModal = modal;
}

let currentDownloadsModal = null;
ipcRenderer.on('download-started', () => currentDownloadsModal?.onUpdate?.());
ipcRenderer.on('download-progress', () => currentDownloadsModal?.onUpdate?.());
ipcRenderer.on('download-done', () => currentDownloadsModal?.onUpdate?.());

/* ─────────── Модалки ─────────── */
function createModal(title, html, opts = {}) {
  const overlay = $('#modal-overlay');
  const container = $('#modal-container');
  overlay.classList.remove('hidden');
  container.classList.remove('hidden');

  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.innerHTML = `
    <div class="modal-header">
      <div class="modal-title">${escapeHtml(title)}</div>
      <button class="modal-close"><svg width="14" height="14"><use href="#i-close"/></svg></button>
    </div>
    <div class="modal-body">${html}</div>
  `;
  container.innerHTML = '';
  container.appendChild(modal);

  const close = () => {
    overlay.classList.add('hidden');
    container.classList.add('hidden');
    container.innerHTML = '';
    if (opts.onClose) opts.onClose();
  };
  modal.querySelector('.modal-close').addEventListener('click', close);
  overlay.onclick = close;
  modal.addEventListener('click', e => e.stopPropagation());

  return { modal, body: modal.querySelector('.modal-body'), close };
}

/* ─────────── Контекстное меню ─────────── */
function showContextMenu(x, y, items) {
  const menu = $('#context-menu');
  menu.innerHTML = '';
  for (const it of items) {
    if (it.sep) {
      const s = document.createElement('div');
      s.className = 'ctx-sep';
      menu.appendChild(s);
      continue;
    }
    const el = document.createElement('div');
    el.className = 'ctx-item' + (it.disabled ? ' disabled' : '');
    el.innerHTML = (it.icon ? `<span class="ctx-icon"><svg width="14" height="14"><use href="#${it.icon}"/></svg></span>` : '') + escapeHtml(it.label);
    el.addEventListener('click', () => {
      hideContextMenu();
      it.action();
    });
    menu.appendChild(el);
  }
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  menu.classList.remove('hidden');

  // Поправить позицию если выходит за экран
  requestAnimationFrame(() => {
    const r = menu.getBoundingClientRect();
    if (r.right > window.innerWidth) menu.style.left = (window.innerWidth - r.width - 8) + 'px';
    if (r.bottom > window.innerHeight) menu.style.top = (window.innerHeight - r.height - 8) + 'px';
  });
}
function hideContextMenu() { $('#context-menu').classList.add('hidden'); }
document.addEventListener('click', hideContextMenu);

function showTabContextMenu(x, y, tab) {
  showContextMenu(x, y, [
    { label: tab.pinned ? 'Открепить вкладку' : 'Закрепить вкладку', icon: 'i-pin', action: () => { tab.pinned = !tab.pinned; renderTabs(); } },
    { label: 'Дублировать вкладку', icon: 'i-copy', action: () => createTab(tab.url) },
    { sep: true },
    { label: tab.muted ? 'Включить звук' : 'Отключить звук', icon: tab.muted ? 'i-sound' : 'i-mute', action: () => {
        tab.muted = !tab.muted;
        try { tab.webview?.setAudioMuted(tab.muted); } catch {}
        renderTabs();
      } },
    { label: 'Усыпить вкладку', icon: 'i-moon', action: () => { sleepTab(tab); } },
    { sep: true },
    { label: 'Закрыть вкладку', icon: 'i-close', action: () => closeTab(tab.id) },
    { label: 'Закрыть другие вкладки', action: () => {
        const toKeep = [tab.id];
        for (const t of [...state.tabs]) if (!toKeep.includes(t.id)) closeTab(t.id, { noHistoryStack: true });
      } },
    { label: 'Закрыть вкладки справа', action: () => {
        const idx = state.tabs.indexOf(tab);
        for (let i = state.tabs.length - 1; i > idx; i--) closeTab(state.tabs[i].id, { noHistoryStack: true });
      } },
  ]);
}

/* ─────────── Меню браузера ─────────── */
function showMainMenu() {
  const btn = $('#btn-menu');
  const r = btn.getBoundingClientRect();
  const items = [
    { label: 'Новая вкладка', icon: 'i-plus', action: () => createTab() },
    { label: 'Новое окно', action: () => ipcRenderer.invoke('new-window') },
    { label: 'Окно Инкогнито', icon: 'i-mask', action: () => ipcRenderer.invoke('new-incognito-window') },
    { sep: true },
    { label: 'История', icon: 'i-history', action: showHistoryModal },
    { label: 'Загрузки', icon: 'i-download', action: renderDownloadsModal },
    { label: 'Закладки', icon: 'i-star', action: showBookmarksModal },
    { sep: true },
    { label: 'Настройки', icon: 'i-settings', action: showSettingsModal },
    { label: 'О браузере', action: showAboutModal },
    { sep: true },
    { label: 'Очистить данные браузера', action: async () => {
        if (confirm('Удалить историю, кэш и куки?')) {
          await ipcRenderer.invoke('clear-browser-data');
          state.history = [];
          saveStorage('history', []);
          renderSidebarHistory();
        }
      } },
  ];
  showContextMenu(r.left - 160, r.bottom + 6, items);
}

/* ─────────── Модалки: История ─────────── */
function showHistoryModal() {
  const items = state.history.map(h => `
    <div class="list-row" data-url="${escapeHtml(h.url)}">
      <div class="list-icon"><img src="${escapeHtml(faviconFor(h.url))}" onerror="this.remove()"></div>
      <div class="list-body">
        <div class="list-title">${escapeHtml(h.title)}</div>
        <div class="list-sub">${escapeHtml(h.url)} — ${formatTime(h.timestamp)}</div>
      </div>
      <button class="list-action" data-remove="${escapeHtml(h.url)}">×</button>
    </div>
  `).join('');
  const modal = createModal('История', `
    ${items || '<div style="color:var(--text-2);padding:20px;text-align:center">История пуста</div>'}
    <div style="margin-top:12px;text-align:right"><button class="btn-secondary" id="hist-clear">Очистить историю</button></div>
  `);
  modal.body.querySelectorAll('.list-row').forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.dataset.remove) {
        state.history = state.history.filter(h => h.url !== e.target.dataset.remove);
        saveStorage('history', state.history);
        e.target.closest('.list-row').remove();
        renderSidebarHistory();
        return;
      }
      navigateActiveTab(row.dataset.url);
      modal.close();
    });
  });
  modal.body.querySelector('#hist-clear').addEventListener('click', () => {
    state.history = [];
    saveStorage('history', []);
    renderSidebarHistory();
    modal.close();
  });
}

/* ─────────── Модалки: Закладки ─────────── */
function showBookmarksModal() {
  const items = state.bookmarks.map(b => `
    <div class="list-row" data-url="${escapeHtml(b.url)}">
      <div class="list-icon"><img src="${escapeHtml(b.favicon || faviconFor(b.url))}" onerror="this.remove()"></div>
      <div class="list-body">
        <div class="list-title">${escapeHtml(b.title)}</div>
        <div class="list-sub">${escapeHtml(b.url)}</div>
      </div>
      <button class="list-action" data-remove="${escapeHtml(b.url)}">×</button>
    </div>
  `).join('');
  const modal = createModal('Закладки', items || '<div style="color:var(--text-2);padding:20px;text-align:center">Закладок нет</div>');
  modal.body.querySelectorAll('.list-row').forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.dataset.remove) {
        state.bookmarks = state.bookmarks.filter(b => b.url !== e.target.dataset.remove);
        saveStorage('bookmarks', state.bookmarks);
        e.target.closest('.list-row').remove();
        renderBookmarksBar();
        updateNavFromActive();
        return;
      }
      navigateActiveTab(row.dataset.url);
      modal.close();
    });
  });
}

/* ─────────── Модалки: О браузере ─────────── */
function showAboutModal() {
  createModal('О браузере', `
    <div style="text-align:center;padding:20px 0">
      <div style="font-size:32px;font-weight:300;margin-bottom:8px;background:linear-gradient(135deg,var(--text-0),var(--accent));-webkit-background-clip:text;-webkit-text-fill-color:transparent">FlowBrowser</div>
      <div style="color:var(--text-2);margin-bottom:20px">Версия 1.0.0</div>
      <div style="color:var(--text-1);line-height:1.6;margin-bottom:24px">
        Быстрый и приватный браузер на базе Electron и Chromium.<br>
        Встроенный блокировщик трекеров, умная заморозка вкладок,<br>
        полноценный набор функций Chrome и Edge.
      </div>
      <div style="background:var(--bg-1);padding:12px;border-radius:8px;border:1px solid var(--border);display:inline-block">
        <div style="font-size:12px;color:var(--text-2);margin-bottom:4px">Разработчик</div>
        <button class="tg-btn" onclick="window.openExternal('https://t.me/farmideveloper')">@farmideveloper</button>
      </div>
      <div style="margin-top:20px;font-size:11px;color:var(--text-3)">
        Electron ${process.versions.electron} • Chromium ${process.versions.chrome} • Node ${process.versions.node}
      </div>
    </div>
  `);
}

/* ─────────── Модалки: Настройки ─────────── */
function showSettingsModal() {
  const s = state.settings;
  const html = `
    <h3>Внешний вид</h3>
    <div class="setting-row">
      <div><div class="setting-label">Тема</div><div class="setting-desc">Цветовая схема интерфейса</div></div>
      <div class="setting-control" style="display:flex;gap:6px">
        ${['graphite','amoled','frost','nord'].map(t => `
          <div class="theme-card ${s.theme===t?'active':''}" data-theme="${t}" style="padding:6px;width:60px">
            <div class="theme-preview preview-${t}" style="height:28px"></div>
            <div style="font-size:10px;margin-top:4px">${t[0].toUpperCase()+t.slice(1)}</div>
          </div>
        `).join('')}
      </div>
    </div>
    <div class="setting-row">
      <div class="setting-label">Акцентный цвет</div>
      <div class="setting-control"><input type="color" id="set-accent" value="${s.accent}" style="width:60px;height:28px;border:none;background:none;cursor:pointer"></div>
    </div>
    <div class="setting-row">
      <div><div class="setting-label">Панель закладок</div><div class="setting-desc">Показывать под адресной строкой</div></div>
      <div class="setting-control"><label class="switch"><input type="checkbox" id="set-bookmarksbar" ${s.bookmarksBar?'checked':''}><span class="switch-track"></span></label></div>
    </div>

    <h3>Производительность</h3>
    <div class="setting-row">
      <div><div class="setting-label">Режим Турбо</div><div class="setting-desc">Отключить все анимации и размытия</div></div>
      <div class="setting-control"><label class="switch"><input type="checkbox" id="set-turbo" ${s.turbo?'checked':''}><span class="switch-track"></span></label></div>
    </div>
    <div class="setting-row">
      <div><div class="setting-label">Сон неактивных вкладок</div><div class="setting-desc">Выгружать из памяти через</div></div>
      <div class="setting-control">
        <select id="set-sleep">
          <option value="0" ${s.tabSleepMin===0?'selected':''}>Отключено</option>
          <option value="1" ${s.tabSleepMin===1?'selected':''}>1 минуту</option>
          <option value="5" ${s.tabSleepMin===5?'selected':''}>5 минут</option>
          <option value="15" ${s.tabSleepMin===15?'selected':''}>15 минут</option>
        </select>
      </div>
    </div>

    <h3>Поиск</h3>
    <div class="setting-row">
      <div class="setting-label">Поисковая система по умолчанию</div>
      <div class="setting-control">
        <select id="set-engine">
          ${Object.entries(SEARCH_ENGINES).map(([k,v]) => `<option value="${k}" ${s.defaultEngine===k?'selected':''}>${v.name}</option>`).join('')}
        </select>
      </div>
    </div>

    <h3>Оформление новой вкладки</h3>
    <div class="setting-row" style="flex-direction:column;align-items:stretch;gap:10px">
      <div class="setting-label">Обои</div>
      <div class="wallpaper-grid">
        <div class="wp-card wp-default ${s.wallpaper==='default'?'active':''}" data-wp="default"></div>
        <div class="wp-card wp-1 ${s.wallpaper==='wall-1'?'active':''}" data-wp="wall-1"></div>
        <div class="wp-card wp-2 ${s.wallpaper==='wall-2'?'active':''}" data-wp="wall-2"></div>
        <div class="wp-card wp-3 ${s.wallpaper==='wall-3'?'active':''}" data-wp="wall-3"></div>
        <div class="wp-card wp-4 ${s.wallpaper==='wall-4'?'active':''}" data-wp="wall-4"></div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <input type="file" id="set-wallpaper-file" accept="image/*" style="font-size:11px">
        <button class="btn-secondary" id="set-wallpaper-reset">Сбросить</button>
      </div>
      <div>
        <label style="font-size:11px;color:var(--text-2)">Размытие: <span id="blur-val">${s.wallpaperBlur}</span>px</label>
        <input type="range" id="set-blur" min="0" max="20" value="${s.wallpaperBlur}">
      </div>
      <div>
        <label style="font-size:11px;color:var(--text-2)">Затемнение: <span id="dim-val">${s.wallpaperDim}</span>%</label>
        <input type="range" id="set-dim" min="0" max="80" value="${s.wallpaperDim}">
      </div>
    </div>
    <div class="setting-row">
      <div class="setting-label">Эффекты (Canvas 60 FPS)</div>
      <div class="setting-control">
        <select id="set-effects">
          <option value="none" ${s.effects==='none'?'selected':''}>Нет</option>
          <option value="snow" ${s.effects==='snow'?'selected':''}>Снег</option>
          <option value="rain" ${s.effects==='rain'?'selected':''}>Дождь</option>
          <option value="stars" ${s.effects==='stars'?'selected':''}>Звёздная пыль</option>
          <option value="matrix" ${s.effects==='matrix'?'selected':''}>Матрица</option>
        </select>
      </div>
    </div>

    <h3>Контент</h3>
    <div class="setting-row">
      <div><div class="setting-label">Ночной режим для сайтов</div><div class="setting-desc">Инверсия цветов (Force Dark)</div></div>
      <div class="setting-control"><label class="switch"><input type="checkbox" id="set-force-dark" ${s.forceDark?'checked':''}><span class="switch-track"></span></label></div>
    </div>
  `;
  const modal = createModal('Настройки', html);

  // Обработчики
  modal.body.querySelectorAll('.theme-card').forEach(el => {
    el.addEventListener('click', () => {
      s.theme = el.dataset.theme;
      saveStorage('settings', s);
      applySettings();
      modal.body.querySelectorAll('.theme-card').forEach(x => x.classList.toggle('active', x.dataset.theme === s.theme));
    });
  });
  modal.body.querySelector('#set-accent').addEventListener('input', e => {
    s.accent = e.target.value; saveStorage('settings', s); applySettings();
  });
  modal.body.querySelector('#set-bookmarksbar').addEventListener('change', e => {
    s.bookmarksBar = e.target.checked; saveStorage('settings', s); applySettings();
  });
  modal.body.querySelector('#set-turbo').addEventListener('change', e => {
    s.turbo = e.target.checked; saveStorage('settings', s); applySettings();
  });
  modal.body.querySelector('#set-sleep').addEventListener('change', e => {
    s.tabSleepMin = +e.target.value; saveStorage('settings', s);
  });
  modal.body.querySelector('#set-engine').addEventListener('change', e => {
    s.defaultEngine = e.target.value; saveStorage('settings', s); renderNTPEngine();
  });
  modal.body.querySelectorAll('.wp-card').forEach(el => {
    el.addEventListener('click', () => {
      s.wallpaper = el.dataset.wp;
      saveStorage('settings', s);
      applyWallpaper();
      modal.body.querySelectorAll('.wp-card').forEach(x => x.classList.toggle('active', x.dataset.wp === s.wallpaper));
    });
  });
  modal.body.querySelector('#set-wallpaper-file').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      s.wallpaper = 'custom';
      s.wallpaperCustom = reader.result;
      saveStorage('settings', s);
      applyWallpaper();
    };
    reader.readAsDataURL(f);
  });
  modal.body.querySelector('#set-wallpaper-reset').addEventListener('click', () => {
    s.wallpaper = 'default'; s.wallpaperCustom = null;
    saveStorage('settings', s); applyWallpaper();
  });
  modal.body.querySelector('#set-blur').addEventListener('input', e => {
    s.wallpaperBlur = +e.target.value;
    modal.body.querySelector('#blur-val').textContent = e.target.value;
    saveStorage('settings', s); applyWallpaper();
  });
  modal.body.querySelector('#set-dim').addEventListener('input', e => {
    s.wallpaperDim = +e.target.value;
    modal.body.querySelector('#dim-val').textContent = e.target.value;
    saveStorage('settings', s); applyWallpaper();
  });
  modal.body.querySelector('#set-effects').addEventListener('change', e => {
    s.effects = e.target.value; saveStorage('settings', s); applyEffects();
  });
  modal.body.querySelector('#set-force-dark').addEventListener('change', e => {
    s.forceDark = e.target.checked; saveStorage('settings', s); reapplyForceDarkAll();
  });
}

/* ============================================================
   КНОПКИ НАВИГАЦИИ
   ============================================================ */
$('#btn-back').addEventListener('click', () => { const t = activeTab(); try { t?.webview?.goBack(); } catch {} });
$('#btn-fwd').addEventListener('click', () => { const t = activeTab(); try { t?.webview?.goForward(); } catch {} });
$('#btn-reload').addEventListener('click', () => {
  const t = activeTab();
  if (!t?.webview) return;
  try {
    const isLoading = t.webview.isLoading?.() || false;
    if (isLoading) t.webview.stop(); else t.webview.reload();
  } catch {}
});
$('#btn-home').addEventListener('click', () => {
  const t = activeTab();
  if (!t) return;
  t.state = 'ntp';
  t.url = 'flow://newtab';
  destroyWebview(t);
  t.title = 'Новая вкладка';
  renderTabs();
  updateVisibility();
  updateOmniboxDisplay();
});

$('#btn-shield').addEventListener('click', () => {
  const tab = activeTab();
  ipcRenderer.invoke('get-tracker-count', tab?.webContentsId).then(c => {
    alert(`Заблокировано трекеров на этой странице: ${c || 0}`);
  });
});

$('#btn-bookmark').addEventListener('click', toggleBookmark);

$('#btn-zoom').addEventListener('click', () => {
  const t = activeTab();
  if (!t) return;
  const r = $('#btn-zoom').getBoundingClientRect();
  showContextMenu(r.left - 60, r.bottom + 6, [
    { label: '− Уменьшить', action: () => setZoom(t, (t.zoomFactor || 1) - 0.1) },
    { label: 'Сбросить (100%)', action: () => setZoom(t, 1) },
    { label: '+ Увеличить', action: () => setZoom(t, (t.zoomFactor || 1) + 0.1) },
  ]);
});
function setZoom(tab, factor) {
  factor = Math.max(0.5, Math.min(3, +factor.toFixed(2)));
  tab.zoomFactor = factor;
  try { tab.webview?.setZoomFactor(factor); } catch {}
  updateNavFromActive();
}

$('#btn-ua').addEventListener('click', () => {
  const t = activeTab();
  if (!t) return;
  t.uaMode = t.uaMode === 'desktop' ? 'mobile' : 'desktop';
  try {
    t.webview?.setUserAgent(t.uaMode === 'mobile' ? UA_MOBILE : UA_DESKTOP);
    t.webview?.reload();
  } catch {}
  updateNavFromActive();
});

$('#btn-split').addEventListener('click', () => {
  state.splitActive = !state.splitActive;
  $('#btn-split').classList.toggle('active', state.splitActive);
  if (state.splitActive) {
    const active = activeTab();
    const other = state.tabs.find(t => t.id !== active.id && t.state === 'web' && !t.sleeping);
    if (!other) {
      state.splitActive = false;
      $('#btn-split').classList.remove('active');
      alert('Нужна ещё одна открытая вкладка для разделённого экрана.');
      return;
    }
    state.splitTabId = other.id;
    if (!other.webview) ensureWebview(other, other.url);
    $('#webviews-container').classList.add('split');
    // Убедимся, что обе панели видны
    setTimeout(() => {
      $$('.webview-pane').forEach(p => {
        if (p.dataset.tabId === active.id || p.dataset.tabId === state.splitTabId) {
          p.classList.remove('hidden');
        } else p.classList.add('hidden');
      });
      // Resizer
      if (!document.querySelector('.split-resizer')) {
        const resizer = document.createElement('div');
        resizer.className = 'split-resizer';
        const panes = $$('.webview-pane').filter(p => !p.classList.contains('hidden'));
        if (panes.length === 2) {
          panes[1].parentElement.insertBefore(resizer, panes[1]);
          initResizer(resizer, panes[0], panes[1]);
        }
      }
    }, 50);
  } else {
    $('#webviews-container').classList.remove('split');
    document.querySelector('.split-resizer')?.remove();
    state.splitTabId = null;
    updateVisibility();
    $$('.webview-pane').forEach(p => p.style.flex = '');
  }
});

function initResizer(resizer, paneA, paneB) {
  let dragging = false;
  resizer.addEventListener('mousedown', e => {
    dragging = true;
    e.preventDefault();
    document.body.style.cursor = 'col-resize';
  });
  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    const rect = paneA.parentElement.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const pct = Math.max(20, Math.min(80, relX / rect.width * 100));
    paneA.style.flex = `0 0 ${pct}%`;
    paneB.style.flex = `1`;
  });
  document.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      document.body.style.cursor = '';
    }
  });
}

$('#btn-sidebar').addEventListener('click', () => {
  $('#sidebar').classList.toggle('hidden');
  $('#btn-sidebar').classList.toggle('active', !$('#sidebar').classList.contains('hidden'));
});

$('#btn-menu').addEventListener('click', showMainMenu);

/* ─────────── Управление окном ─────────── */
$('#btn-min').addEventListener('click', () => ipcRenderer.invoke('window-minimize'));
$('#btn-max').addEventListener('click', () => ipcRenderer.invoke('window-maximize'));
$('#btn-close').addEventListener('click', () => ipcRenderer.invoke('window-close'));
ipcRenderer.on('window-state', (_e, s) => {
  $('#btn-max').innerHTML = s === 'maximized'
    ? '<svg width="16" height="16"><use href="#i-restore"/></svg>'
    : '<svg width="16" height="16"><use href="#i-max"/></svg>';
});

/* ─────────── Омнибокс ─────────── */
const omniDisplay = $('#omnibox-display');
const omniInput = $('#omnibox-input');
const omniDropdown = $('#omnibox-dropdown');

omniDisplay.addEventListener('focus', () => {
  omniDisplay.style.display = 'none';
  omniInput.style.display = 'block';
  omniInput.focus();
  omniInput.select();
});
omniDisplay.addEventListener('click', () => omniDisplay.focus());

omniInput.addEventListener('blur', () => {
  setTimeout(() => {
    if (!omniDropdown.matches(':hover')) {
      omniDropdown.classList.add('hidden');
      omniInput.style.display = 'none';
      omniDisplay.style.display = 'flex';
    }
  }, 150);
});

omniInput.addEventListener('input', () => {
  const val = omniInput.value.trim();
  if (!val) { omniDropdown.classList.add('hidden'); return; }
  const suggestions = [];
  // Прямой URL
  if (isLikelyUrl(val)) {
    suggestions.push({ type: 'url', title: 'Перейти: ' + val, url: toUrl(val) });
  }
  // Из истории и закладок
  const q = val.toLowerCase();
  const seen = new Set();
  for (const src of [...state.bookmarks, ...state.history]) {
    if (seen.has(src.url)) continue;
    if (src.url.toLowerCase().includes(q) || (src.title || '').toLowerCase().includes(q)) {
      seen.add(src.url);
      suggestions.push({ type: 'suggest', title: src.title || hostOf(src.url), url: src.url });
    }
    if (suggestions.length > 6) break;
  }
  // Поиск
  if (!isLikelyUrl(val)) {
    const eng = SEARCH_ENGINES[state.settings.defaultEngine] || SEARCH_ENGINES.google;
    suggestions.push({ type: 'search', title: `Поиск: ${val}`, url: eng.url + encodeURIComponent(val) });
  }
  renderOmniSuggestions(suggestions);
});

let omniSelectedIdx = -1;
function renderOmniSuggestions(suggestions) {
  if (!suggestions.length) { omniDropdown.classList.add('hidden'); return; }
  omniDropdown.classList.remove('hidden');
  omniDropdown.innerHTML = '';
  omniSelectedIdx = -1;
  suggestions.forEach((s, i) => {
    const el = document.createElement('div');
    el.className = 'omni-suggest';
    el.innerHTML = `
      <span class="omni-suggest-icon"><svg width="14" height="14"><use href="#${s.type === 'search' ? 'i-search' : s.type === 'url' ? 'i-fwd' : 'i-history'}"/></svg></span>
      <div class="omni-suggest-body">
        <div class="omni-suggest-title">${escapeHtml(s.title)}</div>
        <div class="omni-suggest-url">${escapeHtml(s.url)}</div>
      </div>
    `;
    el.addEventListener('click', () => {
      omniInput.value = s.url;
      commitOmnibox();
    });
    omniDropdown.appendChild(el);
  });
}

omniInput.addEventListener('keydown', e => {
  const items = omniDropdown.querySelectorAll('.omni-suggest');
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    omniSelectedIdx = Math.min(items.length - 1, omniSelectedIdx + 1);
    items.forEach((it, i) => it.classList.toggle('selected', i === omniSelectedIdx));
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    omniSelectedIdx = Math.max(0, omniSelectedIdx - 1);
    items.forEach((it, i) => it.classList.toggle('selected', i === omniSelectedIdx));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (omniSelectedIdx >= 0 && items[omniSelectedIdx]) {
      items[omniSelectedIdx].click();
    } else {
      commitOmnibox();
    }
  } else if (e.key === 'Escape') {
    omniInput.blur();
    omniDropdown.classList.add('hidden');
  }
});

function commitOmnibox() {
  const val = omniInput.value.trim();
  if (!val) return;
  navigateActiveTab(val);
  omniInput.blur();
  omniDropdown.classList.add('hidden');
}

/* ─────────── NTP поиск ─────────── */
$('#ntp-search-form').addEventListener('submit', e => {
  e.preventDefault();
  const val = $('#ntp-search-input').value.trim();
  if (!val) return;
  navigateActiveTab(val);
  $('#ntp-search-input').value = '';
});
$('#ntp-engine').addEventListener('change', e => {
  state.settings.defaultEngine = e.target.value;
  saveStorage('settings', state.settings);
});

$('#btn-add-dial').addEventListener('click', () => {
  const url = prompt('URL сайта (например, https://example.com):');
  if (!url) return;
  const title = prompt('Название:', hostOf(url) || url) || hostOf(url) || url;
  state.settings.speedDial.push({ title, url: toUrl(url) });
  saveStorage('settings', state.settings);
  renderSpeedDial();
});

$('#btn-open-tg').addEventListener('click', () => navigateActiveTab('https://t.me/farmideveloper'));

/* ─────────── Sidebar ─────────── */
$$('.sb-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('.sb-tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    $$('.sb-panel').forEach(p => p.classList.add('hidden'));
    $('#sb-panel-' + btn.dataset.panel).classList.remove('hidden');
  });
});

// Notes autosave
$('#notes-textarea').value = state.settings.notes || '';
$('#notes-textarea').addEventListener('input', e => {
  state.settings.notes = e.target.value;
  saveStorage('settings', state.settings);
});

// Calculator
$('#calc-input').addEventListener('input', e => {
  const expr = e.target.value.trim();
  if (!expr) { $('#calc-result').textContent = '0'; return; }
  if (!/^[\d+\-*/(). %]+$/.test(expr)) { $('#calc-result').textContent = 'Ошибка'; return; }
  try {
    const safeExpr = expr.replace(/%/g, '/100');
    const res = Function('"use strict"; return (' + safeExpr + ')')();
    $('#calc-result').textContent = isFinite(res) ? res : 'Ошибка';
  } catch {
    $('#calc-result').textContent = '...';
  }
});

/* ─────────── Поиск по странице ─────────── */
$('#find-input').addEventListener('input', e => {
  const tab = activeTab();
  if (!tab?.webview) return;
  const q = e.target.value;
  if (!q) {
    try { tab.webview.stopFindInPage('clearSelection'); } catch {}
    $('#find-counter').textContent = '0/0';
    return;
  }
  try { findRequestId = tab.webview.findInPage(q); } catch {}
});
$('#find-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const tab = activeTab();
    const q = e.target.value;
    if (!q || !tab?.webview) return;
    try { tab.webview.findInPage(q, { findNext: true, forward: !e.shiftKey }); } catch {}
  } else if (e.key === 'Escape') {
    closeFindBar();
  }
});
$('#find-prev').addEventListener('click', () => {
  const tab = activeTab(); const q = $('#find-input').value;
  if (q && tab?.webview) try { tab.webview.findInPage(q, { findNext: true, forward: false }); } catch {}
});
$('#find-next').addEventListener('click', () => {
  const tab = activeTab(); const q = $('#find-input').value;
  if (q && tab?.webview) try { tab.webview.findInPage(q, { findNext: true, forward: true }); } catch {}
});
$('#find-close').addEventListener('click', closeFindBar);

/* ─────────── Кнопка Освободить память ─────────── */
$('#btn-free-mem').addEventListener('click', () => {
  freeMemoryNow();
  updateMemoryUI();
});

/* ─────────── Обновление памяти ─────────── */
async function updateMemoryUI() {
  try {
    const info = await ipcRenderer.invoke('get-memory');
    $('#sb-memory').textContent = `ОЗУ: ${info.totalMB} МБ`;
    $('#sb-processes').textContent = `${info.processCount} проц.`;
  } catch {}
}
setInterval(updateMemoryUI, 5000);
updateMemoryUI();

/* ─────────── Вкладки: базовые действия ─────────── */
$('#btn-new-tab').addEventListener('click', () => createTab());
$('#btn-pin-tabs').addEventListener('click', () => {
  // Показать все вкладки (просто переключим фокус на первую)
  if (state.tabs.length > 1) {
    const idx = state.tabs.findIndex(t => t.id === state.activeTabId);
    const next = state.tabs[(idx + 1) % state.tabs.length];
    activateTab(next.id);
  }
});

/* ─────────── IPC: новые вкладки из webview ─────────── */
ipcRenderer.on('open-new-tab', (_e, { url }) => {
  createTab(url);
});

/* ─────────── Горячие клавиши ─────────── */
document.addEventListener('keydown', e => {
  const ctrl = e.ctrlKey || e.metaKey;
  const shift = e.shiftKey;

  if (ctrl && !shift && e.key === 't') { e.preventDefault(); createTab(); }
  else if (ctrl && !shift && e.key === 'w') { e.preventDefault(); if (state.activeTabId) closeTab(state.activeTabId); }
  else if (ctrl && shift && e.key.toLowerCase() === 't') { e.preventDefault(); restoreClosedTab(); }
  else if (ctrl && e.key === 'Tab') {
    e.preventDefault();
    const idx = state.tabs.findIndex(t => t.id === state.activeTabId);
    const next = state.tabs[(idx + 1) % state.tabs.length];
    if (next) activateTab(next.id);
  }
  else if (ctrl && shift && e.key === 'Tab') {
    e.preventDefault();
    const idx = state.tabs.findIndex(t => t.id === state.activeTabId);
    const next = state.tabs[(idx - 1 + state.tabs.length) % state.tabs.length];
    if (next) activateTab(next.id);
  }
  else if (ctrl && !shift && /^[1-9]$/.test(e.key)) {
    e.preventDefault();
    const idx = +e.key - 1;
    if (state.tabs[idx]) activateTab(state.tabs[idx].id);
  }
  else if (ctrl && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    omniDisplay.focus();
  }
  else if (ctrl && e.key.toLowerCase() === 'r' || e.key === 'F5') {
    e.preventDefault();
    const t = activeTab(); try { t?.webview?.reload(); } catch {}
  }
  else if (ctrl && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    openFindBar();
  }
  else if (ctrl && shift && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    ipcRenderer.invoke('new-incognito-window');
  }
  else if (ctrl && shift && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    state.settings.bookmarksBar = !state.settings.bookmarksBar;
    saveStorage('settings', state.settings);
    applySettings();
  }
  else if (e.key === 'F12') {
    e.preventDefault();
    const t = activeTab(); try { t?.webview?.openDevTools(); } catch {}
  }
  else if (ctrl && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    toggleBookmark();
  }
  else if (ctrl && e.key.toLowerCase() === 'h') {
    e.preventDefault();
    showHistoryModal();
  }
  else if (ctrl && e.key.toLowerCase() === 'j') {
    e.preventDefault();
    renderDownloadsModal();
  }
  else if (ctrl && e.key === '+') {
    e.preventDefault();
    const t = activeTab(); if (t) setZoom(t, (t.zoomFactor || 1) + 0.1);
  }
  else if (ctrl && e.key === '-') {
    e.preventDefault();
    const t = activeTab(); if (t) setZoom(t, (t.zoomFactor || 1) - 0.1);
  }
  else if (ctrl && e.key === '0') {
    e.preventDefault();
    const t = activeTab(); if (t) setZoom(t, 1);
  }
});

/* ─────────── Глобальный экспорт для onclick в About ─────────── */
window.openExternal = url => ipcRenderer.invoke('open-external', url);

/* ============================================================
   ИНИЦИАЛИЗАЦИЯ
   ============================================================ */
function init() {
  // Загрузить настройки, историю, закладки
  if (!state.incognito) {
    const savedSettings = loadStorage('settings', null);
    if (savedSettings) state.settings = { ...state.settings, ...savedSettings };
    state.history = loadStorage('history', []);
    state.bookmarks = loadStorage('bookmarks', []);
  }
  applySettings();
  renderSidebarHistory();
  renderBookmarksBar();
  renderSpeedDial();
  renderNTPEngine();

  // Создать первую вкладку (NTP)
  createTab('flow://newtab', { skipHistory: true });

  // Запустить таймер сна вкладок
  setInterval(sleepCheck, 30000);

  // Обновлять память
  setInterval(updateMemoryUI, 5000);

  // Периодически проверять звук активных вкладок
  setInterval(() => {
    for (const t of state.tabs) if (t.webview) updateAudible(t);
  }, 2000);
}

init();
