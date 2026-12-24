'use strict';

const bridge = window.cursorStudio;
const byId = id => document.getElementById(id);
const grid = byId('role-grid');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const model = { themes: [], roles: [], selected: null, active: null, family: null, filter: 'all', busy: false, size: 1, sizeKnown: false, view: 'home' };
const pending = new Map();
const rasterCache = new Map();
const inFlight = new Map();
const roleSets = new Map();
let cachedBytes = 0;
const sizeDrafts = new Map();
let autoObserver = null;
let toAnimate = new Set();
let coverObserver = null;
let requestId = 0;
let renderId = 0;
let hover = null;
let previewSizeTimer = 0;
let detailPixels = 0;
let currentPeek = null;
let peekStartTimer = 0;
let peekCloseTimer = 0;
let managedTheme = null;
let toastTimer = 0;
let toastDuration = 0;
let peekCount = Number(localStorage.getItem('peek-count'));
if (![1, 3, 6, 9].includes(peekCount)) peekCount = 1;
let mapping = null;
let mappingDraft = null;
let leaveTarget = null;
let leaveAfterApply = false;
let requestedTheme = null;
let roleToReset = null;
let rolePreviewTimer = 0;
let importView = null;
let currentWindows = null;
let windowsCards = [];
let scanInSettings = false;
let pendingWindowsImport = null;
let shownWindowsImport = null;
let storeCatalog = null;
let storeMeta = null;
let storeState = { installed: {}, wishlist: [], latestVersions: {}, updates: {} };
let storeCatalogLoading = false;
let storeUpdateChecking = false;
let selectedStoreId = null;
const storeDownloads = new Map();
let storeDownloadList = [];
let storeDownloading = false;
let desktopState = null;
let tagTheme = null;
let coverTheme = null;
let draggedFamily = null;
let usageHistory = [];
const systemDarkQuery = matchMedia('(prefers-color-scheme: dark)');
// Match the splash to the last saved mode before the desktop bridge replies.
function setColorMode(mode) {
  const dark = mode === 'dark' || (mode === 'system' && systemDarkQuery.matches);
  const root = document.documentElement;
  const theme = dark ? 'dark' : 'light';
  if (root.dataset.theme !== theme) {
    // Apply the entire palette in one paint, without interpolating from light controls.
    root.classList.add('switching-theme');
    root.dataset.theme = theme;
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('switching-theme')));
  }
  return dark;
}
// Before the first settings sync, keep an uncached launch dark even on a light desktop.
const launchMode = localStorage.getItem('theme-mode');
setColorMode(launchMode || 'dark');

const BG_PRESETS = {
  default: { light: ['#e1e5fd', '#f4f6fc'], dark: ['#111626', '#1a2036'] },
  mint: { light: ['#d8f3ec', '#eefaf7'], dark: ['#0e2120', '#162d2b'] },
  twilight: { light: ['#e7ddfb', '#f5f0ff'], dark: ['#1a142d', '#241c3c'] },
  midnight: { light: ['#d5e1f7', '#ebf0fb'], dark: ['#0b1222', '#131f3a'] },
  sunset: { light: ['#fde4dc', '#fff3ee'], dark: ['#27161a', '#341e24'] }
};
let trialState = { phase: 'idle', themeId: '', themeName: '', duration: 15, remaining: 0 };
let appRulesData = { enabled: false, restoreOnDesktop: true, rules: [] };
let appRulesStatus = { foreground: null, activeRuleId: null, activeRuleLabel: '' };
let mixRoleMap = {};
const mixPicks = new Map();
const MIX_ROLES = [
  { id: 'Arrow', label: '普通选择' }, { id: 'Help', label: '帮助选择' }, { id: 'AppStarting', label: '后台工作' },
  { id: 'Wait', label: '忙碌' }, { id: 'Crosshair', label: '精确选择' }, { id: 'IBeam', label: '文本选择' },
  { id: 'NWPen', label: '手写' }, { id: 'No', label: '不可用' }, { id: 'SizeNS', label: '垂直调整' },
  { id: 'SizeWE', label: '水平调整' }, { id: 'SizeNWSE', label: '左上／右下调整' }, { id: 'SizeNESW', label: '右上／左下调整' },
  { id: 'SizeAll', label: '移动' }, { id: 'UpArrow', label: '备用选择' }, { id: 'Hand', label: '链接选择' }
];

function send(command, options = {}) { bridge?.postMessage({ command, ...options }); }

function desktopSettings(state) {
  desktopState = state;
  const { settings, update } = state;
  byId('random-enabled').checked = settings.randomEnabled;
  const duration = byId('random-minutes');
  if (document.activeElement !== duration) duration.value = settings.randomMinutes;
  byId('launch-at-login').checked = settings.launchAtLogin;
  byId('launch-at-login').disabled = !state.canLogin;
  byId('auto-update').checked = settings.autoUpdate;
  byId('auto-update').disabled = !state.mode;
  byId('shortcuts-enabled').checked = settings.shortcutsEnabled;
  byId('shortcut-status').classList.toggle('preference-error', !!state.shortcutError);
  byId('shortcut-status').textContent = state.shortcutError || (settings.shortcutsEnabled ?
    '已启用，按收藏优先的全库顺序切换。最小化到托盘后仍可用。' : '未启用，开启后会注册这三组快捷键。');
  applyAppearance(settings);
  renderPool();
  const name = state.mode === 'portable' ? '便携版' : '安装版';
  const descriptions = {
    idle: `${name} v${update.version}`,
    checking: '正在检查 GitHub 更新…',
    current: `${name} v${update.version} 已是最新版本。`,
    'no-release': `当前 v${update.version}。GitHub 尚未发布更新包。`,
    downloading: `正在下载 v${update.available}… ${update.progress}%`,
    ready: `v${update.available} 已下载并校验，可重启更新。`,
    error: update.message,
    unsupported: `当前 v${update.version}。自动更新可在打包版中使用。`
  };
  byId('update-status').textContent = descriptions[update.phase];
  byId('check-updates').disabled = !state.mode || ['checking', 'downloading', 'ready'].includes(update.phase);
  byId('restart-update').hidden = update.phase !== 'ready';
  const progress = byId('update-download-progress');
  progress.hidden = update.phase !== 'downloading';
  if (!progress.hidden) progress.value = update.progress;
}
function renderPool() {
  if (!desktopState) return;
  const { settings, nextRotation, rotationFeedback } = desktopState;
  const custom = settings.selectedPool;
  byId('pool-mode').value = custom ? 'selected' : 'all';
  const list = byId('pool-list');
  list.hidden = !custom || !model.themes.length;
  if (!list.hidden && byId('settings-dialog').open) {
    const rows = new Map(Array.from(list.children, row => [row.dataset.id, row]));
    model.themes.forEach((theme, index) => {
      let row = rows.get(theme.id);
      if (!row) {
        row = element('label');
        row.dataset.id = theme.id;
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.addEventListener('change', () => {
          byId('pool-error').textContent = '';
          send('skinPreference', { theme: theme.id, field: 'pool', value: checkbox.checked });
        });
        row.append(checkbox, element('span'));
      }
      rows.delete(theme.id);
      row.firstChild.checked = theme.preferences.InPool;
      row.firstChild.disabled = model.busy;
      row.lastChild.textContent = theme.name + (theme.eligible ? '' : ' · 暂不可用');
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
    });
    for (const row of rows.values()) row.remove();
  }
  const pool = model.themes.filter(theme => !custom || theme.preferences.InPool);
  const valid = pool.filter(theme => theme.eligible).length;
  byId('pool-summary').textContent = `${custom ? '已选' : '共'} ${pool.length} 套 · ${valid} 套可用`;
  byId('random-now').disabled = model.busy || valid < 2;
  const next = nextRotation && new Date(nextRotation).toLocaleTimeString('zh-Hans', { hour: '2-digit', minute: '2-digit' });
  byId('rotation-status').textContent = valid < 2 ? '暂停随机换肤，至少需要两套可用皮肤。' :
    rotationFeedback || (next ? `预计 ${next} 切换。导入或编辑时会延后。` : '随机切换会避开当前皮肤。');
}

function dpiScale() { return Math.max(75, Math.min(400, Math.round(devicePixelRatio * 100))); }
function previewPixels(cover = false, peek = false) {
  const size = peek ? (peekCount === 1 ? 160 : 80) : cover ? 124 : Math.max(48 * (1 + 0.12 * (draftSize() - 1)), 32 + (draftSize() - 1) * 16);
  return Math.max(16, Math.min(256, Math.ceil(size * dpiScale() / 1600) * 16));
}
function previewDraft(theme, role, cover, peek) {
  return !cover && !peek && mappingDraft?.theme === theme && mappingDraft.changes.some(item => item.id === role)
    ? mappingDraft.version : undefined;
}

function previewKey(theme, role, animate, cover = false, peek = false) {
  const version = previewDraft(theme, role, cover, peek);
  return `${theme}${version ? '/' + version : ''}:${role}:${animate}:${dpiScale()}:${previewPixels(cover, peek)}`;
}

function listenForPreview(theme, role, animate, cover = false, peek = false, editor = null) {
  const pixels = editor ? Math.min(256, Math.round(160 * dpiScale() / 100)) : previewPixels(cover, peek);
  const cacheKey = editor ? `edit:${editor.key}:${editor.asset}:${animate}:${pixels}` : previewKey(theme, role, animate, cover, peek);
  if (rasterCache.has(cacheKey)) return Promise.resolve(rasterCache.get(cacheKey));
  if (inFlight.has(cacheKey)) return inFlight.get(cacheKey);
  const id = ++requestId;
  const promise = new Promise(resolve => {
    const timeout = setTimeout(() => { pending.delete(id); inFlight.delete(cacheKey); resolve(null); }, 8000);
    pending.set(id, result => {
      clearTimeout(timeout);
      inFlight.delete(cacheKey);
      if (result) {
        const bytes = [...result.frames, ...(result.invert || [])].reduce((total, frame) => total + (frame?.length || 0) * 2, 0);
        if (!rasterCache.has(cacheKey) && bytes < 23 * 1024 * 1024) {
          result.cacheBytes = bytes;
          cachedBytes += bytes;
          rasterCache.set(cacheKey, result);
          while (rasterCache.size > 180 || cachedBytes > 23 * 1024 * 1024) {
            const oldest = rasterCache.keys().next().value;
            cachedBytes -= rasterCache.get(oldest).cacheBytes;
            rasterCache.delete(oldest);
          }
        }
      }
      resolve(result);
    });
    send('preview', { id, theme, role, animate, cover, peek, dpi: dpiScale(), pixels,
      draft: previewDraft(theme, role, cover, peek), edit: editor?.key, asset: editor?.asset });
  });
  inFlight.set(cacheKey, promise);
  return promise;
}

function clearPeek() {
  clearTimeout(peekStartTimer);
  clearTimeout(peekCloseTimer);
  if (!currentPeek) return;
  for (const item of currentPeek.cells) clearTimeout(item.timer);
  currentPeek.anchor.querySelector('.theme-button')?.removeAttribute('aria-describedby');
  currentPeek = null;
  byId('skin-peek').hidden = true;
}

function schedulePeekClose() {
  clearTimeout(peekStartTimer);
  clearTimeout(peekCloseTimer);
  peekCloseTimer = setTimeout(clearPeek, 220);
}

function schedulePeek(theme, anchor) {
  clearTimeout(peekStartTimer);
  clearTimeout(peekCloseTimer);
  if (currentPeek?.theme.id === theme.id) return;
  peekStartTimer = setTimeout(() => openPeek(theme, anchor), 90);
}

function positionPeek() {
  if (!currentPeek) return;
  const { anchor } = currentPeek;
  const card = anchor.getBoundingClientRect();
  const viewWidth = document.documentElement.clientWidth, viewHeight = document.documentElement.clientHeight;
  if (!anchor.isConnected || card.width === 0 || card.bottom <= 0 || card.top >= viewHeight) { clearPeek(); return; }
  const popup = byId('skin-peek');
  const width = popup.offsetWidth, height = popup.offsetHeight;
  const gap = 12, margin = 10;
  const clamp = (value, lower, upper) => Math.max(lower, Math.min(value, upper));
  const midX = (card.left + card.right) / 2, midY = (card.top + card.bottom) / 2;
  let side, left, top, arrow;
  if (card.right + gap + width <= viewWidth - margin || card.left - gap - width >= margin) {
    side = card.right + gap + width <= viewWidth - margin ? 'right' : 'left';
    left = side === 'right' ? card.right + gap : card.left - gap - width;
    top = clamp(midY - height / 2, margin, viewHeight - height - margin);
    arrow = clamp(midY - top - 5, 14, height - 25);
  } else {
    side = card.bottom + gap + height <= viewHeight - margin ? 'bottom' : 'top';
    left = clamp(midX - width / 2, margin, viewWidth - width - margin);
    top = clamp(side === 'bottom' ? card.bottom + gap : card.top - gap - height, margin, viewHeight - height - margin);
    arrow = clamp(midX - left - 5, 14, width - 25);
  }
  popup.dataset.side = side;
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
  popup.style.setProperty('--peek-arrow', `${arrow}px`);
}

function openPeek(theme, anchor) {
  clearPeek();
  if (model.view !== 'home' || !anchor.isConnected || !theme.peek?.length || anchor.querySelector('details[open]')) return;
  const popup = byId('skin-peek');
  const list = byId('peek-grid');
  const roles = theme.peek.slice(0, peekCount);
  const state = { theme, anchor, cells: [] };
  currentPeek = state;
  popup.dataset.count = String(peekCount);
  byId('peek-title').textContent = theme.name;
  byId('peek-description').textContent = peekCount === 1 ? roles[0].title : `${peekCount} 个角色`;
  list.replaceChildren();
  for (const role of roles) {
    const cell = element('div', 'peek-cell');
    const canvas = element('div', 'peek-canvas');
    const placeholder = element('span', 'glyph-placeholder', role.preview ? '·' : '—');
    const glyph = element('img', 'glyph'), mask = element('img', 'glyph invert');
    glyph.alt = mask.alt = '';
    glyph.hidden = mask.hidden = true;
    if (!state.cells.length) glyph.id = 'peek-image';
    canvas.append(placeholder, glyph, mask);
    cell.append(canvas, element('span', 'peek-label', role.title)); list.append(cell);
    state.cells.push({ role, glyph, mask, placeholder, timer: 0 });
  }
  popup.hidden = false;
  anchor.querySelector('.theme-button')?.setAttribute('aria-describedby', 'skin-peek');
  positionPeek();
  let next = 0;
  async function fill() {
    while (currentPeek === state && next < state.cells.length) {
      const item = state.cells[next++];
      const { role, glyph, mask, placeholder } = item;
      if (!role.preview) continue;
      const animate = role.animated && !reducedMotion.matches;
      const asset = await listenForPreview(theme.id, role.id, animate, false, true);
      if (currentPeek !== state) return;
      if (!asset) { placeholder.textContent = '—'; continue; }
      placeholder.hidden = true;
      let step = 0;
      function tick() {
        if (currentPeek !== state || document.hidden) return;
        paint(asset, step, glyph, mask);
        if (!animate || reducedMotion.matches || asset.steps.length <= 1) return;
        item.timer = setTimeout(() => { step = (step + 1) % asset.steps.length; tick(); }, asset.delays[step]);
      }
      tick();
    }
  }
  fill(); fill();
}

