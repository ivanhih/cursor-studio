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

function send(command, options = {}) { bridge?.postMessage({ command, ...options }); }

function desktopSettings(state) {
  const { settings, nextRotation, update } = state;
  byId('random-enabled').checked = settings.randomEnabled;
  const duration = byId('random-minutes');
  if (document.activeElement !== duration) duration.value = settings.randomMinutes;
  byId('launch-at-login').checked = settings.launchAtLogin;
  byId('launch-at-login').disabled = !state.canLogin;
  byId('auto-update').checked = settings.autoUpdate;
  byId('auto-update').disabled = !state.mode;
  const next = nextRotation ? new Date(nextRotation).toLocaleTimeString('zh-Hans', { hour: '2-digit', minute: '2-digit' }) : '';
  byId('rotation-status').textContent = state.rotationFeedback ||
    (next ? `预计 ${next} 切换。导入或编辑时会延后。` : '从皮肤库选择不同于当前 Windows 方案的皮肤。');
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
function dpiScale() { return Math.max(75, Math.min(400, Math.round(devicePixelRatio * 100))); }
function previewPixels(cover = false, peek = false) {
  const size = peek ? (peekCount === 1 ? 160 : 80) : cover ? 82 : Math.max(48 * (1 + 0.12 * (draftSize() - 1)), 32 + (draftSize() - 1) * 16);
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
    ['编辑角色映射', () => {
      openDetail(theme);
      send('editMap', { theme: theme.id });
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

function updateLibrary() {
  const query = byId('search').value.trim().toLowerCase();
  const shown = model.themes.filter(theme => theme.name.toLowerCase().includes(query));
  const container = byId('themes');
  const focusedId = document.activeElement?.dataset.theme;
  coverObserver?.disconnect();
  coverObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      coverObserver.unobserve(entry.target);
      const node = entry.target;
      const item = model.themes.find(theme => theme.id === node.dataset.theme);
      if (!item?.cover) continue;
      listenForPreview(item.id, item.cover, false, true).then(asset => {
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
    const wrap = element('article', 'theme-card-wrap');
    wrap.dataset.theme = theme.id;
    wrap.dataset.animated = String(!!theme.peek?.[0]?.animated);
    const button = element('button', 'theme-button' + (theme.id === model.selected ? ' selected' : ''));
    button.type = 'button';
    button.dataset.theme = theme.id;
    button.setAttribute('aria-pressed', theme.id === model.selected);
    button.title = theme.name;
    const icon = element('span', 'theme-icon', '↖');
    icon.setAttribute('aria-hidden', 'true');
    const text = element('span');
    const effective = theme.id === model.active ? ' · 正在使用' : theme.family === model.family ? ' · 有待应用的更新' : '';
    text.append(element('span', 'theme-name', theme.name), element('span', 'theme-meta', `${theme.count}/15 自定义${theme.animated ? ` · ${theme.animated} 动画` : ''}${effective}`));
    button.append(icon, text);
    button.addEventListener('click', () => openDetail(theme));
    wrap.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') schedulePeek(theme, wrap); });
    wrap.addEventListener('pointerleave', schedulePeekClose);
    button.addEventListener('focus', () => schedulePeek(theme, wrap));
    button.addEventListener('blur', schedulePeekClose);
    wrap.append(button, createThemeMenu(theme));
    container.append(wrap);
    const cached = rasterCache.get(previewKey(theme.id, theme.cover, false, true));
    if (cached) {
      const glyph = element('img', 'glyph'), invert = element('img', 'glyph invert');
      icon.replaceChildren(glyph, invert);
      paint(cached, 0, glyph, invert);
    } else coverObserver.observe(button);
    if (theme.id === focusedId) button.focus({ preventScroll: true });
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
  badge.textContent = hasDraft() ? '有未应用的修改' : model.selected && model.selected === model.active ? '正在使用' : selected?.family === model.family ? '已保存，尚未应用' : '正在预览';
  badge.classList.toggle('applied', !!model.selected && model.selected === model.active);
  byId('toolbar').hidden = !selected;
  byId('home-page').hidden = model.view !== 'home';
  byId('detail-page').hidden = model.view !== 'detail' || !selected;
  const actionHost = byId(model.view === 'detail' ? 'detail-actions' : 'home-actions');
  if (byId('system-actions').parentElement !== actionHost) actionHost.prepend(byId('system-actions'));
  byId('apply').disabled = !selected || !model.roles.length || model.busy;
  byId('edit-mapping').disabled = !selected || model.busy;
  byId('apply').firstChild.textContent = model.action === 'Apply' ? '正在应用… ' : '应用到 Windows ';
  byId('global-state').textContent = model.system || '正在读取 Windows 方案';
  for (const id of ['import', 'example', 'empty-example', 'trash']) byId(id).disabled = model.busy;
  for (const button of document.querySelectorAll('[data-theme-action]')) button.disabled = model.busy;
  for (const item of document.querySelectorAll('[data-system]')) item.disabled = model.busy;
  updateSize();
}

function draftSize() { return sizeDrafts.get(model.selected) ?? model.size; }
function requestedPointerSize() { return sizeDrafts.get(model.selected) ?? 0; }
function updateSize() {
  const size = draftSize();
  byId('size').value = size;
  byId('size-value').textContent = size;
  byId('window-size').textContent = model.sizeKnown ? `Windows 当前 ${model.size} 档` : '正在读取 Windows 大小';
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
  model.view = 'home'; updateHeader(); updateRoles(); updateLibrary();
  byId('workspace').scrollTop = 0;
  const previous = [...byId('themes').querySelectorAll('.theme-button')].find(card => card.dataset.theme === model.selected);
  (previous || byId('home-title')).focus({ preventScroll: true });
}

function finishLeave(target) {
  leaveTarget = null;
  leaveAfterApply = false;
  if (target === 'close') send('closeWindow');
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
  const splash = byId('startup-overlay');
  const finish = () => {
    splash.remove();
    byId('workspace').inert = false;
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
  if (result.type === 'model' || result.type === 'selection') {
    if (result.type === 'selection' && requestedTheme && result.selected !== requestedTheme) return;
    requestedTheme = null;
    const reset = model.selected !== result.selected || !model.roles.length || model.view === 'detail' && !grid.childElementCount;
    const { themes, ...selection } = result;
    Object.assign(model, selection);
    if (themes) model.themes = themes;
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
    model.active = result.active; model.family = result.family; model.system = result.system;
    if (result.size >= 1 && result.size <= 15) { model.size = result.size; model.sizeKnown = true; }
    if (model.view === 'home') updateLibrary();
    updateHeader();
  }
  if (result.type === 'busy') {
    model.busy = result.busy; model.action = result.action;
    updateHeader();
  }
  if (result.type === 'mapping') showMapping(result);
  if (result.type === 'desktopSettings') desktopSettings(result);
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
byId('import').addEventListener('click', openImportPicker);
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
byId('settings').addEventListener('click', () => {
  clearPeek();
  byId('settings-dialog').showModal();
  byId('settings-dialog').querySelector('[aria-pressed=true]').focus();
  send('desktopState');
});
for (const [id, setting] of [['random-enabled', 'randomEnabled'], ['launch-at-login', 'launchAtLogin'], ['auto-update', 'autoUpdate']]) {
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
byId('size').addEventListener('input', event => {
  const value = Number(event.target.value);
  if (model.sizeKnown && value === model.size) sizeDrafts.delete(model.selected);
  else sizeDrafts.set(model.selected, value);
  send('dirtySize', { dirty: sizeDrafts.has(model.selected) });
  updateHeader();
});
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