function createThemeMenu(theme) {
  const menu = element('details', 'system-menu card-settings');
  const summary = element('summary', '', '⋯');
  summary.setAttribute('aria-label', `管理皮肤 ${theme.name}`);
  summary.addEventListener('click', clearPeek);
  const commands = element('div', 'menu-items');
  const actions = [
    ['试用 15 秒', () => startTrial(theme)],
    ['编辑角色映射', () => {
      openDetail(theme);
      send('editMap', { theme: theme.id });
    }],
    ['编辑标签', () => {
      tagTheme = theme.id;
      byId('tags-theme').textContent = theme.name;
      byId('tag-input').value = theme.preferences.Tags.join('、');
      refreshTagPresets();
      byId('tags-dialog').showModal();
      byId('tag-input').focus();
    }],
    ['更换封面角色', () => {
      coverTheme = theme;
      byId('cover-theme-name').textContent = theme.name;
      const select = byId('cover-role-select');
      const currentCover = desktopState?.settings?.customCovers?.[theme.family] || '';
      select.replaceChildren(
        new Option('自动选择（默认）', ''),
        ...MIX_ROLES.map(role => new Option(role.label, role.id))
      );
      select.value = currentCover;
      byId('cover-dialog').showModal();
      select.focus();
    }],
    ['重命名', () => {
      managedTheme = theme.id;
      const dialog = byId('rename-dialog'); dialog.returnValue = '';
      byId('rename-name').value = theme.name;
      dialog.showModal(); byId('rename-name').select();
    }],
    ['移到回收站', () => {
      managedTheme = theme.id;
      const dialog = byId('delete-dialog'); dialog.returnValue = ''; dialog.showModal();
    }]
  ];
  for (const [label, action] of actions) {
    const button = element('button', '', label);
    button.type = 'button';
    button.dataset.themeAction = '';
    button.disabled = model.busy;
    button.addEventListener('click', () => { menu.open = false; clearPeek(); action(); });
    commands.append(button);
  }
  menu.append(summary, commands);
  return menu;
}

function element(tag, css, content) {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (content != null) node.textContent = content;
  return node;
}

function tagValues() {
  return byId('tag-input').value.split(/[,，、]/).map(value => value.trim()).filter(Boolean);
}

function refreshTagPresets() {
  const values = tagValues();
  byId('tag-error').textContent = '';
  for (const button of byId('tag-presets').children) button.setAttribute('aria-pressed', values.includes(button.textContent));
}

function refreshCategories() {
  const select = byId('category-filter');
  const value = select.value;
  const tags = new Map();
  for (const theme of model.themes) {
    for (const tag of theme.preferences.Tags) {
      const key = tag.toLowerCase();
      if (!tags.has(key)) tags.set(key, tag);
    }
  }
  select.replaceChildren(new Option('全部分类', ''), new Option('动态指针', 'animated'), new Option('未分类', 'untagged'));
  for (const [key, label] of [...tags].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans')))
    select.add(new Option('标签 · ' + label, 'tag:' + key));
  select.value = value;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

function themeCoverRole(theme) {
  return desktopState?.settings?.customCovers?.[theme.family] || theme.cover;
}

function applyAppearance(settings) {
  if (!settings) return;
  const mode = settings.themeMode || 'system';
  const dark = setColorMode(mode);
  if (localStorage.getItem('theme-mode') !== mode) localStorage.setItem('theme-mode', mode);

  const preset = settings.bgPreset || 'default';
  const [start, end] = preset === 'custom'
    ? [settings.bgStart || '#e1e5fd', settings.bgEnd || '#f4f6fc']
    : (BG_PRESETS[preset] || BG_PRESETS.default)[dark ? 'dark' : 'light'];
  // Keep custom swatches intact while maintaining contrast behind the library.
  const background = color => dark && preset === 'custom'
    ? 'color-mix(in srgb, ' + color + ' 18%, #111626)'
    : color;
  document.documentElement.style.setProperty('--bg-start', background(start));
  document.documentElement.style.setProperty('--bg-end', background(end));

  if (byId('theme-mode')) byId('theme-mode').value = mode;
  if (byId('ui-language')) byId('ui-language').value = settings.language || 'zh-CN';
  if (byId('bg-preset')) byId('bg-preset').value = preset;
  if (byId('bg-custom-row')) byId('bg-custom-row').hidden = preset !== 'custom';
  if (byId('bg-start') && settings.bgStart) byId('bg-start').value = settings.bgStart;
  if (byId('bg-end') && settings.bgEnd) byId('bg-end').value = settings.bgEnd;

  const cardSize = settings.cardSize || 'medium';
  byId('themes').dataset.cardSize = cardSize;
  for (const btn of document.querySelectorAll('.card-size-control button[data-card-size]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.cardSize === cardSize));
  }
  window.cursorI18n?.applyI18n(settings.language || 'zh-CN');
}

function renderUsageHistory() {
  const strip = byId('history-strip');
  const itemsEl = byId('history-items');
  if (!usageHistory.length) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  itemsEl.replaceChildren(...usageHistory.slice(0, 6).map(item => {
    const btn = element('button', 'history-pill', item.name);
    btn.type = 'button';
    btn.title = item.name;
    btn.disabled = model.busy;
    btn.addEventListener('click', () => {
      if (!model.busy) send('system', { action: 'Apply', theme: item.id, size: 0 });
    });
    return btn;
  }));
}

function openChangelog() {
  const list = byId('changelog-list');
  const entries = window.cursorI18n?.changelog || [];
  list.replaceChildren(...entries.map(entry => {
    const card = element('article', 'changelog-entry');
    const head = element('header');
    head.append(element('h3', '', `${entry.version} · ${entry.title}`), element('small', '', entry.date));
    const ul = element('ul');
    for (const item of entry.items || []) ul.append(element('li', '', item));
    card.append(head, ul);
    return card;
  }));
  byId('changelog-dialog').showModal();
}

function updateLibrary() {
  const query = byId('search').value.trim().toLowerCase();
  const favorites = byId('favorite-filter').getAttribute('aria-pressed') === 'true';
  const category = byId('category-filter').value;
  const orderList = desktopState?.settings?.cardOrder || [];
  const orderIndex = new Map(orderList.map((fam, idx) => [fam, idx]));
  const shown = model.themes.filter(theme => {
    if (favorites && !theme.preferences.Favorite) return false;
    const tags = theme.preferences.Tags.map(tag => tag.toLowerCase());
    if (category === 'animated' && !theme.animated || category === 'untagged' && tags.length) return false;
    if (category.startsWith('tag:') && !tags.includes(category.slice(4))) return false;
    return theme.name.toLowerCase().includes(query) || tags.some(tag => tag.includes(query));
  }).sort((a, b) => {
    const favDiff = Number(b.preferences.Favorite) - Number(a.preferences.Favorite);
    if (favDiff !== 0) return favDiff;
    const idxA = orderIndex.has(a.family) ? orderIndex.get(a.family) : Number.MAX_SAFE_INTEGER;
    const idxB = orderIndex.has(b.family) ? orderIndex.get(b.family) : Number.MAX_SAFE_INTEGER;
    if (idxA !== idxB) return idxA - idxB;
    return 0;
  });
  byId('library-filters').hidden = !model.themes.length && !query && !favorites && !category;
  byId('clear-library-filter').hidden = !query && !favorites && !category;
  byId('library-count').textContent = `显示 ${shown.length} / ${model.themes.length} 套`;
  const container = byId('themes');
  const focused = document.activeElement;
  const focusedId = focused?.dataset.theme;
  coverObserver?.disconnect();
  coverObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      coverObserver.unobserve(entry.target);
      const node = entry.target;
      const item = model.themes.find(theme => theme.id === node.dataset.theme);
      const coverRole = item && themeCoverRole(item);
      if (!coverRole) continue;
      listenForPreview(item.id, coverRole, false, true).then(asset => {
        if (!node.isConnected || !asset) return;
        const cover = node.querySelector('.theme-icon');
        const glyph = element('img', 'glyph'), invert = element('img', 'glyph invert');
        cover.replaceChildren(glyph, invert);
        paint(asset, 0, glyph, invert);
      });
    }
  }, { root: byId('workspace'), rootMargin: '180px' });
  container.replaceChildren();
  byId('home-empty').hidden = !!model.themes.length;
  if (!shown.length && model.themes.length) container.append(element('p', 'theme-none', '没有匹配的皮肤'));
  for (const theme of shown) {
    const { Favorite, Size, Tags } = theme.preferences;
    const active = theme.id === model.active && (!Size || Size === model.size);
    const wrap = element('article', 'theme-card-wrap' + (active ? ' is-active' : ''));
    wrap.dataset.theme = theme.id;
    wrap.dataset.family = theme.family;
    wrap.dataset.animated = String(!!theme.peek?.[0]?.animated);
    wrap.draggable = true;
    wrap.addEventListener('dragstart', event => {
      draggedFamily = theme.family;
      wrap.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', theme.family);
      clearPeek();
    });
    wrap.addEventListener('dragend', () => {
      draggedFamily = null;
      wrap.classList.remove('dragging');
      for (const el of container.children) el.classList.remove('drag-over');
    });
    wrap.addEventListener('dragover', event => {
      if (!draggedFamily || draggedFamily === theme.family) return;
      event.preventDefault();
      wrap.classList.add('drag-over');
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('drag-over'));
    wrap.addEventListener('drop', event => {
      if (!draggedFamily || draggedFamily === theme.family) return;
      event.preventDefault();
      wrap.classList.remove('drag-over');
      const currentOrder = shown.map(item => item.family);
      const from = currentOrder.indexOf(draggedFamily);
      const to = currentOrder.indexOf(theme.family);
      if (from < 0 || to < 0) return;
      currentOrder.splice(from, 1);
      currentOrder.splice(to, 0, draggedFamily);
      send('saveDesktopSettings', { settings: { cardOrder: currentOrder } });
    });
    const button = element('button', 'theme-button' + (theme.id === model.selected ? ' selected' : ''));
    button.type = 'button';
    button.dataset.theme = theme.id;
    button.setAttribute('aria-pressed', theme.id === model.selected);
    button.title = theme.name;
    const icon = element('span', 'theme-icon', '↖');
    icon.setAttribute('aria-hidden', 'true');
    const text = element('span');
    const effective = !active && theme.family === model.family ? ' · 有待应用的更新' : '';
    text.append(element('span', 'theme-name', theme.name), element('span', 'theme-meta', `${theme.count}/15 自定义${theme.animated ? ` · ${theme.animated} 动画` : ''}${effective}`));
    if (Size) text.lastChild.textContent += ` · ${Size} 档`;
    if (Tags.length) {
      const labels = element('span', 'theme-tags');
      labels.title = Tags.join('、');
      for (const tag of Tags) labels.append(element('span', 'theme-tag', tag));
      text.append(labels);
    }
    button.append(icon, text);
    button.addEventListener('click', () => openDetail(theme));
    button.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') schedulePeek(theme, wrap); });
    button.addEventListener('pointerleave', schedulePeekClose);
    button.addEventListener('focus', () => schedulePeek(theme, wrap));
    button.addEventListener('blur', schedulePeekClose);
    const apply = element('button', 'button theme-apply', active ? '正在使用' : '应用到 Windows');
    apply.type = 'button';
    apply.dataset.theme = theme.id;
    apply.disabled = model.busy || active;
    apply.setAttribute('aria-label', active ? theme.name + ' 正在使用' : '应用「' + theme.name + '」到 Windows');
    apply.addEventListener('pointerenter', clearPeek);
    apply.addEventListener('focus', clearPeek);
    apply.addEventListener('click', () => {
      if (model.busy) return;
      clearPeek();
      send('system', { action: 'Apply', theme: theme.id, size: 0 });
    });
    const star = element('button', 'favorite-button', Favorite ? '★' : '☆');
    star.type = 'button';
    star.title = Favorite ? '取消收藏' : '收藏';
    star.setAttribute('aria-label', star.title + '「' + theme.name + '」');
    star.setAttribute('aria-pressed', Favorite);
    star.dataset.theme = theme.id;
    star.dataset.themeAction = '';
    star.disabled = model.busy;
    star.addEventListener('pointerenter', clearPeek);
    star.addEventListener('focus', clearPeek);
    star.addEventListener('click', () => {
      if (star.dataset.pending) return;
      star.dataset.pending = 'true';
      send('skinPreference', { theme: theme.id, field: 'favorite', value: !Favorite });
    });
    wrap.append(button, apply, star, createThemeMenu(theme));
    container.append(wrap);
    const cached = rasterCache.get(previewKey(theme.id, themeCoverRole(theme), false, true));
    if (cached) {
      const glyph = element('img', 'glyph'), invert = element('img', 'glyph invert');
      icon.replaceChildren(glyph, invert);
      paint(cached, 0, glyph, invert);
    } else coverObserver.observe(button);
    if (theme.id === focusedId) {
      const nextFocus = focused.classList.contains('favorite-button') ? star :
        focused.classList.contains('theme-apply') && !apply.disabled ? apply : button;
      nextFocus.focus({ preventScroll: true });
    }
  }
  if (currentPeek) {
    const replacement = [...container.children].find(card => card.dataset.theme === currentPeek.theme.id);
    if (!replacement) clearPeek();
    else {
      currentPeek.anchor = replacement;
      replacement.querySelector('.theme-button').setAttribute('aria-describedby', 'skin-peek');
      positionPeek();
    }
  }
}

function updateHeader() {
  const selected = model.themes.find(theme => theme.id === model.selected);
  const badge = byId('theme-state');
  byId('theme-name').textContent = selected ? selected.name : '皮肤预览';
  byId('coverage').textContent = selected ? `${selected.count} 个自定义指针 · ${15 - selected.count} 个 Windows 默认` : '导入光标皮肤，或添加一套示例。';
  badge.hidden = !selected;
  const current = selected && selected.id === model.active;
  const sizeChanged = current && savedSize() && savedSize() !== model.size;
  badge.textContent = hasDraft() ? '有未应用的修改' : sizeChanged ? '系统大小已改变' : current ? '正在使用' :
    selected?.family === model.family ? '已保存，尚未应用' : '正在预览';
  badge.classList.toggle('applied', !!current && !sizeChanged && !hasDraft());
  byId('toolbar').hidden = !selected;
  byId('home-page').hidden = model.view !== 'home';
  byId('detail-page').hidden = model.view !== 'detail' || !selected;
  byId('store-page').hidden = model.view !== 'store';
  byId('store-detail-page').hidden = model.view !== 'store-detail' || !selectedStoreEntry();
  byId('mix-page').hidden = model.view !== 'mix';
  const navActive = model.view === 'store' || model.view === 'store-detail' ? 'store' : model.view === 'mix' ? 'mix' : 'home';
  for (const link of document.querySelectorAll('.top-nav-link[data-nav]')) {
    if (link.dataset.nav === navActive) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  byId('apply').disabled = !selected || !model.roles.length || model.busy;
  byId('trial-apply').disabled = !selected || !model.roles.length || model.busy || trialState.phase !== 'idle';
  byId('edit-mapping').disabled = !selected || model.busy;
  byId('open-mix').disabled = model.busy || !model.themes.length;
  byId('nav-mix').disabled = model.busy;
  byId('nav-apps').classList.toggle('is-enabled', appRulesData.enabled);
  byId('apply').firstChild.textContent = model.action === 'Apply' ? '正在应用… ' : '应用到 Windows ';
  byId('global-state').textContent = model.system || '正在读取 Windows 方案';
  const windowsButton = byId('windows-scheme');
  windowsButton.disabled = !currentWindows;
  windowsButton.title = currentWindows ? `预览 Windows 当前方案「${currentWindows.name}」` : '';
  for (const id of ['import', 'store-import', 'example', 'empty-example', 'trash']) byId(id).disabled = model.busy;
  for (const button of document.querySelectorAll('[data-theme-action]')) button.disabled = model.busy;
  for (const button of document.querySelectorAll('.theme-apply')) button.disabled = model.busy || button.parentElement.classList.contains('is-active');
  for (const item of document.querySelectorAll('[data-system]')) item.disabled = model.busy;
  updateSize();
}

function savedSize() { return model.themes.find(theme => theme.id === model.selected)?.preferences.Size ?? 0; }
function requestedPointerSize() { return sizeDrafts.get(model.selected) ?? savedSize(); }
function draftSize() { return requestedPointerSize() || model.size; }
function updateSize() {
  const size = draftSize();
  byId('follow-size').checked = requestedPointerSize() === 0;
  byId('follow-size').disabled = model.busy || !model.sizeKnown;
  byId('size').disabled = model.busy;
  byId('size').value = size;
  byId('size-value').textContent = size;
  byId('window-size').textContent = model.sizeKnown ? `Windows 当前 ${model.size} 档` +
    (sizeDrafts.has(model.selected) ? ' · 应用后记住' : '') : '正在读取 Windows 大小';
  grid.style.setProperty('--pointer-scale', 1 + 0.12 * (size - 1));
  if (hover?.event) movePointer(hover.event, hover);
  clearTimeout(previewSizeTimer);
  if (model.view === 'detail' && model.selected && detailPixels !== previewPixels()) {
    previewSizeTimer = setTimeout(updateRoles, 160);
  }
}

function paint(asset, step, glyph, inversion) {
  const at = asset.steps[step];
  glyph.alt = '';
  glyph.hidden = false;
  glyph.src = asset.frames[at];
  glyph.classList.toggle('pixelated', !!asset.pixelated);
  if (!inversion) return;
  inversion.alt = '';
  const mask = asset.invert?.[at];
  inversion.hidden = !mask;
  inversion.classList.toggle('pixelated', !!asset.pixelated);
  if (mask) inversion.src = mask;
}

function stopWindowsPreview() {
  for (const card of windowsCards) {
    clearTimeout(card.timer);
    card.play = null;
  }
  windowsCards = [];
}

function renderWindowsPreview() {
  stopWindowsPreview();
  const dialog = byId('windows-scheme-dialog');
  if (!currentWindows || !dialog.open) return;
  const scheme = currentWindows;
  const container = byId('windows-scheme-grid');
  byId('windows-scheme-title').textContent = scheme.name;
  byId('windows-scheme-caption').textContent = `Windows 当前指针 · 大小 ${model.size} 档`;
  container.replaceChildren();
  const cards = scheme.roles.map(role => {
    const tile = element('article', 'role-card');
    tile.dataset.role = role.id;
    const canvas = element('div', 'card-canvas');
    const glyph = element('img', 'glyph'), mask = element('img', 'glyph invert');
    glyph.alt = mask.alt = '';
    glyph.hidden = mask.hidden = true;
    const placeholder = element('span', 'glyph-placeholder', ({ IBeam: 'Ⅰ', Crosshair: '+' })[role.id] || '—');
    placeholder.setAttribute('aria-hidden', 'true');
    canvas.append(placeholder, glyph, mask);
    if (role.animated) canvas.append(element('span', 'ani-tag', 'ANI'));
    tile.append(canvas, element('span', 'role-name', role.title), element('span', 'role-source', role.source));
    container.append(tile);
    const card = { role, tile, glyph, mask, placeholder, timer: 0, play: null, still: null };
    if (role.animated) {
      tile.tabIndex = 0;
      const stop = () => {
        clearTimeout(card.timer);
        card.play = null;
        if (card.still) paint(card.still, 0, glyph, mask);
      };
      const start = async () => {
        if (reducedMotion.matches || card.play) return;
        const play = {};
        card.play = play;
        const asset = await listenForPreview(scheme.id, role.id, true);
        if (card.play !== play || !dialog.open || !tile.isConnected) return;
        if (!asset) { stop(); return; }
        let step = 0;
        const draw = () => {
          if (card.play !== play || !dialog.open || !tile.isConnected) return;
          placeholder.hidden = true;
          paint(asset, step, glyph, mask);
          if (asset.steps.length > 1 && !reducedMotion.matches) {
            card.timer = setTimeout(() => { step = (step + 1) % asset.steps.length; draw(); }, asset.delays[step]);
          }
        };
        draw();
      };
      tile.addEventListener('pointerenter', start);
      tile.addEventListener('pointerleave', stop);
      tile.addEventListener('focus', start);
      tile.addEventListener('blur', stop);
    }
    return card;
  });
  windowsCards = cards;
  let index = 0;
  async function load() {
    while (dialog.open && windowsCards === cards && index < cards.length) {
      const card = cards[index++];
      if (!card.role.preview) continue;
      card.still = await listenForPreview(scheme.id, card.role.id, false);
      if (dialog.open && windowsCards === cards && card.still) {
        card.placeholder.hidden = true;
        if (!card.play) paint(card.still, 0, card.glyph, card.mask);
      }
    }
  }
  load(); load();
}

function openWindowsPreview() {
  if (!currentWindows || byId('windows-scheme-dialog').open) return;
  clearPeek();
  byId('windows-scheme-dialog').showModal();
  renderWindowsPreview();
}

function updateWindowsScanButton() {
  byId('scan-windows-schemes').disabled = scanInSettings || model.busy;
}

function receiveWindowsScan(result) {
  scanInSettings = false;
  updateWindowsScanButton();
  if (result.error) {
    if (!result.initial) byId('windows-scan-status').textContent = result.error;
    return;
  }
  if (!result.schemes.length) {
    if (!result.initial) byId('windows-scan-status').textContent = '未发现可导入的自定义指针方案。';
    return;
  }
  pendingWindowsImport = result;
  if (!result.initial) {
    byId('windows-scan-status').textContent = '';
    if (byId('settings-dialog').open) byId('settings-dialog').close();
  }
  showWindowsImport();
}

function showWindowsImport() {
  if (!pendingWindowsImport || model.busy || byId('workspace').inert || document.querySelector('dialog:modal')) return;
  clearPeek();
  shownWindowsImport = pendingWindowsImport;
  pendingWindowsImport = null;
  byId('windows-import-description').textContent =
    `检测到 ${shownWindowsImport.schemes.length} 套自定义指针方案。要导入所选方案到皮肤库吗？`;
  const list = byId('windows-import-list');
  list.replaceChildren();
  for (const scheme of shownWindowsImport.schemes) {
    const row = element('label', 'windows-import-option');
    const checkbox = element('input');
    checkbox.type = 'checkbox'; checkbox.checked = true; checkbox.value = String(scheme.id);
    const description = element('span', '', scheme.name);
    description.append(element('small', '', `${scheme.current ? '当前使用 · ' : ''}${scheme.count} 个指针`));
    row.append(checkbox, description);
    list.append(row);
  }
  byId('windows-import-submit').disabled = false;
  const dialog = byId('windows-import-dialog');
  dialog.returnValue = '';
  dialog.showModal();
}

function showNotice(message = '', level = '', undo = false, cancel = false) {
  byId('notice').hidden = !message;
  byId('notice').classList.toggle('error', level === 'error');
  byId('notice-message').textContent = message;
  byId('result-undo').hidden = !undo;
  byId('cancel').hidden = !cancel;
  toastDuration = !message || cancel ? 0 : level === 'error' ? 9500 : undo ? 8000 : 4200;
  armToast();
}

function armToast() {
  clearTimeout(toastTimer);
  const notice = byId('notice');
  if (toastDuration && !notice.matches(':hover, :focus-within')) toastTimer = setTimeout(() => { notice.hidden = true; }, toastDuration);
}

function stopHover() {
  if (!hover) return;
  const last = hover;
  hover = null;
  clearTimeout(last.timer);
  last.node.classList.remove('previewing', 'live');
  last.flight.remove(); last.flightMask.remove(); last.hotspot.remove();
  const automatic = last.node.autoPreview;
  if (!automatic && last.asset) paint(last.asset, 0, last.glyph, last.mask);
  delete last.node.dataset.playing;
}

function movePointer(event, state) {
  if (hover !== state || !state.asset || state.keyboard) return;
  const box = state.node.getBoundingClientRect();
  const scale = Math.min(Math.min(box.width * 0.88, box.height * 0.88), 32 + (draftSize() - 1) * 16) / Math.max(state.asset.w, state.asset.h);
  const x = event.clientX - box.left - state.node.clientLeft, y = event.clientY - box.top - state.node.clientTop;
  for (const layer of [state.flight, state.flightMask]) {
    layer.style.width = `${state.asset.w * scale}px`;
    layer.style.height = `${state.asset.h * scale}px`;
    layer.style.transform = `translate(${x - state.asset.x * scale}px, ${y - state.asset.y * scale}px)`;
  }
  state.hotspot.style.left = `${x}px`;
  state.hotspot.style.top = `${y}px`;
  state.node.classList.add('live');
}

function nextFrame(state) {
  if (hover !== state || !state.asset || !state.node.isConnected) return;
  const asset = state.asset;
  if (!asset.frames[asset.steps[state.step]]) return;
  paint(asset, state.step, state.glyph, state.mask);
  if (!state.keyboard) paint(asset, state.step, state.flight, state.flightMask);
  if (asset.steps.length <= 1 || reducedMotion.matches && !state.keyboard) return;
  const delay = asset.delays[state.step];
  state.node.dataset.playing = 'true';
  state.timer = setTimeout(() => {
    state.step = (state.step + 1) % asset.steps.length;
    nextFrame(state);
  }, delay);
}

async function enterCard(event, node, role, glyph, mask, keyboard = false) {
  if (!role.preview || node.querySelector('.role-actions[open]') || (!keyboard && event.pointerType === 'touch')) return;
  stopHover();
  const state = { node, glyph, mask, event, keyboard, flightMask: element('img', 'flight invert'),
    flight: element('img', 'flight'), hotspot: element('span', 'hotspot'), step: 0, timer: 0 };
  state.flight.alt = '';
  state.flight.setAttribute('aria-hidden', 'true');
  state.flight.hidden = keyboard;
  state.flightMask.hidden = true;
  state.hotspot.hidden = keyboard;
  hover = state;
  node.classList.add('previewing');
  node.append(state.flight, state.flightMask, state.hotspot);
  const still = rasterCache.get(previewKey(model.selected, role.id, false));
  if (still) {
    state.asset = still;
    nextFrame(state);
    movePointer(state.event, state);
  }
  const asset = await listenForPreview(model.selected, role.id, role.animated && (!reducedMotion.matches || keyboard));
  if (hover !== state || !node.isConnected) return;
  if (!asset) { if (!state.asset) stopHover(); return; }
  state.asset = asset;
  nextFrame(state);
  movePointer(state.event, state);
}

function roleControl(role) {
  let target;
  if (role.id === 'IBeam' || role.id === 'NWPen') {
    target = element('input', 'role-target target-text');
    target.type = 'text'; target.value = role.id === 'IBeam' ? '选取文字' : '试写文字';
    target.setAttribute('aria-label', role.title + '试用输入框');
    return target;
  }
  if (role.id === 'Hand') {
    target = element('a', 'role-target', '试点链接'); target.href = '#';
    target.addEventListener('click', event => { event.preventDefault(); target.textContent = '已点链接'; });
    return target;
  }
  const move = /^(Size|Move)/.test(role.id);
  const directions = { SizeNS: '上下拖', SizeWE: '左右拖', SizeNWSE: '斜向拖', SizeNESW: '斜向拖', SizeAll: '拖动' };
  const label = directions[role.id] || ({ Help: '看提示', Crosshair: '点目标', No: '不可用', Wait: '试用忙碌', AppStarting: '试用载入' })[role.id] || '试点';
  target = element('button', 'role-target' + (move ? ' target-grip' : ''), label); target.type = 'button';
  target.setAttribute('aria-label', role.title + '，' + label);
  if (role.id === 'No') target.setAttribute('aria-disabled', 'true');
  else if (move) {
    target.addEventListener('pointerdown', event => target.setPointerCapture(event.pointerId));
    target.addEventListener('pointermove', event => {
      if (!target.hasPointerCapture(event.pointerId)) return;
      const box = target.parentElement.getBoundingClientRect();
      const horizontal = role.id !== 'SizeNS', vertical = role.id !== 'SizeWE';
      if (horizontal) target.style.left = `${Math.max(25, Math.min(box.width - 25, event.clientX - box.left))}px`;
      if (vertical) target.style.bottom = `${Math.max(3, Math.min(box.height - 26, box.bottom - event.clientY - 8))}px`;
    });
  } else target.addEventListener('click', () => {
    target.textContent = role.id === 'Help' ? '这是帮助提示' : role.id === 'Wait' || role.id === 'AppStarting' ? '处理中…' : '已选中';
    setTimeout(() => { target.textContent = label; }, 1100);
  });
  return target;
}

function makeCard(role) {
  const node = element('article', 'role-card' + (role.kind === 'default' ? ' missing' : ''));
  node.tabIndex = 0;
  node.dataset.role = role.id;
  node.setAttribute('aria-label', `${role.title}，${role.source}${role.preview ? '，按空格试用' : ''}`);
  const canvas = element('span', 'card-canvas');
  const systemShape = !role.preview && (role.id === 'IBeam' || role.id === 'Crosshair');
  const placeholder = element('span', 'glyph-placeholder' + (systemShape ? ' system-shape' : ''),
    systemShape ? (role.id === 'IBeam' ? 'Ⅰ' : '+') : role.preview ? '·' : '—');
  if (systemShape) {
    node.classList.add(role.id === 'IBeam' ? 'system-text' : 'system-crosshair');
    node.setAttribute('aria-label', `${role.title}，Windows 默认，移入试用系统光标`);
    node.title = 'Windows 默认形状示意，移入试用系统光标';
  }
  placeholder.setAttribute('aria-hidden', 'true');
  const glyph = element('img', 'glyph');
  const mask = element('img', 'glyph invert');
  glyph.alt = '';
  glyph.hidden = true;
  mask.hidden = true;
  canvas.append(placeholder, glyph, mask, roleControl(role));
  if (role.animated) canvas.append(element('span', 'ani-tag', 'ANI'));
  const info = element('span', 'card-info');
  info.append(element('span', 'role-name', role.title), element('span', 'role-source', role.source));
  const actions = element('details', 'system-menu role-actions');
  const map = element('summary', 'role-map', '⋯');
  map.setAttribute('aria-label', `${role.title}的角色操作`);
  const commands = element('div', 'menu-items role-menu');
  const edit = element('button', '', '编辑');
  edit.type = 'button';
  edit.dataset.roleAction = 'edit';
  edit.addEventListener('click', () => {
    actions.open = false;
    send('editMap', { role: role.id });
  });
  const reset = element('button', '', '恢复原始映射');
  reset.type = 'button';
  reset.dataset.roleAction = 'reset';
  reset.disabled = !role.canRestore;
  reset.addEventListener('click', () => {
    actions.open = false;
    roleToReset = role.id;
    const dialog = byId('role-reset-dialog');
    dialog.returnValue = '';
    byId('role-reset-title').textContent = `恢复「${role.title}」的原始映射？`;
    dialog.showModal();
  });
  map.addEventListener('click', stopHover);
  commands.append(edit, reset);
  actions.append(map, commands);
  node.append(canvas, info, actions);
  node.addEventListener('pointerenter', event => enterCard(event, node, role, glyph, mask));
  node.addEventListener('pointermove', event => {
    if (hover?.node === node) { hover.event = event; movePointer(event, hover); }
  });
  node.addEventListener('pointerleave', () => { if (hover?.node === node && !hover.keyboard) stopHover(); });
  node.addEventListener('blur', () => { if (hover?.node === node && hover.keyboard) stopHover(); });
  node.addEventListener('keydown', event => {
    if (event.target !== node || ![' ', 'Enter'].includes(event.key) || !role.preview) return;
    event.preventDefault();
    if (hover?.node === node && hover.keyboard) stopHover();
    else enterCard(event, node, role, glyph, mask, true);
  });
  return { node, role, glyph, mask, placeholder };
}

function stopAutomatic() {
  autoObserver?.disconnect();
  for (const state of toAnimate) { clearTimeout(state.timer); delete state.node.autoPreview; }
  toAnimate.clear();
}

function configureAuto(cards, theme, token) {
  stopAutomatic();
  if (!byId('auto-animate').checked || model.view !== 'detail' || reducedMotion.matches) return;
  const map = new Map(cards.filter(card => card.role.animated).map(card => [card.node, card]));
  autoObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const card = map.get(entry.target);
      if (!card) continue;
      if (!entry.isIntersecting) {
        if (card.node.autoPreview) { clearTimeout(card.node.autoPreview.timer); toAnimate.delete(card.node.autoPreview); delete card.node.autoPreview; }
        continue;
      }
      if (card.node.autoPreview) continue;
      const state = { node: card.node, timer: 0, index: 0 };
      card.node.autoPreview = state;
      toAnimate.add(state);
      listenForPreview(theme, card.role.id, true).then(asset => {
        if (!asset || state.node.autoPreview !== state || token !== renderId) return;
        function tick() {
          if (state.node.autoPreview !== state || document.hidden) return;
          if (hover?.node !== state.node) paint(asset, state.index, card.glyph, card.mask);
          const delay = asset.delays[state.index];
          state.index = (state.index + 1) % asset.steps.length;
          if (asset.steps.length > 1) state.timer = setTimeout(tick, delay);
        }
        tick();
      });
    }
  }, { root: byId('workspace'), threshold: .15 });
  for (const node of map.keys()) autoObserver.observe(node);
}

function updateRoles() {
  clearTimeout(previewSizeTimer);
  detailPixels = previewPixels();
  stopHover();
  stopAutomatic();
  const token = ++renderId;
  const theme = model.selected;
  const effective = model.roles.map(role => {
    const change = mappingDraft?.theme === theme && mappingDraft.changes.find(item => item.id === role.id);
    return change ? { ...role, canRestore: change.canRestore, kind: change.file ? 'custom' : 'default', preview: change.preview, animated: change.animated,
      source: `待应用 · ${change.file || 'Windows 默认'}` } : role;
  });
  const roles = effective.filter(role => model.filter === 'all' || (model.filter === 'missing' ? role.kind === 'default' : role.animated));
  grid.replaceChildren();
  byId('empty').hidden = !theme || !!roles.length || !model.roles.length;
  byId('detail-loading').hidden = model.view !== 'detail' || !!model.roles.length;
  byId('all-count').textContent = effective.length;
  byId('missing-count').textContent = effective.filter(role => role.kind === 'default').length;
  byId('animated-count').textContent = effective.filter(role => role.animated).length;
  if (!theme || model.view !== 'detail') return;
  const cards = roles.map(makeCard);
  grid.append(...cards.map(card => card.node));
  configureAuto(cards, theme, token);
  for (const card of cards) {
    const version = previewDraft(theme, card.role.id, false, false);
    const prefix = `${theme}${version ? '/' + version : ''}:${card.role.id}:false:`;
    const exact = rasterCache.get(previewKey(theme, card.role.id, false));
    const cached = exact || [...rasterCache].reduce((best, [key, asset]) => key.startsWith(prefix) &&
      (!best || Math.max(asset.w, asset.h) > Math.max(best.w, best.h)) ? asset : best, null);
    if (cached) { card.placeholder.hidden = true; paint(cached, 0, card.glyph, card.mask); }
  }
  let next = 0;
  async function fill() {
    while (next < cards.length && token === renderId) {
      const { node, role, glyph, mask, placeholder } = cards[next++];
      if (!role.preview) continue;
      const asset = await listenForPreview(theme, role.id, false);
      if (token !== renderId || !node.isConnected) return;
      if (asset) {
        placeholder.hidden = true;
        if (hover?.node !== node && !node.autoPreview) paint(asset, 0, glyph, mask);
      } else placeholder.textContent = '—';
    }
  }
  requestAnimationFrame(() => { fill(); fill(); });
}

function openDetail(theme) {
  if (model.busy) return;
  clearPeek();
  requestedTheme = theme.id;
  model.view = 'detail';
  model.selected = theme.id;
  model.roles = roleSets.get(theme.id) || [];
  updateHeader(); updateRoles();
  byId('workspace').scrollTop = 0;
  byId('theme-name').focus({ preventScroll: true });
  send('select', { theme: theme.id });
}

function hasDraft() {
  return mappingDraft?.theme === model.selected || sizeDrafts.has(model.selected);
}

function returnHome() {
  const fromStore = model.view === 'store';
  model.view = 'home'; updateHeader(); updateRoles(); updateLibrary();
  byId('workspace').scrollTop = 0;
  const previous = [...byId('themes').querySelectorAll('.theme-button')].find(card => card.dataset.theme === model.selected);
  (fromStore ? byId('nav-store') : previous || byId('home-title')).focus({ preventScroll: true });
}

function selectedStoreEntry() {
  return storeCatalog?.find(item => item.id === selectedStoreId) || null;
}

function storeEntryLatestVersion(entry) {
  return storeState.latestVersions?.[entry.id]?.version || entry.version || '';
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function downloadPhaseLabel(result) {
  if (!result) return '';
  const labels = {
    queued: '排队等待下载…',
    checking: '正在查找最新版本…',
    downloading: typeof result.progress === 'number'
      ? `正在下载… ${result.progress}%${result.total ? ` (${formatBytes(result.received)} / ${formatBytes(result.total)})` : ''}`
      : `正在下载… ${formatBytes(result.received)}`,
    importing: '正在导入皮肤库…',
    saved: '已保存到皮肤库。',
    existing: '这套皮肤已在皮肤库中。',
    cancelled: result.message || '已取消下载。',
    error: result.message || '下载失败。'
  };
  const base = labels[result.phase] || '';
  return result.tag && base && !['queued', 'cancelled', 'error'].includes(result.phase) ? `${result.tag} · ${base}` : base;
}

function openInstalledStoreTheme(storeId) {
  const info = storeState.installed?.[storeId];
  if (!info) return;
  const theme = model.themes.find(item => item.id === info.themeId || (info.familyId && item.family === info.familyId));
  if (theme) openDetail(theme);
  else showNotice('这套皮肤不在当前皮肤库中，可能已被移到回收站。');
}

function openStore() {
  clearPeek();
  model.view = 'store';
  updateHeader();
  byId('workspace').scrollTop = 0;
  byId('store-title').focus({ preventScroll: true });
  renderStore();
  if (!storeCatalog) send('skinStoreCatalog');
}

function openStoreDetail(id) {
  selectedStoreId = id;
  if (!selectedStoreEntry()) return;
  clearPeek();
  model.view = 'store-detail';
  updateHeader();
  byId('workspace').scrollTop = 0;
  renderStoreDetail();
  byId('store-detail-name').focus({ preventScroll: true });
}

function returnToStore() {
  model.view = 'store';
  updateHeader();
  renderStore();
  byId('workspace').scrollTop = 0;
  byId('store-title').focus({ preventScroll: true });
}

function updateStoreCatalogMeta() {
  const el = byId('store-catalog-meta');
  if (!storeMeta) {
    el.textContent = '发现来自 GitHub 的免费 Windows 指针皮肤。';
  } else {
    const sourceNames = { remote: '在线目录', cache: '本地缓存目录', builtin: '内置目录' };
    const source = sourceNames[storeMeta.source] || '内置目录';
    const time = storeMeta.updatedAt ? ` · 更新于 ${storeMeta.updatedAt.slice(0, 10)}` : '';
    const err = storeMeta.error ? `（${storeMeta.error}）` : '';
    el.textContent = `${source} · 共 ${storeMeta.count} 套皮肤${time}${err}`;
  }
  const refreshBtn = byId('store-refresh');
  refreshBtn.disabled = storeCatalogLoading;
  refreshBtn.textContent = storeCatalogLoading ? '刷新中…' : '刷新目录';
  const checkBtn = byId('store-check-updates');
  const installedCount = Object.keys(storeState.installed || {}).length;
  checkBtn.disabled = storeUpdateChecking || !installedCount;
  checkBtn.textContent = storeUpdateChecking ? '检查中…' : '检查更新';

  const updatesCount = Object.keys(storeState.updates || {}).length;
  const banner = byId('store-update-banner');
  banner.hidden = updatesCount === 0;
  if (updatesCount > 0) {
    byId('store-update-banner-text').textContent = `有 ${updatesCount} 套已下载的商店皮肤发布了新版本。`;
  }
}

function syncStoreCategoryOptions() {
  const select = byId('store-category-filter');
  const previous = select.value;
  const counts = new Map();
  for (const entry of storeCatalog || []) {
    for (const cat of entry.categories || []) counts.set(cat, (counts.get(cat) || 0) + 1);
  }
  const categories = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans'));
  select.replaceChildren(
    new Option('全部分类', ''),
    ...categories.map(([cat, count]) => new Option(`${cat} (${count})`, cat))
  );
  if ([...select.options].some(opt => opt.value === previous)) select.value = previous;
}

function renderStoreDownloadsPanel() {
  const list = byId('store-downloads-list');
  const badge = byId('store-downloads-badge');
  const activeCount = storeDownloadList.filter(item => ['queued', 'checking', 'downloading', 'importing'].includes(item.phase)).length;
  const errorCount = storeDownloadList.filter(item => item.phase === 'error').length;
  const badgeCount = activeCount || errorCount;
  badge.hidden = badgeCount === 0;
  badge.textContent = String(badgeCount);

  byId('store-downloads-clear').disabled = !storeDownloadList.some(item => ['saved', 'existing', 'cancelled', 'error'].includes(item.phase));
  if (!storeDownloadList.length) {
    list.replaceChildren(element('p', 'store-status', '暂无下载记录。'));
    return;
  }
  const ordered = [...storeDownloadList].sort((a, b) => b.updatedAt - a.updatedAt);
  list.replaceChildren(...ordered.map(item => {
    const row = element('div', 'store-download-row');
    const info = element('div');
    const title = element('div', 'store-download-row-title', item.name + (item.isUpdate ? '（更新）' : ''));
    const meta = element('div', 'store-download-row-meta' + (item.phase === 'error' ? ' error' : ''), downloadPhaseLabel(item));
    info.append(title, meta);
    const actions = element('div', 'store-download-row-actions');
    if (['queued', 'checking', 'downloading'].includes(item.phase)) {
      const cancelBtn = element('button', 'button', '取消');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => send('cancelStoreDownload', { id: item.id }));
      actions.append(cancelBtn);
    } else if (item.phase === 'error' || item.phase === 'cancelled') {
      const retryBtn = element('button', 'button', '重试');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', () => send('retryStoreDownload', { id: item.id }));
      actions.append(retryBtn);
    } else if (item.phase === 'saved' || item.phase === 'existing') {
      const openBtn = element('button', 'button', '打开');
      openBtn.type = 'button';
      openBtn.addEventListener('click', () => openInstalledStoreTheme(item.id));
      actions.append(openBtn);
    }
    row.append(info, actions);
    if (['checking', 'downloading', 'importing'].includes(item.phase)) {
      const progress = element('progress', 'store-download-progress');
      progress.max = 100;
      if (item.phase === 'downloading' && typeof item.progress === 'number') progress.value = item.progress;
      else if (item.phase === 'importing') progress.value = 100;
      row.append(progress);
    }
    return row;
  }));
}

function renderStore() {
  const list = byId('store-list');
  const status = byId('store-status');
  updateStoreCatalogMeta();
  renderStoreDownloadsPanel();
  if (!storeCatalog) {
    status.textContent = '正在读取商店目录…';
    return;
  }
  syncStoreCategoryOptions();
  const terms = byId('store-search').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const wishlistOnly = byId('store-wishlist-filter').getAttribute('aria-pressed') === 'true';
  const category = byId('store-category-filter').value;
  const stateFilter = byId('store-state-filter').value;
  const wishlistSet = new Set(storeState.wishlist || []);
  const installedMap = storeState.installed || {};
  const updatesMap = storeState.updates || {};

  const hasFilters = Boolean(terms.length || wishlistOnly || category || stateFilter !== 'all');
  byId('store-clear-filter').hidden = !hasFilters;

  const entries = storeCatalog.filter(entry => {
    if (wishlistOnly && !wishlistSet.has(entry.id)) return false;
    if (category && !(entry.categories || []).includes(category)) return false;
    if (stateFilter === 'installed' && !installedMap[entry.id]) return false;
    if (stateFilter === 'updates' && !updatesMap[entry.id]) return false;
    if (stateFilter === 'not-installed' && installedMap[entry.id]) return false;
    if (!terms.length) return true;
    const searchable = [entry.name, entry.author, entry.repository, entry.summary, entry.license, entry.keywords, ...(entry.categories || [])].join(' ').toLowerCase();
    return terms.every(term => searchable.includes(term));
  });

  status.textContent = entries.length
    ? `显示 ${entries.length} / ${storeCatalog.length} 个项目`
    : '没有符合条件的商店皮肤。可以清空筛选，或试试在 GitHub 搜索。';

  list.replaceChildren(...entries.map(entry => {
    const installed = installedMap[entry.id];
    const update = updatesMap[entry.id];
    const wished = wishlistSet.has(entry.id);
    const card = element('article', 'store-card');
    card.dataset.storeId = entry.id;

    const previews = element('div', 'store-previews');
    if (entry.previews.length === 1) previews.classList.add('store-previews-single');
    previews.setAttribute('aria-label', entry.name + ' 的指针预览，点击查看详情');
    previews.addEventListener('click', () => openStoreDetail(entry.id));
    for (const [index, source] of entry.previews.entries()) {
      const cell = element('div', 'store-preview-cell');
      const artwork = element('img');
      artwork.alt = entry.name + ' · 指针 ' + (index + 1);
      artwork.loading = 'lazy'; artwork.decoding = 'async';
      artwork.addEventListener('error', () => {
        artwork.remove();
        cell.textContent = '预览暂不可用';
      }, { once: true });
      cell.append(artwork);
      artwork.src = source;
      previews.append(cell);
    }

    const top = element('div', 'store-card-top');
    const titleBtn = element('button', 'store-card-title-btn');
    titleBtn.type = 'button';
    titleBtn.addEventListener('click', () => openStoreDetail(entry.id));
    titleBtn.append(
      element('h2', '', entry.name),
      element('p', 'store-author', `${entry.author || entry.repository} · ${storeEntryLatestVersion(entry) || entry.sourceLabel}`)
    );
    const wishBtn = element('button', 'store-wishlist-btn', wished ? '♥' : '♡');
    wishBtn.type = 'button';
    wishBtn.setAttribute('aria-pressed', String(wished));
    wishBtn.setAttribute('aria-label', wished ? `将 ${entry.name} 移出愿望清单` : `将 ${entry.name} 加入愿望清单`);
    wishBtn.title = wished ? '已加入愿望清单' : '加入愿望清单';
    wishBtn.addEventListener('click', () => send('toggleStoreWishlist', { id: entry.id }));
    top.append(titleBtn, wishBtn);

    const badges = element('div', 'store-badges');
    if (update) badges.append(element('span', 'store-badge update', `有更新 ${update.current} → ${update.latest}`));
    else if (installed) badges.append(element('span', 'store-badge installed', installed.version ? `已下载 ${installed.version}` : '已下载'));
    for (const cat of (entry.categories || []).slice(0, 4)) {
      badges.append(element('span', 'store-badge', cat));
    }

    const footer = element('footer', 'store-card-footer');
    const actions = element('div', 'store-card-actions');
    const detailBtn = element('button', 'text-button', '详情');
    detailBtn.type = 'button';
    detailBtn.addEventListener('click', () => openStoreDetail(entry.id));
    const downloadBtn = element('button', 'button primary store-download-button', '下载到皮肤库');
    downloadBtn.type = 'button';
    const cancelBtn = element('button', 'button store-cancel-button', '取消');
    cancelBtn.type = 'button';
    cancelBtn.hidden = true;
    cancelBtn.addEventListener('click', () => send('cancelStoreDownload', { id: entry.id }));
    actions.append(detailBtn, cancelBtn, downloadBtn);
    footer.append(element('small', '', entry.license), actions);

    const statusLine = element('p', 'store-download-status');
    statusLine.setAttribute('role', 'status');
    const progress = element('progress', 'store-download-progress');
    progress.max = 100; progress.hidden = true;
    progress.setAttribute('aria-label', '下载 ' + entry.name + ' 的进度');

    card.append(previews, top, badges, element('p', 'store-summary', entry.summary), footer, progress, statusLine);
    return card;
  }));
  updateStoreDownloads();
}

function renderStoreDetail() {
  const entry = selectedStoreEntry();
  if (!entry || model.view !== 'store-detail') return;
  const installed = storeState.installed?.[entry.id];
  const update = storeState.updates?.[entry.id];
  const wished = (storeState.wishlist || []).includes(entry.id);
  const dl = storeDownloads.get(entry.id);
  const inProgress = dl && ['queued', 'checking', 'downloading', 'importing'].includes(dl.phase);

  byId('store-detail-name').textContent = entry.name;
  const badge = byId('store-detail-badge');
  if (update) {
    badge.hidden = false;
    badge.textContent = `有更新 ${update.current} → ${update.latest}`;
    badge.className = 'theme-badge';
  } else if (installed) {
    badge.hidden = false;
    badge.textContent = installed.version ? `已下载 ${installed.version}` : '已下载';
    badge.className = 'theme-badge applied';
  } else {
    badge.hidden = true;
  }

  const latest = storeEntryLatestVersion(entry);
  byId('store-detail-meta').textContent = [
    `作者：${entry.author || entry.repository}`,
    `仓库：${entry.repository}`,
    latest ? `版本：${latest}` : '',
    `协议：${entry.license}`
  ].filter(Boolean).join(' · ');

  byId('store-detail-summary').textContent = entry.summary;
  const catBox = byId('store-detail-categories');
  catBox.replaceChildren(...(entry.categories || []).map(cat => element('span', 'store-badge', cat)));

  const wishBtn = byId('store-detail-wishlist');
  wishBtn.setAttribute('aria-pressed', String(wished));
  wishBtn.textContent = wished ? '♥ 已在愿望清单' : '♡ 愿望清单';

  const checkBtn = byId('store-detail-check-update');
  checkBtn.disabled = storeUpdateChecking;
  checkBtn.textContent = storeUpdateChecking ? '检查中…' : '检查更新';

  byId('store-detail-source').textContent = `${entry.sourceLabel} ↗`;

  const primary = byId('store-detail-primary');
  primary.disabled = model.busy || inProgress;
  if (inProgress) {
    primary.textContent = dl.phase === 'queued' ? '排队中…' : dl.phase === 'importing' ? '导入中…' : '下载中…';
  } else if (update) {
    primary.textContent = `更新到 ${update.latest}`;
  } else if (installed) {
    primary.textContent = '在皮肤库打开';
  } else if (dl?.phase === 'error' || dl?.phase === 'cancelled') {
    primary.textContent = '重试下载';
  } else {
    primary.textContent = '下载到皮肤库';
  }

  const dlBox = byId('store-detail-download-box');
  dlBox.hidden = !dl;
  if (dl) {
    const progress = byId('store-detail-progress');
    progress.hidden = !['checking', 'downloading', 'importing'].includes(dl.phase);
    if (!progress.hidden) {
      if (dl.phase === 'downloading' && typeof dl.progress === 'number') progress.value = dl.progress;
      else if (dl.phase === 'importing') progress.value = 100;
      else progress.removeAttribute('value');
    }
    const statusEl = byId('store-detail-download-status');
    statusEl.textContent = downloadPhaseLabel(dl);
    statusEl.classList.toggle('error', dl.phase === 'error');
    byId('store-detail-cancel').hidden = !['queued', 'checking', 'downloading'].includes(dl.phase);
    byId('store-detail-retry').hidden = !['error', 'cancelled'].includes(dl.phase);
  }

  const rolesGrid = byId('store-detail-roles');
  if (rolesGrid.dataset.renderedId !== entry.id) {
    rolesGrid.dataset.renderedId = entry.id;
    rolesGrid.replaceChildren(...(entry.roles || []).map(role => {
      const card = element('article', 'store-role-card');
      const canvas = element('div', 'store-role-canvas');
      if (role.preview) {
        const img = element('img');
        img.alt = `${entry.name} · ${role.label}`;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.addEventListener('error', () => {
          img.remove();
          canvas.append(element('span', 'store-role-placeholder', role.animated ? '动态指针' : '暂不可预览'));
        }, { once: true });
        img.src = role.preview;
        canvas.append(img);
      } else {
        canvas.append(element('span', 'store-role-placeholder', role.animated ? 'ANI 动态指针' : '包含在压缩包中'));
      }
      if (role.animated) canvas.append(element('span', 'ani-tag', 'ANI'));
      const info = element('div', 'store-role-info');
      info.append(element('span', 'store-role-name', role.label), element('span', 'store-role-file', role.file));
      card.append(canvas, info);
      return card;
    }));
  }
}

function receiveStoreDownload(result) {
  storeDownloads.set(result.id, result);
  storeDownloading = [...storeDownloads.values()].some(item => ['queued', 'checking', 'downloading', 'importing'].includes(item.phase));
  updateStoreDownloads();
  if (model.view === 'store-detail' && selectedStoreId === result.id) renderStoreDetail();
  const inStore = model.view === 'store' || model.view === 'store-detail';
  if (!inStore && result.phase === 'error') showNotice(result.message, 'error');
  if (!inStore && result.phase === 'saved') showNotice(`「${result.name || '指针皮肤'}」已保存到皮肤库。`);
}

function receiveStoreDownloadsList(items) {
  storeDownloadList = Array.isArray(items) ? items : [];
  storeDownloads.clear();
  for (const item of storeDownloadList) storeDownloads.set(item.id, item);
  storeDownloading = storeDownloadList.some(item => ['queued', 'checking', 'downloading', 'importing'].includes(item.phase));
  renderStoreDownloadsPanel();
  updateStoreDownloads();
  if (model.view === 'store-detail') renderStoreDetail();
}

function updateStoreDownloads() {
  const installedMap = storeState.installed || {};
  const updatesMap = storeState.updates || {};
  for (const card of byId('store-list').children) {
    const id = card.dataset.storeId;
    const result = storeDownloads.get(id);
    const installed = installedMap[id];
    const update = updatesMap[id];
    const inProgress = result && ['queued', 'checking', 'downloading', 'importing'].includes(result.phase);
    const canCancel = result && ['queued', 'checking', 'downloading'].includes(result.phase);

    const btn = card.querySelector('.store-download-button');
    const cancelBtn = card.querySelector('.store-cancel-button');
    cancelBtn.hidden = !canCancel;
    btn.disabled = model.busy || inProgress;
    if (inProgress) {
      btn.textContent = result.phase === 'queued' ? '排队中' : result.phase === 'importing' ? '导入中…' : '下载中…';
      btn.onclick = null;
    } else if (update) {
      btn.textContent = `更新到 ${update.latest}`;
      btn.onclick = () => send('downloadStoreSkin', { id, update: true });
    } else if (installed) {
      btn.textContent = '在皮肤库打开';
      btn.onclick = () => openInstalledStoreTheme(id);
    } else if (result?.phase === 'error' || result?.phase === 'cancelled') {
      btn.textContent = '重试下载';
      btn.onclick = () => send('retryStoreDownload', { id });
    } else {
      btn.textContent = '下载到皮肤库';
      btn.onclick = () => send('downloadStoreSkin', { id });
    }

    const status = card.querySelector('.store-download-status');
    const progress = card.querySelector('progress');
    progress.hidden = !['checking', 'downloading', 'importing'].includes(result?.phase);
    if (!progress.hidden) {
      if (result.phase === 'downloading' && typeof result.progress === 'number') progress.value = result.progress;
      else if (result.phase === 'importing') progress.value = 100;
      else progress.removeAttribute('value');
    }
    const text = downloadPhaseLabel(result);
    if (status.textContent !== text) status.textContent = text;
    status.classList.toggle('error', result?.phase === 'error');
  }
}

function startTrial(theme) {
  if (!theme || model.busy || trialState.phase !== 'idle') return;
  send('startTrial', { theme: theme.id, name: theme.name, duration: 15 });
}

function renderTrialBanner() {
  const banner = byId('trial-banner');
  const active = trialState.phase !== 'idle';
  banner.hidden = !active;
  if (!active) return;
  const text = byId('trial-banner-text');
  const progress = byId('trial-progress');
  progress.max = trialState.duration || 15;
  if (trialState.phase === 'applying') {
    text.textContent = `正在启动「${trialState.themeName}」限时试用…`;
    progress.removeAttribute('value');
  } else if (trialState.phase === 'reverting') {
    text.textContent = '试用结束，正在恢复原来的皮肤…';
    progress.value = 0;
  } else {
    text.textContent = `正在试用「${trialState.themeName}」 · 剩余 ${trialState.remaining} 秒`;
    progress.value = trialState.remaining;
  }
  byId('trial-keep').disabled = trialState.phase !== 'active';
  byId('trial-revert').disabled = trialState.phase === 'reverting';
}

function openMixStudio() {
  clearPeek();
  model.view = 'mix';
  byId('mix-message').textContent = '正在读取皮肤角色列表…';
  if (!byId('mix-name').value.trim()) byId('mix-name').value = '我的混搭皮肤';
  updateHeader();
  byId('workspace').scrollTop = 0;
  byId('mix-title').focus({ preventScroll: true });
  send('mixStudioData');
}

function fillMixBase(themeId) {
  mixPicks.clear();
  if (themeId && mixRoleMap[themeId]) {
    for (const role of MIX_ROLES) {
      if (mixRoleMap[themeId][role.id]) mixPicks.set(role.id, { themeId, roleId: role.id });
    }
  }
  renderMixStudio();
}

function renderMixStudio() {
  if (model.view !== 'mix') return;
  const baseSelect = byId('mix-base-theme');
  const prevBase = baseSelect.value;
  baseSelect.replaceChildren(
    new Option('不套用底板（逐个挑选）', ''),
    ...model.themes.map(theme => new Option(theme.name, theme.id))
  );
  if ([...baseSelect.options].some(opt => opt.value === prevBase)) baseSelect.value = prevBase;

  const gridEl = byId('mix-role-grid');
  gridEl.replaceChildren(...MIX_ROLES.map(role => {
    const card = element('article', 'mix-role-card');
    const canvas = element('div', 'store-role-canvas');
    const placeholder = element('span', 'store-role-placeholder', 'Windows 默认');
    const glyph = element('img', 'glyph');
    const mask = element('img', 'glyph invert');
    glyph.alt = mask.alt = '';
    glyph.hidden = mask.hidden = true;
    canvas.append(placeholder, glyph, mask);

    const select = element('select');
    select.setAttribute('aria-label', `${role.label} 来源皮肤`);
    select.append(new Option('Windows 默认', ''));
    for (const theme of model.themes) {
      const info = mixRoleMap[theme.id]?.[role.id];
      if (!info) continue;
      select.append(new Option(theme.name + (info.animated ? ' (动态)' : ''), theme.id));
    }
    const pick = mixPicks.get(role.id);
    if (pick?.themeId && [...select.options].some(opt => opt.value === pick.themeId)) {
      select.value = pick.themeId;
    } else if (pick) {
      mixPicks.delete(role.id);
    }

    const loadPreview = async themeId => {
      placeholder.hidden = false;
      glyph.hidden = mask.hidden = true;
      if (!themeId) {
        placeholder.textContent = 'Windows 默认';
        return;
      }
      placeholder.textContent = '…';
      const asset = await listenForPreview(themeId, role.id, false, false, false);
      if (select.value !== themeId || !card.isConnected) return;
      if (asset) {
        placeholder.hidden = true;
        paint(asset, 0, glyph, mask);
      } else {
        placeholder.textContent = '暂不可预览';
      }
    };

    select.addEventListener('change', () => {
      if (select.value) mixPicks.set(role.id, { themeId: select.value, roleId: role.id });
      else mixPicks.delete(role.id);
      updateMixCount();
      loadPreview(select.value);
    });

    if (select.value && mixRoleMap[select.value]?.[role.id]?.animated) {
      canvas.append(element('span', 'ani-tag', 'ANI'));
    }
    loadPreview(select.value);

    const info = element('div', 'store-role-info');
    info.append(element('span', 'store-role-name', role.label));
    card.append(canvas, info, select);
    return card;
  }));
  updateMixCount();
}

function updateMixCount() {
  const count = mixPicks.size;
  byId('mix-message').textContent = count
    ? `已选择 ${count} / 15 个自定义角色，其余 ${15 - count} 个保持 Windows 默认。`
    : '请至少为 1 个角色选择皮肤，或先从上方套用一套底板皮肤。';
  byId('mix-save').disabled = model.busy || count === 0;
}

function openAppRulesDialog() {
  clearPeek();
  byId('app-rule-error').textContent = '';
  renderAppRules();
  byId('app-rules-dialog').showModal();
  send('appRulesState');
  send('listRunningApps');
}

function renderAppRules() {
  byId('app-rules-enabled').checked = Boolean(appRulesData.enabled);
  byId('app-rules-restore').checked = appRulesData.restoreOnDesktop !== false;

  const fg = appRulesStatus.foreground;
  let liveText = '尚未检测到其他前台应用。';
  if (fg) {
    const where = fg.isDesktop ? 'Windows 桌面' : (fg.exe || fg.process || '未知程序');
    liveText = appRulesStatus.activeRuleLabel
      ? `当前前台：${where} · 已联动规则「${appRulesStatus.activeRuleLabel}」`
      : `当前前台：${where}`;
  }
  byId('app-rules-live').textContent = liveText;

  const themeSelect = byId('app-rule-theme');
  const prevTheme = themeSelect.value;
  themeSelect.replaceChildren(
    new Option('选择目标皮肤…', ''),
    ...model.themes.map(theme => new Option(theme.name, theme.family))
  );
  if ([...themeSelect.options].some(opt => opt.value === prevTheme)) themeSelect.value = prevTheme;

  const list = byId('app-rules-list');
  const rules = appRulesData.rules || [];
  if (!rules.length) {
    list.replaceChildren(element('p', 'store-status', '暂无联动规则。可在上方添加常用游戏或软件。'));
    return;
  }
  list.replaceChildren(...rules.map(rule => {
    const row = element('div', 'app-rule-row');
    const label = element('label');
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.checked = rule.enabled !== false;
    toggle.addEventListener('change', () => send('toggleAppRule', { id: rule.id, enabled: toggle.checked }));
    const theme = model.themes.find(t => t.family === rule.familyId);
    const title = element('span', '', `${rule.label ? rule.label + ' (' + rule.match + ')' : rule.match} → ${theme ? theme.name : '皮肤已删除'}`);
    label.append(toggle, title);
    const del = element('button', 'text-button', '删除');
    del.type = 'button';
    del.addEventListener('click', () => send('deleteAppRule', { id: rule.id }));
    row.append(label, del);
    return row;
  }));
}

function finishLeave(target) {
  leaveTarget = null;
  leaveAfterApply = false;
  if (target === 'close') send('closeWindow');
  else if (target === 'store') openStore();
  else if (target === 'mix') openMixStudio();
  else if (target === 'home') returnHome();
}

function requestLeave(target) {
  if (model.busy || mapping?.uploading) return;
  const edited = mapping && (mapping.single ? mapping.asset !== mapping.roles[0].asset :
    mapping.assets.length !== mapping.initialAssets || mapping.controls.some((select, index) => Number(select.value) !== mapping.roles[index].asset));
  if (!hasDraft() && !edited) { finishLeave(target); return; }
  leaveTarget = target;
  const dialog = byId('leave-dialog');
  if (!dialog.open) { dialog.returnValue = ''; dialog.showModal(); }
}

function applyChanges() {
  if (!model.busy && model.selected) send('system', { action: 'Apply', size: requestedPointerSize() });
}

function addMappingOptions(select, assets, value) {
  select.replaceChildren(new Option('使用 Windows 默认', '-1'));
  for (let index = 0; index < assets.length; index++) select.add(new Option(assets[index], String(index)));
  select.value = String(value);
  select.dataset.expanded = '';
}

function showMapping(result) {
  clearPeek(); stopHover();
  const dialog = byId('mapping-dialog');
  const rows = byId('mapping-rows');
  mapping = { ...result, initialAssets: result.assets.length, controls: [], uploadRow: null };
  if (result.single) {
    mapping.asset = result.roles[0].asset;
    byId('role-edit-title').textContent = `编辑「${result.roles[0].title}」`;
    byId('role-edit-message').textContent = '';
    byId('role-edit-dialog').showModal();
    setMappingBusy(false);
    paintRoleEditor();
    return;
  }
  byId('mapping-title').textContent = result.theme ? '编辑角色映射' : '检查皮肤角色映射';
  byId('mapping-instructions').textContent = result.theme ? '选择或拖入 CUR／ANI。保留修改后，点击「应用到 Windows」提交。' : '确认每个角色使用的文件，再保存到皮肤库。';
  byId('mapping-name-field').hidden = !!result.theme;
  byId('mapping-name').required = !result.theme;
  byId('mapping-name').value = result.name;
  byId('mapping-submit').textContent = result.theme ? '保留修改' : '保存到皮肤库';
  byId('mapping-message').textContent = result.note || '';
  setMappingBusy(false);
  rows.replaceChildren();
  for (const role of result.roles) {
    const row = element('label', 'mapping-row');
    const select = element('select');
    select.dataset.role = role.id;
    select.add(new Option('使用 Windows 默认', '-1'));
    if (role.asset >= 0) select.add(new Option(result.assets[role.asset], String(role.asset), true, true));
    select.addEventListener('focus', () => {
      if (!Object.hasOwn(select.dataset, 'expanded')) addMappingOptions(select, mapping.assets, select.value);
      mapping.uploadRow = select;
    });
    row.append(element('span', '', role.title), select);
    rows.append(row);
    mapping.controls.push(select);
  }
  if (!dialog.open) dialog.showModal();
}

async function paintRoleEditor() {
  clearTimeout(rolePreviewTimer);
  const session = mapping;
  const { asset } = session;
  const role = session.roles[0];
  const file = asset < 0 ? null : session.assets[asset];
  const animated = file ? file.toLowerCase().endsWith('.ani') : role.defaultAnimated;
  const glyph = byId('role-edit-glyph'), mask = byId('role-edit-mask'), mark = byId('role-edit-placeholder');
  glyph.hidden = mask.hidden = true;
  glyph.removeAttribute('src'); mask.removeAttribute('src');
  mark.hidden = false;
  mark.textContent = '·';
  byId('role-edit-caption').textContent = asset === role.asset ? '当前映射' : '替换预览';
  byId('role-edit-name').textContent = file || 'Windows 默认';
  byId('role-edit-kind').textContent = animated ? '动画' : '静态';
  if (asset === role.asset) {
    const still = rasterCache.get(previewKey(session.theme, role.id, false));
    if (still) { paint(still, 0, glyph, mask); mark.hidden = true; }
  }
  const animate = animated && !reducedMotion.matches;
  const preview = await listenForPreview(session.theme, role.id, animate, false, false, session);
  if (mapping !== session || session.asset !== asset) return;
  if (!preview) {
    if (!glyph.hidden) return;
    mark.textContent = file ? '预览暂不可用' : ({ IBeam: 'Ⅰ', Crosshair: '+' })[role.id] || '↖';
    return;
  }
  mark.hidden = true;
  let step = 0;
  function tick() {
    if (mapping !== session || session.asset !== asset) return;
    paint(preview, step, glyph, mask);
    if (animate && !reducedMotion.matches && preview.steps.length > 1) {
      rolePreviewTimer = setTimeout(() => { step = (step + 1) % preview.steps.length; tick(); }, preview.delays[step]);
    }
  }
  tick();
}

function focusRoleAction(role) {
  grid.querySelector(`[data-role="${role}"] .role-map`)?.focus({ preventScroll: true });
}

function setMappingBusy(value) {
  if (mapping) mapping.uploading = value;
  for (const id of ['mapping-upload', 'mapping-submit', 'mapping-cancel']) byId(id).disabled = value;
  byId('role-replace').disabled = value;
  byId('role-edit-close').disabled = value;
  byId('role-edit-save').disabled = value || !mapping?.single || mapping.asset === mapping.roles[0].asset;
}

function submitMapping() {
  if (!mapping || mapping.uploading) return;
  if (mapping.single) {
    if (mapping.asset === mapping.roles[0].asset) return;
    setMappingBusy(true);
    send('mappingSubmit', { key: mapping.key, asset: mapping.asset });
  } else send('mappingSubmit', { key: mapping.key, name: byId('mapping-name').value.trim(),
    roles: mapping.controls.map(select => Number(select.value)) });
}

function finishLaunch(animate) {
  if (!desktopState && !launchMode) setColorMode('system');
  const splash = byId('startup-overlay');
  const finish = () => {
    splash.remove();
    byId('workspace').inert = false;
    showWindowsImport();
  };
  if (!animate || reducedMotion.matches) { finish(); return; }
  splash.addEventListener('transitionend', finish, { once: true });
  splash.classList.add('is-leaving');
  setTimeout(finish, 450);
}

function openImportPicker() {
  if (model.busy || byId('import-picker').open) return;
  const dialog = byId('import-picker');
  importView = null;
  byId('picker-places').replaceChildren();
  byId('picker-entries').replaceChildren();
  byId('picker-path').textContent = '';
  byId('picker-up').disabled = true;
  byId('picker-submit').disabled = true;
  byId('picker-submit').textContent = '导入';
  byId('picker-status').textContent = '正在读取文件夹…';
  clearPeek();
  dialog.showModal();
  send('pickSkin');
}

function setPickerLoading() {
  importView.loading = true;
  for (const button of byId('import-picker').querySelectorAll('button:not(#picker-cancel)')) button.disabled = true;
  byId('picker-status').textContent = '正在读取项目…';
}

function browseImport(options) {
  if (!importView || importView.loading) return;
  setPickerLoading();
  send('browseImportPicker', { key: importView.key, ...options });
}

function updateImportSelection() {
  const total = importView.selected.length;
  byId('picker-submit').textContent = total > 1 ? `导入 ${total} 项` : total || !importView.folder ? '导入' : '导入当前文件夹';
  byId('picker-submit').disabled = importView.loading || (!total && !importView.folder);
  for (const node of byId('picker-entries').querySelectorAll('.picker-item'))
    node.setAttribute('aria-pressed', importView.selected.includes(Number(node.dataset.item)));
}

function sendImportSelection() {
  if (!importView || importView.loading) return;
  const items = importView.selected.length ? importView.selected : [-1];
  setPickerLoading();
  send('submitImportPicker', { key: importView.key, items });
}

function showImportPicker(result) {
  const dialog = byId('import-picker');
  if (!dialog.open || (importView && importView.key !== result.key)) return;
  const selected = importView && importView.folder === result.folder ? importView.selected : [];
  importView = { ...result, selected };
  const path = byId('picker-path');
  path.textContent = path.title = result.folder || '';
  byId('picker-up').disabled = !result.canUp || result.loading;
  const status = byId('picker-status');
  status.textContent = result.error || (result.loading ? '正在读取文件夹…' : '');
  const places = byId('picker-places');
  const entries = byId('picker-entries');
  places.replaceChildren();
  entries.replaceChildren();
  for (const place of result.places) {
    const option = element('button', 'picker-place', place.name);
    option.type = 'button';
    option.disabled = result.loading;
    option.addEventListener('click', () => browseImport({ item: place.id }));
    places.append(option);
  }
  for (const entry of result.entries) {
    const row = element('div', 'picker-row');
    const option = element('button', 'picker-item', entry.name);
    option.type = 'button';
    option.title = entry.name;
    option.disabled = result.loading;
    option.dataset.item = entry.id;
    option.dataset.folder = entry.folder;
    option.addEventListener('click', event => {
      const prior = importView.selected;
      if (!event.ctrlKey && !event.metaKey) importView.selected = [entry.id];
      else if (prior.includes(entry.id)) importView.selected = prior.filter(id => id !== entry.id);
      else if (prior.length < 512) importView.selected = [...prior, entry.id];
      updateImportSelection();
    });
    option.addEventListener('dblclick', () => {
      if (entry.folder) browseImport({ item: entry.id });
      else {
        importView.selected = [entry.id];
        sendImportSelection();
      }
    });
    row.append(option);
    if (entry.folder) {
      const open = element('button', 'picker-enter', '›');
      open.type = 'button';
      open.disabled = result.loading;
      open.setAttribute('aria-label', `打开 ${entry.name}`);
      open.addEventListener('click', () => browseImport({ item: entry.id }));
      row.append(open);
    }
    entries.append(row);
  }
  if (!result.loading && !result.entries.length) entries.append(element('div', 'picker-empty', '这里没有可选择的文件夹或 ZIP。'));
  updateImportSelection();
}

bridge?.addEventListener('message', event => {
  const result = event.data;
  if (result.type === 'preview') {
    const callback = pending.get(result.id);
    pending.delete(result.id);
    callback?.(result.asset);
  }
  if (result.type === 'availability') {
    const ids = new Set(result.ids);
    for (const theme of model.themes) theme.eligible = ids.has(theme.id);
    renderPool();
  }
  if (result.type === 'skinPreference') {
    const theme = model.themes.find(item => item.id === result.theme);
    if (theme && result.preferences) theme.preferences = result.preferences;
    if (result.field === 'tags' && tagTheme === result.theme) {
      if (result.error) byId('tag-error').textContent = result.error;
      else byId('tags-dialog').close();
    } else if (result.field === 'pool') {
      byId('pool-error').textContent = result.error || '';
    } else if (result.error) showNotice(result.error, 'error');
    if (result.field === 'tags') refreshCategories();
    if (result.field === 'pool') renderPool();
    else if (model.view === 'home') updateLibrary();
    if (result.field === 'size') updateSize();
  }
  if (result.type === 'model' || result.type === 'selection') {
    if (result.type === 'selection' && requestedTheme && result.selected !== requestedTheme) return;
    requestedTheme = null;
    const reset = model.selected !== result.selected || !model.roles.length || model.view === 'detail' && !grid.childElementCount;
    const { themes, ...selection } = result;
    Object.assign(model, selection);
    if (themes) {
      model.themes = themes;
      refreshCategories();
      renderPool();
    }
    if (model.selected) {
      roleSets.set(model.selected, model.roles);
      if (roleSets.size > 100) roleSets.delete(roleSets.keys().next().value);
    }
    if (!model.selected && model.view === 'detail') model.view = 'home';
    if (model.view === 'home') updateLibrary();
    updateHeader();
    if (reset) updateRoles();
    if (model.view === 'detail' && reset && document.activeElement?.dataset.theme) byId('theme-name').focus({ preventScroll: true });
  }
  if (result.type === 'status') {
    const changed = currentWindows?.id !== result.currentWindows?.id;
    currentWindows = result.currentWindows || null;
    model.active = result.active; model.family = result.family; model.system = result.system;
    if (result.size >= 1 && result.size <= 15) { model.size = result.size; model.sizeKnown = true; }
    if (model.view === 'home') updateLibrary();
    updateHeader();
    const dialog = byId('windows-scheme-dialog');
    if (dialog.open && !currentWindows) dialog.close();
    else if (dialog.open && changed) renderWindowsPreview();
    else if (dialog.open) byId('windows-scheme-caption').textContent = `Windows 当前指针 · 大小 ${model.size} 档`;
  }
  if (result.type === 'busy') {
    model.busy = result.busy; model.action = result.action;
    renderPool();
    updateHeader();
    updateWindowsScanButton();
    updateStoreDownloads();
    if (!model.busy) showWindowsImport();
  }
  if (result.type === 'windowsScan') receiveWindowsScan(result);
  if (result.type === 'skinStoreCatalog') {
    storeCatalog = result.entries;
    if (result.meta) storeMeta = result.meta;
    if (result.state) storeState = result.state;
    if (result.downloads) receiveStoreDownloadsList(result.downloads);
    renderStore();
    if (model.view === 'store-detail') renderStoreDetail();
  }
  if (result.type === 'storeCatalogLoading') {
    storeCatalogLoading = Boolean(result.loading);
    updateStoreCatalogMeta();
  }
  if (result.type === 'storeState') {
    storeState = result.state || storeState;
    renderStore();
    if (model.view === 'store-detail') renderStoreDetail();
  }
  if (result.type === 'storeUpdateCheck') {
    storeUpdateChecking = Boolean(result.checking);
    updateStoreCatalogMeta();
    if (model.view === 'store-detail') renderStoreDetail();
    if (!result.checking) {
      if (result.checked === 0 && result.failed > 0) showNotice('检查皮肤更新失败，请稍后重试。', 'error');
      else if (result.updatesCount > 0) showNotice(`发现 ${result.updatesCount} 套已下载皮肤有新版本。`);
      else showNotice('已检查完毕，当前已是最新版本。');
    }
  }
  if (result.type === 'storeDownloads') receiveStoreDownloadsList(result.items);
  if (result.type === 'storeDownload') receiveStoreDownload(result);
  if (result.type === 'trialState') {
    trialState = result.trial || trialState;
    renderTrialBanner();
    updateHeader();
  }
  if (result.type === 'appRulesState') {
    if (result.rules) appRulesData = result.rules;
    if (result.status) appRulesStatus = result.status;
    updateHeader();
    if (byId('app-rules-dialog').open) renderAppRules();
  }
  if (result.type === 'appRuleSaved') {
    if (result.ok) {
      byId('app-rule-error').textContent = '';
      byId('app-rule-exe').value = '';
      byId('app-rule-label').value = '';
      showNotice('已保存应用程序联动规则。');
    } else {
      byId('app-rule-error').textContent = result.message || '无法保存规则。';
    }
  }
  if (result.type === 'runningApps') {
    const select = byId('app-rule-running');
    select.replaceChildren(
      new Option(result.apps?.length ? `从运行中的 ${result.apps.length} 个程序选择…` : '未检测到其他运行中的桌面窗口', ''),
      ...(result.apps || []).map(app => new Option(`${app.exe}${app.title ? ' · ' + app.title : ''}`, app.exe))
    );
  }
  if (result.type === 'mixStudioData') {
    mixRoleMap = result.roleMap || {};
    renderMixStudio();
  }
  if (result.type === 'mixSkinResult') {
    if (result.ok) {
      mixPicks.clear();
      returnHome();
      showNotice('混搭皮肤已保存到皮肤库。');
    } else {
      byId('mix-message').textContent = result.message || '保存混搭皮肤失败。';
    }
  }
  if (result.type === 'mapping') showMapping(result);
  if (result.type === 'desktopSettings') {
    desktopSettings(result);
    if (model.view === 'home') updateLibrary();
  }
  if (result.type === 'usageHistory') {
    usageHistory = Array.isArray(result.items) ? result.items : [];
    renderUsageHistory();
  }
  if (result.type === 'importPicker') showImportPicker(result);
  if (result.type === 'importPickerClosed' && importView?.key === result.key) {
    importView = null;
    byId('import-picker').close();
  }
  if (result.type === 'launchFade') finishLaunch(result.animate);
  if (result.type === 'mappingFinished' && result.theme) {
    mappingDraft = result.dirty ? result : null;
    updateHeader(); updateRoles();
    if (result.reset) {
      focusRoleAction(result.reset);
      showNotice(result.changes.some(role => role.id === result.reset) ? '已暂存原始映射，应用后生效。' : '已恢复这套皮肤的原始预览。');
    }
  }
  if (mapping && result.key === mapping.key) {
    if (result.type === 'mappingAssets') {
      const first = mapping.assets.length;
      mapping.assets.push(...result.names);
      if (mapping.single) {
        mapping.asset = first;
        byId('role-edit-message').textContent = result.note || '';
        paintRoleEditor();
      }
      for (const select of mapping.controls)
        if (Object.hasOwn(select.dataset, 'expanded')) addMappingOptions(select, mapping.assets, select.value);
      if (mapping.uploadRow && result.names.length === 1) {
        addMappingOptions(mapping.uploadRow, mapping.assets, first);
      }
      byId('mapping-message').textContent = result.note || `已添加 ${result.names.length} 个指针文件。`;
    }
    if (result.type === 'mappingUploadDone') setMappingBusy(false);
    if (result.type === 'mappingError') {
      leaveAfterApply = false;
      leaveTarget = null;
      byId('mapping-message').textContent = result.message;
      byId('role-edit-message').textContent = result.message;
      setMappingBusy(false);
    }
    if (result.type === 'mappingFinished' || result.type === 'mappingCancelled') {
      const role = mapping.single;
      mapping = null;
      clearTimeout(rolePreviewTimer);
      byId(role ? 'role-edit-dialog' : 'mapping-dialog').close();
      if (role) focusRoleAction(role);
      if (leaveAfterApply) applyChanges();
    }
  }
  if (result.type === 'mappingCommitted') {
    const draftSize = sizeDrafts.get(result.previous);
    sizeDrafts.delete(result.previous);
    if (draftSize != null) sizeDrafts.set(result.selected, draftSize);
    mappingDraft = null;
    updateHeader();
  }
  if (result.type === 'leaveRequested') requestLeave('close');
  if (result.type === 'applyResult') {
    if (result.applied) {
      sizeDrafts.delete(result.selected);
      updateHeader(); updateRoles();
      if (leaveAfterApply) finishLeave(leaveTarget);
    } else {
      leaveTarget = null;
      leaveAfterApply = false;
    }
  }
  if (result.type === 'progress') {
    const dialog = byId('progress-dialog');
    if (result.open && !dialog.open) {
      byId('progress-title').textContent = result.title || '正在处理 Windows 指针';
      dialog.showModal();
      stopHover(); stopAutomatic();
    }
    if (!result.open && dialog.open) { dialog.close(); updateRoles(); }
    if (result.open) {
      byId('progress-stage').textContent = result.stage;
      byId('progress-bar').value = result.percent;
      byId('progress-value').textContent = `${result.percent}%`;
    }
  }
  if (result.type === 'trash') {
    const list = byId('trash-list');
    list.replaceChildren();
    if (!result.themes.length) list.append(element('p', '', '回收站为空'));
    for (const theme of result.themes) {
      const row = element('div', 'trash-row');
      const action = element('button', 'button', '还原'); action.type = 'button';
      action.addEventListener('click', () => send('restoreTheme', { family: theme.family }));
      row.append(element('span', '', theme.name), action); list.append(row);
    }
    if (!byId('trash-dialog').open) byId('trash-dialog').showModal();
  }
  if (result.type === 'notice') showNotice(result.message, result.level, result.undo, result.cancel);
});

byId('search').addEventListener('input', updateLibrary);
byId('favorite-filter').addEventListener('click', event => {
  const button = event.currentTarget;
  button.setAttribute('aria-pressed', button.getAttribute('aria-pressed') !== 'true');
  updateLibrary();
});
byId('category-filter').addEventListener('change', updateLibrary);
byId('clear-library-filter').addEventListener('click', () => {
  byId('search').value = '';
  byId('category-filter').value = '';
  byId('favorite-filter').setAttribute('aria-pressed', 'false');
  updateLibrary();
  byId('search').focus();
});
for (const label of ['二次元', '游戏', '简约', '像素']) {
  const button = element('button', 'button', label);
  button.type = 'button';
  button.addEventListener('click', () => {
    const values = tagValues();
    byId('tag-input').value = (values.includes(label) ? values.filter(v => v !== label) : [...values, label]).join('、');
    refreshTagPresets();
  });
  byId('tag-presets').append(button);
}
byId('tag-input').addEventListener('input', refreshTagPresets);
byId('tags-form').addEventListener('submit', event => {
  event.preventDefault();
  send('skinPreference', { theme: tagTheme, field: 'tags', value: byId('tag-input').value });
});
byId('tags-dialog').addEventListener('close', () => { tagTheme = null; });
byId('tags-cancel').addEventListener('click', () => byId('tags-dialog').close());
byId('windows-scheme').addEventListener('click', openWindowsPreview);
byId('windows-scheme-dialog').addEventListener('close', stopWindowsPreview);
byId('import').addEventListener('click', openImportPicker);
for (const [legacy, nav] of [['open-store', 'nav-store'], ['open-mix', 'nav-mix'], ['open-app-rules', 'nav-apps'], ['settings', 'nav-settings']]) {
  byId(legacy).addEventListener('click', () => byId(nav).click());
}
byId('nav-home').addEventListener('click', () => {
  if (model.view === 'detail' && hasDraft()) requestLeave('home');
  else if (model.view !== 'home') returnHome();
});
byId('nav-store').addEventListener('click', () => {
  if (model.view === 'detail' && hasDraft()) requestLeave('store');
  else openStore();
});
byId('nav-mix').addEventListener('click', () => {
  if (model.view === 'detail' && hasDraft()) requestLeave('mix');
  else if (model.themes.length) openMixStudio();
  else showNotice('请先导入至少一套皮肤后再使用混搭功能。');
});
byId('nav-apps').addEventListener('click', openAppRulesDialog);
byId('history-clear').addEventListener('click', () => send('clearUsageHistory'));
for (const btn of document.querySelectorAll('.card-size-control button[data-card-size]')) {
  btn.addEventListener('click', () => send('saveDesktopSettings', { settings: { cardSize: btn.dataset.cardSize } }));
}
byId('theme-mode').addEventListener('change', event => send('saveDesktopSettings', { settings: { themeMode: event.target.value } }));
byId('ui-language').addEventListener('change', event => send('saveDesktopSettings', { settings: { language: event.target.value } }));
byId('bg-preset').addEventListener('change', event => send('saveDesktopSettings', { settings: { bgPreset: event.target.value } }));
byId('bg-start').addEventListener('change', event => send('saveDesktopSettings', { settings: { bgPreset: 'custom', bgStart: event.target.value } }));
byId('bg-end').addEventListener('change', event => send('saveDesktopSettings', { settings: { bgPreset: 'custom', bgEnd: event.target.value } }));
byId('open-changelog').addEventListener('click', openChangelog);
byId('cover-cancel').addEventListener('click', () => byId('cover-dialog').close());
byId('cover-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!coverTheme) return;
  const nextCovers = { ...(desktopState?.settings?.customCovers || {}) };
  const roleId = byId('cover-role-select').value;
  if (roleId) nextCovers[coverTheme.family] = roleId;
  else delete nextCovers[coverTheme.family];
  send('saveDesktopSettings', { settings: { customCovers: nextCovers } });
  byId('cover-dialog').close();
  coverTheme = null;
});
systemDarkQuery.addEventListener('change', () => {
  if (desktopState?.settings?.themeMode === 'system') applyAppearance(desktopState.settings);
});
byId('mix-back').addEventListener('click', returnHome);
byId('mix-base-theme').addEventListener('change', event => fillMixBase(event.target.value));
byId('mix-clear-all').addEventListener('click', () => { byId('mix-base-theme').value = ''; fillMixBase(''); });
byId('mix-save').addEventListener('click', () => {
  const name = byId('mix-name').value.trim();
  if (!name) { byId('mix-message').textContent = '请输入新皮肤名称。'; byId('mix-name').focus(); return; }
  const picks = {};
  for (const [roleId, pick] of mixPicks.entries()) picks[roleId] = pick;
  send('createMixSkin', { name, picks });
});
byId('trial-apply').addEventListener('click', () => {
  const selected = model.themes.find(theme => theme.id === model.selected);
  if (selected) startTrial(selected);
});
byId('trial-keep').addEventListener('click', () => send('keepTrial'));
byId('trial-revert').addEventListener('click', () => send('revertTrial'));
byId('app-rules-close').addEventListener('click', () => byId('app-rules-dialog').close());
byId('app-rules-enabled').addEventListener('change', event => send('saveAppRulesSettings', { settings: { enabled: event.target.checked } }));
byId('app-rules-restore').addEventListener('change', event => send('saveAppRulesSettings', { settings: { restoreOnDesktop: event.target.checked } }));
byId('app-rule-refresh-apps').addEventListener('click', () => send('listRunningApps'));
byId('app-rule-running').addEventListener('change', event => {
  if (!event.target.value) return;
  byId('app-rule-exe').value = event.target.value;
  if (!byId('app-rule-label').value.trim()) byId('app-rule-label').value = event.target.value.replace(/\.exe$/i, '');
});
for (const [label, exe] of [['原神', 'GenshinImpact.exe'], ['明日方舟', 'Arknights.exe'], ['VS Code', 'Code.exe'], ['Photoshop', 'Photoshop.exe']]) {
  const btn = element('button', 'button', label);
  btn.type = 'button';
  btn.addEventListener('click', () => {
    byId('app-rule-exe').value = exe;
    byId('app-rule-label').value = label;
  });
  byId('app-rule-presets').append(btn);
}
byId('app-rule-form').addEventListener('submit', event => {
  event.preventDefault();
  byId('app-rule-error').textContent = '';
  send('saveAppRule', {
    rule: {
      match: byId('app-rule-exe').value,
      label: byId('app-rule-label').value,
      familyId: byId('app-rule-theme').value,
      enabled: true
    }
  });
});
byId('store-back').addEventListener('click', returnHome);
byId('store-import').addEventListener('click', openImportPicker);
byId('store-refresh').addEventListener('click', () => send('refreshStoreCatalog'));
byId('store-check-updates').addEventListener('click', () => send('checkStoreUpdates'));
byId('store-filter-updates').addEventListener('click', () => {
  byId('store-state-filter').value = 'updates';
  renderStore();
});
byId('store-downloads-toggle').addEventListener('click', event => {
  const panel = byId('store-downloads-panel');
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
});
byId('store-downloads-clear').addEventListener('click', () => send('clearStoreDownloads'));
byId('store-search').addEventListener('input', renderStore);
byId('store-wishlist-filter').addEventListener('click', event => {
  const btn = event.currentTarget;
  btn.setAttribute('aria-pressed', btn.getAttribute('aria-pressed') !== 'true');
  renderStore();
});
byId('store-category-filter').addEventListener('change', renderStore);
byId('store-state-filter').addEventListener('change', renderStore);
byId('store-clear-filter').addEventListener('click', () => {
  byId('store-search').value = '';
  byId('store-category-filter').value = '';
  byId('store-state-filter').value = 'all';
  byId('store-wishlist-filter').setAttribute('aria-pressed', 'false');
  renderStore();
  byId('store-search').focus();
});
byId('store-search-github').addEventListener('click', () => send('searchSkinGitHub', { query: byId('store-search').value }));
byId('store-detail-back').addEventListener('click', returnToStore);
byId('store-detail-wishlist').addEventListener('click', () => {
  if (selectedStoreId) send('toggleStoreWishlist', { id: selectedStoreId });
});
byId('store-detail-check-update').addEventListener('click', () => {
  if (selectedStoreId) send('checkStoreUpdates', { id: selectedStoreId });
});
byId('store-detail-source').addEventListener('click', () => {
  if (selectedStoreId) send('openSkinRelease', { id: selectedStoreId });
});
byId('store-detail-primary').addEventListener('click', () => {
  const entry = selectedStoreEntry();
  if (!entry) return;
  const update = storeState.updates?.[entry.id];
  const installed = storeState.installed?.[entry.id];
  const dl = storeDownloads.get(entry.id);
  if (update) send('downloadStoreSkin', { id: entry.id, update: true });
  else if (installed) openInstalledStoreTheme(entry.id);
  else if (dl?.phase === 'error' || dl?.phase === 'cancelled') send('retryStoreDownload', { id: entry.id });
  else send('downloadStoreSkin', { id: entry.id });
});
byId('store-detail-cancel').addEventListener('click', () => {
  if (selectedStoreId) send('cancelStoreDownload', { id: selectedStoreId });
});
byId('store-detail-retry').addEventListener('click', () => {
  if (selectedStoreId) send('retryStoreDownload', { id: selectedStoreId });
});
for (const button of document.querySelectorAll('[data-store-bg]')) button.addEventListener('click', () => {
  byId('store-detail-roles').dataset.background = button.dataset.storeBg;
  for (const other of document.querySelectorAll('[data-store-bg]')) other.setAttribute('aria-pressed', other === button);
});
function readStoreSubmissionForm() {
  const name = byId('submit-name').value.trim();
  const repository = byId('submit-repo').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const license = byId('submit-license').value.trim();
  const categories = byId('submit-categories').value.trim();
  const summary = byId('submit-summary').value.trim();
  if (!name) throw new Error('请填写皮肤名称。');
  if (!/^[a-z0-9][a-z0-9._-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}$/i.test(repository) || repository.includes('..')) {
    throw new Error('请填写有效的 GitHub 仓库（格式：owner/repo）。');
  }
  if (!license) throw new Error('请填写授权协议。');
  if (!summary) throw new Error('请填写皮肤简介。');
  return { name, repository, license, categories, summary };
}
byId('store-submit-open').addEventListener('click', () => {
  byId('store-submit-error').textContent = '';
  byId('store-submit-dialog').showModal();
  byId('submit-name').focus();
});
byId('store-submit-cancel').addEventListener('click', () => byId('store-submit-dialog').close());
byId('store-submit-copy').addEventListener('click', async () => {
  try {
    const data = readStoreSubmissionForm();
    byId('store-submit-error').textContent = '';
    const slug = data.repository.split('/')[1].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'custom-skin';
    const jsonText = JSON.stringify({
      id: slug,
      name: data.name,
      author: data.repository.split('/')[0],
      repository: data.repository,
      license: data.license,
      summary: data.summary,
      categories: data.categories.split(/[,，、\s]+/).filter(Boolean).slice(0, 6),
      version: 'v1.0.0',
      folder: '',
      filenameTemplate: '<release-asset>.zip'
    }, null, 2);
    await navigator.clipboard.writeText(jsonText);
    showNotice('已复制目录 JSON 草稿到剪贴板。');
  } catch (error) {
    byId('store-submit-error').textContent = error.message || '复制失败。';
  }
});
byId('store-submit-form').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const submission = readStoreSubmissionForm();
    byId('store-submit-error').textContent = '';
    send('openStoreSubmit', { submission });
    byId('store-submit-dialog').close();
  } catch (error) {
    byId('store-submit-error').textContent = error.message;
  }
});
byId('picker-up').addEventListener('click', () => browseImport({ up: true }));
byId('picker-submit').addEventListener('click', () => sendImportSelection());
function cancelImportPicker() {
  send('closeImportPicker', { key: importView?.key });
  importView = null;
  byId('import-picker').close();
}
byId('picker-cancel').addEventListener('click', cancelImportPicker);
byId('import-picker').addEventListener('cancel', event => {
  event.preventDefault();
  cancelImportPicker();
});
byId('nav-settings').addEventListener('click', () => {
  clearPeek();
  byId('settings-dialog').showModal();
  renderPool();
  send('refreshAvailability');
  byId('settings-dialog').querySelector('.settings-body').scrollTop = 0;
  byId('theme-mode').focus({ preventScroll: true });
  send('desktopState');
});
byId('scan-windows-schemes').addEventListener('click', () => {
  scanInSettings = true;
  updateWindowsScanButton();
  byId('windows-scan-status').textContent = '正在扫描 Windows 已登记的指针方案…';
  send('scanWindowsSchemes');
});
byId('windows-import-list').addEventListener('change', event => {
  byId('windows-import-submit').disabled = !event.currentTarget.querySelector('input:checked');
});
byId('windows-import-dialog').addEventListener('close', event => {
  if (!shownWindowsImport) return;
  const key = shownWindowsImport.key;
  const ids = [...byId('windows-import-list').querySelectorAll('input:checked')].map(node => Number(node.value));
  shownWindowsImport = null;
  if (event.target.returnValue === 'import' && ids.length > 0) send('importWindowsSchemes', { key, ids });
  else send('dismissWindowsScan', { key });
});
document.addEventListener('close', () => queueMicrotask(showWindowsImport), true);
byId('pool-mode').addEventListener('change', event => {
  send('saveDesktopSettings', { settings: { selectedPool: event.target.value === 'selected' } });
});
for (const [id, setting] of [['shortcuts-enabled', 'shortcutsEnabled'], ['random-enabled', 'randomEnabled'], ['launch-at-login', 'launchAtLogin'], ['auto-update', 'autoUpdate']]) {
  byId(id).addEventListener('change', event => send('saveDesktopSettings', { settings: { [setting]: event.target.checked } }));
}
byId('random-minutes').addEventListener('change', event => {
  if (event.target.reportValidity()) send('saveDesktopSettings', { settings: { randomMinutes: event.target.valueAsNumber } });
});
byId('random-now').addEventListener('click', () => send('randomNow'));
byId('check-updates').addEventListener('click', () => send('checkUpdates'));
byId('restart-update').addEventListener('click', () => send('restartUpdate'));
for (const id of ['example', 'empty-example']) byId(id).addEventListener('click', () => send('example'));
byId('apply').addEventListener('click', applyChanges);
byId('edit-mapping').addEventListener('click', () => send('editMap'));
function setSizeDraft(value) {
  if (value === savedSize()) sizeDrafts.delete(model.selected);
  else sizeDrafts.set(model.selected, value);
  send('dirtySize', { dirty: sizeDrafts.has(model.selected) });
  updateHeader();
}
byId('size').addEventListener('input', event => setSizeDraft(event.target.valueAsNumber));
byId('follow-size').addEventListener('change', event => setSizeDraft(event.target.checked ? 0 : model.size));
byId('auto-animate').addEventListener('change', updateRoles);
byId('back').addEventListener('click', () => requestLeave('home'));
byId('leave-dialog').addEventListener('close', event => {
  const target = leaveTarget;
  if (event.target.returnValue === 'apply') {
    leaveAfterApply = true;
    if (mapping?.single && mapping.asset === mapping.roles[0].asset) {
      send('mappingCancel', { key: mapping.key });
    } else if (mapping) submitMapping();
    else applyChanges();
  } else if (event.target.returnValue === 'discard') {
    if (mapping) {
      send('mappingCancel', { key: mapping.key });
      byId(mapping.single ? 'role-edit-dialog' : 'mapping-dialog').close();
      mapping = null;
      clearTimeout(rolePreviewTimer);
    }
    mappingDraft = null;
    sizeDrafts.delete(model.selected);
    send('mappingDiscard');
    finishLeave(target);
  } else {
    if (target === 'close') send('cancelQuit');
    leaveTarget = null;
  }
});
byId('mapping-form').addEventListener('submit', event => { event.preventDefault(); submitMapping(); });
byId('mapping-cancel').addEventListener('click', () => { if (mapping && !mapping.uploading) send('mappingCancel', { key: mapping.key }); });
byId('mapping-dialog').addEventListener('cancel', event => { event.preventDefault(); byId('mapping-cancel').click(); });
byId('role-edit-close').addEventListener('click', () => { if (mapping && !mapping.uploading) send('mappingCancel', { key: mapping.key }); });
byId('role-edit-dialog').addEventListener('cancel', event => { event.preventDefault(); byId('role-edit-close').click(); });
byId('role-edit-save').addEventListener('click', submitMapping);
function pickMappingFile() {
  if (!mapping || mapping.uploading) return;
  if (mapping.single) byId('role-edit-message').textContent = '';
  setMappingBusy(true);
  send('mappingUpload', { key: mapping.key });
}
byId('mapping-upload').addEventListener('click', pickMappingFile);
byId('role-replace').addEventListener('click', pickMappingFile);
byId('role-reset-dialog').addEventListener('close', event => {
  if (!roleToReset) return;
  const role = roleToReset;
  roleToReset = null;
  if (event.target.returnValue === 'restore') send('resetRole', { role });
  else focusRoleAction(role);
});
for (const button of document.querySelectorAll('[data-peek-count]')) {
  button.setAttribute('aria-pressed', Number(button.dataset.peekCount) === peekCount);
  button.addEventListener('click', () => {
    peekCount = Number(button.dataset.peekCount);
    localStorage.setItem('peek-count', String(peekCount));
    for (const option of document.querySelectorAll('[data-peek-count]')) option.setAttribute('aria-pressed', option === button);
    clearPeek();
  });
}
byId('trash').addEventListener('click', () => send('trash'));
byId('trash').addEventListener('click', () => { byId('system-menu').open = false; });
byId('rename-dialog').addEventListener('close', event => {
  if (event.target.returnValue === 'save' && managedTheme) send('rename', { theme: managedTheme, name: byId('rename-name').value });
  managedTheme = null;
});
byId('delete-dialog').addEventListener('close', event => {
  if (event.target.returnValue === 'delete' && managedTheme) send('deleteTheme', { theme: managedTheme });
  managedTheme = null;
});
byId('progress-dialog').addEventListener('cancel', event => event.preventDefault());
byId('cancel').addEventListener('click', () => send('cancel'));
byId('result-undo').addEventListener('click', () => send('system', { action: 'Undo' }));
for (const button of document.querySelectorAll('[data-system]')) button.addEventListener('click', () => {
  byId('system-menu').open = false;
  if (button.dataset.system === 'Reset') {
    const dialog = byId('confirm-reset');
    dialog.returnValue = '';
    dialog.showModal();
  }
  else send('system', { action: button.dataset.system });
});
byId('confirm-reset').addEventListener('close', event => {
  if (event.target.returnValue === 'reset') send('system', { action: 'Reset' });
});
for (const button of document.querySelectorAll('[data-filter]')) button.addEventListener('click', () => {
  model.filter = button.dataset.filter;
  for (const other of document.querySelectorAll('[data-filter]')) other.setAttribute('aria-pressed', other === button);
  updateRoles();
});
for (const button of document.querySelectorAll('[data-bg]')) button.addEventListener('click', () => {
  grid.dataset.background = button.dataset.bg;
  for (const other of document.querySelectorAll('[data-bg]')) other.setAttribute('aria-pressed', other === button);
});
for (const eventName of ['pointerenter', 'focusin']) byId('notice').addEventListener(eventName, () => clearTimeout(toastTimer));
for (const eventName of ['pointerleave', 'focusout']) byId('notice').addEventListener(eventName, () => queueMicrotask(armToast));
const dismissOutside = target => {
  for (const menu of document.querySelectorAll('.system-menu[open]')) if (!menu.contains(target)) menu.open = false;
};
document.addEventListener('pointerdown', event => dismissOutside(event.target), true);
document.addEventListener('focusin', event => dismissOutside(event.target));
window.addEventListener('blur', () => { stopHover(); stopAutomatic(); clearPeek(); dismissOutside(null); });
let lastDpi = dpiScale();
window.addEventListener('resize', () => {
  positionPeek();
  const dpi = dpiScale();
  if (dpi === lastDpi) return;
  lastDpi = dpi;
  if (model.view === 'detail') updateRoles(); else updateLibrary();
});
window.addEventListener('focus', () => { if (model.view === 'detail' && byId('auto-animate').checked) updateRoles(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stopHover(); stopAutomatic(); clearPeek(); }
  else if (byId('auto-animate').checked) updateRoles();
});
byId('workspace').addEventListener('scroll', () => { stopHover(); positionPeek(); }, { passive: true });
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o' && !model.busy && !mapping && !hasDraft()) {
    if (!document.querySelector('dialog:modal')) {
      event.preventDefault();
      if (model.view !== 'home') returnHome();
      openImportPicker();
    }
    return;
  }
  if (event.key !== 'Escape') return;
  stopHover();
  clearPeek();
  const menu = document.querySelector('.system-menu[open]');
  if (menu) { menu.open = false; menu.querySelector('summary').focus(); }
});
document.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); });
document.addEventListener('drop', event => {
  event.preventDefault();
  if (mapping && !mapping.uploading && bridge?.postMessageWithAdditionalObjects && event.dataTransfer.files.length) {
    const row = event.target.closest('.mapping-row');
    if (row) mapping.uploadRow = row.querySelector('select');
    setMappingBusy(true);
    bridge.postMessageWithAdditionalObjects({ command: 'mappingDrop', key: mapping.key }, [...event.dataTransfer.files].slice(0, 513));
    return;
  }
  if (!model.busy && bridge && !document.querySelector('dialog:modal') && event.dataTransfer.files.length) {
    if (bridge.postMessageWithAdditionalObjects) bridge.postMessageWithAdditionalObjects({ command: 'drop' }, [...event.dataTransfer.files]);
    else showNotice('请点击「导入皮肤」或「导入文件夹」。');
  }
});
updateHeader();
const launchMascot = byId('startup-overlay').querySelector('img');
launchMascot.decode().catch(() => {}).then(() => send('ready'));
