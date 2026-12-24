'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { downloadGitHubAsset } = require('./updates.cjs');
const communitySkins = require('./community-skins.cjs');

const raw = 'https://raw.githubusercontent.com/';
const github = 'https://github.com/';
const CATALOG_REPO = 'ivanhih/cursor-studio-catalog';
const CATALOG_URL = raw + CATALOG_REPO + '/main/catalog.json';
const maximum = 100 * 1024 * 1024;
const maximumCatalogBytes = 2 * 1024 * 1024;
const releaseTag = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const slugPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const repoPattern = /^[a-z0-9][a-z0-9._-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}$/i;
const cursorFilePattern = /^[^\\/:*?"<>|\x00-\x1f]{1,120}\.(cur|ani)$/i;

const ROLE_DEFINITIONS = Object.freeze([
  { id: 'Arrow', label: '普通选择' },
  { id: 'Help', label: '帮助选择' },
  { id: 'AppStarting', label: '后台工作' },
  { id: 'Wait', label: '忙碌' },
  { id: 'Crosshair', label: '精确选择' },
  { id: 'IBeam', label: '文本选择' },
  { id: 'NWPen', label: '手写' },
  { id: 'No', label: '不可用' },
  { id: 'SizeNS', label: '垂直调整' },
  { id: 'SizeWE', label: '水平调整' },
  { id: 'SizeNWSE', label: '左上／右下调整' },
  { id: 'SizeNESW', label: '右上／左下调整' },
  { id: 'SizeAll', label: '移动' },
  { id: 'UpArrow', label: '备用选择' },
  { id: 'Hand', label: '链接选择' }
]);

const bibataSvgBase = raw + 'ful1e5/Bibata_Cursor/v2.0.7/svg/groups/';
const bibataRoles = [
  'modern/left_ptr', 'modern/question_arrow', 'modern/left_ptr_watch', 'shared/wait',
  'shared/crosshair', 'shared/xterm', 'shared/pencil', 'shared/crossed_circle',
  'shared/sb_v_double_arrow', 'shared/sb_h_double_arrow', 'shared/bd_double_arrow',
  'shared/fd_double_arrow', 'shared/move', 'modern/center_ptr', 'hand/hand2'
];

const materialBase = raw + 'SakibShahariar/material-bibata-cursor/v1.6.0/docs/baselines/Peach-Light/';
const materialRoles = [
  'left_ptr', 'question_arrow', 'left_ptr_watch', 'wait', 'crosshair', 'xterm',
  'pencil', 'crossed_circle', 'sb_v_double_arrow', 'sb_h_double_arrow',
  'bd_double_arrow', 'fd_double_arrow', 'move', 'sb_up_arrow', 'hand2'
];

const builtinCatalog = [
  {
    id: 'bibata',
    name: 'Bibata Modern Classic',
    author: 'ful1e5',
    version: 'v2.0.7',
    repository: 'ful1e5/Bibata_Cursor',
    license: 'GPL-3.0',
    summary: '黑底白边的圆角指针 · Regular 尺寸',
    categories: ['简约', '深色', '动态'],
    preview: ['modern/left_ptr', 'hand/hand2', 'shared/xterm'].map(role => bibataSvgBase + role + '.svg'),
    rolePreviews: bibataRoles.map(role => bibataSvgBase + role + '.svg'),
    filenameTemplate: 'Bibata-Modern-Classic-Windows.zip',
    assetPrefix: 'Bibata-Modern-Classic-Windows',
    assetSuffix: '.zip',
    folder: 'Bibata-Modern-Classic-Regular-Windows',
    files: 'Pointer.cur Help.cur Work.ani Busy.ani Cross.cur Text.cur Handwriting.cur Unavailable.cur Vert.cur Horz.cur Dgn1.cur Dgn2.cur Move.cur Alternate.cur Link.cur'.split(' '),
    keywords: '简约 黑白 深色 经典 minimal dark classic'
  },
  {
    id: 'material-bibata',
    name: 'Material Bibata Peach Light',
    author: 'SakibShahariar',
    version: 'v1.6.0',
    repository: 'SakibShahariar/material-bibata-cursor',
    license: 'GPL-3.0-or-later',
    summary: 'Material Design 的浅桃色配色',
    categories: ['简约', '彩色', '浅色', '动态'],
    preview: ['left_ptr', 'bd_double_arrow', 'xterm'].map(role => materialBase + role + '/96.png'),
    rolePreviews: materialRoles.map(role => materialBase + role + '/96.png'),
    filenameTemplate: 'bibata-material-light-{tag}-win.zip',
    assetPrefix: 'bibata-material-light-',
    assetSuffix: '-win.zip',
    folder: 'Bibata-Material-Peach-Light',
    files: 'left_ptr.cur question_arrow.cur left_ptr_watch.ani wait.ani crosshair.cur xterm.cur pencil.cur crossed_circle.cur sb_v_double_arrow.cur sb_h_double_arrow.cur bd_double_arrow.cur fd_double_arrow.cur move.cur sb_up_arrow.cur hand2.cur'.split(' '),
    keywords: '彩色 马卡龙 粉色 桃色 浅色 pastel pink peach light'
  },
  {
    id: 'cthulhu',
    name: 'Cthulhu Cursor',
    author: 'CYoJkoY',
    version: 'v1.0.0',
    repository: 'CYoJkoY/CthulhuCursor',
    license: 'CC BY 4.0',
    summary: '克苏鲁主题，忙碌和后台工作的指针带动画。',
    categories: ['奇幻', '动态'],
    preview: ['1.png', '3.gif', '4.gif'].map(file => raw + 'CYoJkoY/CthulhuCursor/main/' + file),
    rolePreviews: [
      raw + 'CYoJkoY/CthulhuCursor/main/1.png', null,
      raw + 'CYoJkoY/CthulhuCursor/main/3.gif', raw + 'CYoJkoY/CthulhuCursor/main/4.gif',
      null, null, null, null, null, null, null, null, null, null, null
    ],
    filenameTemplate: 'CthulhuCursor.zip',
    assetPrefix: 'CthulhuCursor',
    assetSuffix: '.zip',
    folder: 'CthulhuCursor',
    files: 'Normal.cur Help.cur Working.ani Busy.ani Precision.cur Text.cur Handwriting.cur Unavailable.cur Vertical.cur Horizontal.cur Diagonal1.cur Diagonal2.cur Move.cur Alternate.cur Link.cur'.split(' '),
    keywords: '克苏鲁 奇幻 动画 动态 触手 fantasy animated'
  },
  ...communitySkins
].map(normalizeBuiltinEntry);

function normalizeBuiltinEntry(entry) {
  const animated = Array.isArray(entry.files) && entry.files.some(file => typeof file === 'string' && file.toLowerCase().endsWith('.ani'));
  const categories = Array.isArray(entry.categories) ? [...entry.categories] : [];
  if (animated && !categories.includes('动态')) categories.push('动态');
  return {
    ...entry,
    author: entry.author || entry.repository.split('/')[0],
    version: entry.version || (entry.archivePath ? '仓库版' : ''),
    categories,
    animated,
    rolePreviews: Array.isArray(entry.rolePreviews) && entry.rolePreviews.length === 15
      ? entry.rolePreviews
      : Array(15).fill(null)
  };
}

function isSafeRawUrl(value) {
  if (typeof value !== 'string' || !value.startsWith(raw) || value.length > 512) return false;
  try {
    const parsed = new URL(value);
    if (parsed.origin !== 'https://raw.githubusercontent.com' || parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    if (parsed.pathname.includes('..')) return false;
    return /\.(png|svg|gif|webp|cur|ani)$/i.test(parsed.pathname);
  } catch { return false; }
}

function isSafeRelativeFolder(value) {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > 160) return false;
  if (value.startsWith('/') || value.startsWith('\\') || value.includes(':') || value.includes('\0')) return false;
  return value.split(/[\\/]/).every(segment => segment !== '' && segment !== '.' && segment !== '..');
}

function isSafeArchivePath(value) {
  if (typeof value !== 'string' || !value || value.length > 240) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes(':') || value.includes('\0')) return false;
  const parts = value.split('/');
  return parts.length >= 2 && parts.every(part => part && part !== '.' && part !== '..') && value.toLowerCase().endsWith('.zip');
}

function isSafeFilenameTemplate(value) {
  if (typeof value !== 'string' || !value || value.length > 180) return false;
  if (/[\\/:*?"<>|\x00-\x1f]/.test(value.replace(/\{tag(?::strip:[a-z0-9._-]+)?\}/gi, 'TAG'))) return false;
  return value.toLowerCase().endsWith('.zip') && !value.includes('..');
}

function validateCatalogEntry(item) {
  if (!item || typeof item !== 'object') return null;
  if (typeof item.id !== 'string' || !slugPattern.test(item.id)) return null;
  if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 100) return null;
  if (typeof item.repository !== 'string' || !repoPattern.test(item.repository) || item.repository.includes('..')) return null;
  if (typeof item.license !== 'string' || !item.license.trim() || item.license.length > 80) return null;
  if (typeof item.summary !== 'string' || !item.summary.trim() || item.summary.length > 300) return null;
  if (!Array.isArray(item.files) || item.files.length !== 15 ||
      !item.files.every(file => typeof file === 'string' && cursorFilePattern.test(file) && !file.includes('..'))) return null;
  const folder = typeof item.folder === 'string' ? item.folder : '';
  if (!isSafeRelativeFolder(folder)) return null;
  if (!Array.isArray(item.preview) || item.preview.length < 1 || item.preview.length > 4 || !item.preview.every(isSafeRawUrl)) return null;

  let rolePreviews = Array(15).fill(null);
  if (Array.isArray(item.rolePreviews) && item.rolePreviews.length === 15) {
    rolePreviews = item.rolePreviews.map(url => (url === null || url === '' ? null : isSafeRawUrl(url) ? url : null));
  }

  let archivePath;
  let filenameTemplate;
  if (item.archivePath != null && item.archivePath !== '') {
    if (!isSafeArchivePath(item.archivePath)) return null;
    archivePath = item.archivePath;
  } else {
    if (!isSafeFilenameTemplate(item.filenameTemplate)) return null;
    filenameTemplate = item.filenameTemplate;
  }

  const animated = item.files.some(file => file.toLowerCase().endsWith('.ani'));
  const rawCategories = Array.isArray(item.categories) ? item.categories : [];
  const categories = [];
  for (const cat of rawCategories) {
    if (typeof cat !== 'string') continue;
    const clean = cat.trim().slice(0, 16);
    if (clean && !categories.includes(clean) && categories.length < 8) categories.push(clean);
  }
  if (animated && !categories.includes('动态') && categories.length < 8) categories.push('动态');

  const author = typeof item.author === 'string' && item.author.trim() ? item.author.trim().slice(0, 60) : item.repository.split('/')[0];
  const version = typeof item.version === 'string' ? item.version.trim().slice(0, 40) : (archivePath ? '仓库版' : '');
  const keywords = typeof item.keywords === 'string' ? item.keywords.trim().slice(0, 240) : '';
  const assetPrefix = typeof item.assetPrefix === 'string' && item.assetPrefix.length <= 120 ? item.assetPrefix : undefined;
  const assetSuffix = typeof item.assetSuffix === 'string' && item.assetSuffix.length <= 40 ? item.assetSuffix : undefined;

  return {
    id: item.id,
    name: item.name.trim(),
    author,
    version,
    repository: item.repository,
    license: item.license.trim(),
    summary: item.summary.trim(),
    categories,
    animated,
    keywords,
    folder,
    files: [...item.files],
    preview: [...item.preview],
    rolePreviews,
    ...(archivePath ? { archivePath } : { filenameTemplate }),
    ...(assetPrefix ? { assetPrefix } : {}),
    ...(assetSuffix ? { assetSuffix } : {})
  };
}

function validateCatalogPayload(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.entries)) {
    throw new Error('在线目录格式无效。');
  }
  const seen = new Set();
  const valid = [];
  for (const item of payload.entries) {
    const entry = validateCatalogEntry(item);
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id);
      valid.push(entry);
    }
  }
  if (!valid.length) throw new Error('在线目录不包含有效的皮肤条目。');
  return {
    schemaVersion: Number(payload.schemaVersion) || 1,
    updatedAt: typeof payload.updatedAt === 'string' ? payload.updatedAt : new Date().toISOString(),
    entries: valid
  };
}

function resolveFilename(entry, tag) {
  if (typeof entry.filename === 'function') return entry.filename(tag);
  if (typeof entry.filenameTemplate !== 'string') return '';
  let failed = false;
  const resolved = entry.filenameTemplate.replace(/\{tag(?::strip:([a-z0-9._-]+))?\}/gi, (match, prefix) => {
    if (prefix) {
      if (!tag.startsWith(prefix)) { failed = true; return ''; }
      return tag.slice(prefix.length);
    }
    return tag;
  });
  return failed ? '' : resolved;
}

function matchesReleaseAsset(entry, assetName, expectedName) {
  if (typeof assetName !== 'string') return false;
  if (expectedName && assetName.toLowerCase() === expectedName.toLowerCase()) return true;
  if (entry.asset instanceof RegExp) return entry.asset.test(assetName);
  if (entry.assetPrefix && entry.assetSuffix) {
    const lower = assetName.toLowerCase();
    return lower.startsWith(entry.assetPrefix.toLowerCase()) && lower.endsWith(entry.assetSuffix.toLowerCase());
  }
  return false;
}

function extractAniFirstFrame(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'ACON') return null;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(buffer.length, dataStart + chunkSize);
    if (chunkId === 'LIST' && dataStart + 4 <= dataEnd) {
      const listType = buffer.toString('ascii', dataStart, dataStart + 4);
      if (listType === 'fram') {
        let sub = dataStart + 4;
        while (sub + 8 <= dataEnd) {
          const subId = buffer.toString('ascii', sub, sub + 4);
          const subSize = buffer.readUInt32LE(sub + 4);
          const subStart = sub + 8;
          const subEnd = Math.min(dataEnd, subStart + subSize);
          if (subId === 'icon' && subEnd > subStart) {
            return buffer.subarray(subStart, subEnd);
          }
          sub = subStart + subSize + (subSize & 1);
        }
      }
    }
    offset = dataStart + chunkSize + (chunkSize & 1);
  }
  return null;
}

function serializeCatalogEntry(entry) {
  return {
    id: entry.id,
    name: entry.name,
    author: entry.author,
    version: entry.version,
    repository: entry.repository,
    license: entry.license,
    summary: entry.summary,
    categories: entry.categories,
    animated: entry.animated,
    keywords: entry.keywords,
    sourceLabel: entry.archivePath ? '项目页' : '发布页',
    previews: entry.preview.map((url, index) => '/store-preview/' + entry.id + '/' + index),
    roles: ROLE_DEFINITIONS.map((role, index) => {
      const file = entry.files[index] || '';
      const hasPreview = Boolean(entry.rolePreviews?.[index]);
      return {
        id: role.id,
        label: role.label,
        file,
        animated: file.toLowerCase().endsWith('.ani'),
        preview: hasPreview ? '/store-preview/' + entry.id + '/role/' + index : null
      };
    })
  };
}

class StoreCatalogManager {
  constructor({ cacheFile, catalogUrl = CATALOG_URL } = {}) {
    this.cacheFile = cacheFile || null;
    this.catalogUrl = catalogUrl;
    this.entries = builtinCatalog;
    this.meta = { source: 'builtin', updatedAt: '', count: builtinCatalog.length, error: '' };
    this.loadCache();
  }

  loadCache() {
    if (!this.cacheFile) return;
    try {
      const rawText = fs.readFileSync(this.cacheFile, 'utf8');
      const parsed = validateCatalogPayload(JSON.parse(rawText));
      this.entries = parsed.entries;
      this.meta = { source: 'cache', updatedAt: parsed.updatedAt, count: parsed.entries.length, error: '' };
    } catch {
      this.entries = builtinCatalog;
      this.meta = { source: 'builtin', updatedAt: '', count: builtinCatalog.length, error: '' };
    }
  }

  saveCache(payload) {
    if (!this.cacheFile) return;
    fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
    const temp = this.cacheFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    fs.renameSync(temp, this.cacheFile);
  }

  async refresh(fetcher) {
    try {
      const address = new URL(this.catalogUrl);
      if (address.origin !== 'https://raw.githubusercontent.com' || address.username || address.password) {
        throw new Error('在线目录地址不在允许来源内。');
      }
      const response = await fetcher(address.href, {
        headers: { 'User-Agent': 'Cursor-Studio', Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        credentials: 'omit',
        cache: 'no-cache'
      });
      if (response.status === 404) {
        this.meta = { ...this.meta, error: '在线目录仓库尚未发布，当前使用本地目录。' };
        return { ok: false, meta: this.meta, entries: this.publicCatalog() };
      }
      if (!response.ok || !response.body) {
        throw new Error(`无法获取在线目录（${response.status}）。`);
      }
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > maximumCatalogBytes) {
            await reader.cancel();
            throw new Error('在线目录体积超出限制。');
          }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const parsed = validateCatalogPayload(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      this.entries = parsed.entries;
      this.meta = { source: 'remote', updatedAt: parsed.updatedAt, count: parsed.entries.length, error: '' };
      try { this.saveCache(parsed); } catch { /* ignore cache write failure */ }
      return { ok: true, meta: this.meta, entries: this.publicCatalog() };
    } catch (error) {
      this.meta = { ...this.meta, error: error.message || '在线目录刷新失败，继续使用当前目录。' };
      return { ok: false, meta: this.meta, entries: this.publicCatalog() };
    }
  }

  find(id) {
    return this.entries.find(item => item.id === id) || null;
  }

  publicCatalog() {
    return this.entries.map(serializeCatalogEntry);
  }
}

function storeCatalog(entries = builtinCatalog) {
  return entries.map(serializeCatalogEntry);
}

async function storePreview(pathname, fetcher, entries = builtinCatalog) {
  let url = null;
  const roleMatch = /^\/store-preview\/([a-z0-9-]+)\/role\/(\d{1,2})$/.exec(pathname);
  const cardMatch = !roleMatch && /^\/store-preview\/([a-z0-9-]+)\/(\d)$/.exec(pathname);
  if (roleMatch) {
    const index = Number(roleMatch[2]);
    if (index >= 0 && index < 15) {
      url = entries.find(item => item.id === roleMatch[1])?.rolePreviews?.[index] || null;
    }
  } else if (cardMatch) {
    url = entries.find(item => item.id === cardMatch[1])?.preview?.[Number(cardMatch[2])] || null;
  }
  if (!url) return new Response(null, { status: 404 });
  try {
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(10000), credentials: 'omit' });
    if (!response.ok || !response.body) return new Response(null, { status: 404 });
    const lower = url.toLowerCase();
    let type = lower.endsWith('.svg') ? 'image/svg+xml' : lower.endsWith('.gif') ? 'image/gif' :
      lower.endsWith('.cur') || lower.endsWith('.ani') ? 'image/x-icon' :
      lower.endsWith('.webp') ? 'image/webp' : 'image/png';
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2 * 1024 * 1024) { await reader.cancel(); return new Response(null, { status: 413 }); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    let bytes = Buffer.concat(chunks);
    if (lower.endsWith('.ani')) {
      const frame = extractAniFirstFrame(bytes);
      if (!frame) return new Response(null, { status: 415 });
      bytes = frame;
      type = 'image/x-icon';
    } else if (type === 'image/svg+xml') {
      bytes = Buffer.from(bytes.toString('utf8').replace(/#00ff00/gi, '#000000').replace(/#0000ff/gi, '#ffffff'));
    }
    return new Response(bytes, { headers: {
      'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=86400'
    } });
  } catch { return new Response(null, { status: 502 }); }
}

function selectStoreAsset(entry, release) {
  const tag = release?.tag_name;
  if (release?.draft || release?.prerelease || typeof tag !== 'string' || !releaseTag.test(tag))
    throw new Error('作者尚未发布可用的正式版本。');
  const expectedName = resolveFilename(entry, tag);
  const asset = Array.isArray(release.assets) && release.assets.find(item =>
    matchesReleaseAsset(entry, item?.name, expectedName));
  if (!asset) throw new Error('这个版本没有对应的 Windows ZIP。');
  const url = github + entry.repository + '/releases/download/' + tag + '/' + asset.name;
  if (asset.state !== 'uploaded' || asset.browser_download_url !== url || !Number.isSafeInteger(asset.size) ||
      asset.size < 1 || asset.size > maximum ||
      asset.digest != null && !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
    throw new Error('GitHub 发布文件的信息无效。');
  }
  return { url, size: asset.size, hash: asset.digest?.slice(7).toLowerCase(), tag, maximum };
}

function combineSignals(timeoutMs, externalSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeout;
  return AbortSignal.any([timeout, externalSignal]);
}

async function latestReleaseWithoutApi(entry, fetcher, signal) {
  const response = await fetcher(github + entry.repository + '/releases/latest', {
    headers: { 'User-Agent': 'Cursor-Studio' },
    redirect: 'manual', signal: combineSignals(15000, signal), credentials: 'omit', cache: 'no-cache'
  });
  const location = response.headers.get('location');
  if (response.body) await response.body.cancel();
  if (![301, 302, 303, 307, 308].includes(response.status) || !location)
    throw new Error('GitHub 暂时无法提供最新发布，请稍后重试。');
  const redirect = new URL(location, github);
  const prefix = '/' + entry.repository + '/releases/tag/';
  const tag = redirect.pathname.slice(prefix.length);
  if (redirect.origin !== 'https://github.com' || redirect.username || redirect.password ||
      !redirect.pathname.toLowerCase().startsWith(prefix.toLowerCase()) || !releaseTag.test(tag))
    throw new Error('GitHub 的最新发布链接无效。');
  const filename = resolveFilename(entry, tag);
  if (!filename) throw new Error('这个版本没有对应的 Windows ZIP。');
  return { url: github + entry.repository + '/releases/download/' + tag + '/' + filename, tag, maximum };
}

async function resolveStoreRelease(entry, fetcher, signal) {
  if (entry.archivePath) {
    const tag = entry.version || '仓库版';
    const archive = entry.archivePath.split('/').map(encodeURIComponent).join('/');
    return {
      url: raw + entry.repository + '/' + archive,
      additionalOrigin: new URL(raw).origin,
      tag,
      maximum
    };
  }
  const response = await fetcher('https://api.github.com/repos/' + entry.repository + '/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Cursor-Studio' },
    redirect: 'error', signal: combineSignals(15000, signal), credentials: 'omit', cache: 'no-cache'
  });
  if ([403, 429].includes(response.status)) {
    if (response.body) await response.body.cancel();
    return latestReleaseWithoutApi(entry, fetcher, signal);
  }
  if (!response.ok) throw new Error('无法读取 GitHub 最新发布（' + response.status + '）。');
  return selectStoreAsset(entry, await response.json());
}

async function checkStoreSkinLatest(entry, fetcher, signal) {
  if (entry.archivePath) {
    return { tag: entry.version || '仓库版', checkedAt: new Date().toISOString() };
  }
  const asset = await resolveStoreRelease(entry, fetcher, signal);
  return { tag: asset.tag, checkedAt: new Date().toISOString() };
}

async function downloadStoreSkin(entry, destination, progress, fetcher, signal) {
  const asset = await resolveStoreRelease(entry, fetcher, signal);
  await downloadGitHubAsset(asset, destination, (percent, stats) => progress(percent, asset.tag, stats), fetcher, signal);
  return asset.tag;
}

function buildSubmissionJson(input = {}) {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 100) : '';
  const repository = typeof input.repository === 'string' ? input.repository.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '') : '';
  const license = typeof input.license === 'string' ? input.license.trim().slice(0, 80) : '';
  const summary = typeof input.summary === 'string' ? input.summary.trim().slice(0, 300) : '';
  const categories = typeof input.categories === 'string'
    ? input.categories.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 6)
    : [];
  if (!name) throw new Error('请填写皮肤名称。');
  if (!repoPattern.test(repository) || repository.includes('..')) throw new Error('请填写有效的 GitHub 仓库（格式：owner/repo）。');
  if (!license) throw new Error('请填写授权协议（如 MIT、CC BY 4.0）。');
  if (!summary) throw new Error('请填写皮肤简介。');
  const slug = repository.split('/')[1].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'custom-skin';
  return {
    id: slug,
    name,
    author: repository.split('/')[0],
    repository,
    license,
    summary,
    categories,
    version: 'v1.0.0',
    folder: '',
    filenameTemplate: '<release-asset>.zip',
    preview: [`https://raw.githubusercontent.com/${repository}/main/<preview>.png`],
    files: ROLE_DEFINITIONS.map(role => `${role.id}.cur`)
  };
}

function buildSubmissionUrl(input = {}) {
  const template = buildSubmissionJson(input);
  const url = new URL(`https://github.com/${CATALOG_REPO}/issues/new`);
  url.searchParams.set('title', `[皮肤投稿] ${template.name} (${template.repository})`);
  url.searchParams.set('labels', 'skin-submission');
  url.searchParams.set('body', [
    '### 皮肤信息',
    `- **名称**：${template.name}`,
    `- **GitHub 仓库**：https://github.com/${template.repository}`,
    `- **授权协议**：${template.license}`,
    `- **分类**：${template.categories.join('、') || '未指定'}`,
    `- **简介**：${template.summary}`,
    '',
    '### 目录 JSON 草稿',
    '```json',
    JSON.stringify(template, null, 2),
    '```'
  ].join('\n'));
  return url.href;
}

function storeUrl(request, entries = builtinCatalog) {
  if (request.command === 'openSkinRelease') {
    const entry = entries.find(item => item.id === request.id);
    return entry ? new URL(entry.repository + (entry.archivePath ? '' : '/releases/latest'), github).href : null;
  }
  if (request.command === 'searchSkinGitHub') {
    const terms = typeof request.query === 'string' ? request.query.slice(0, 120).trim() : '';
    const url = new URL('https://github.com/search');
    url.searchParams.set('q', ['windows cursor theme', terms].filter(Boolean).join(' '));
    url.searchParams.set('type', 'repositories');
    return url.href;
  }
  if (request.command === 'openStoreSubmit') {
    return buildSubmissionUrl(request.submission);
  }
  return null;
}

module.exports = {
  CATALOG_REPO,
  CATALOG_URL,
  ROLE_DEFINITIONS,
  catalog: builtinCatalog,
  StoreCatalogManager,
  validateCatalogEntry,
  validateCatalogPayload,
  resolveFilename,
  extractAniFirstFrame,
  storeCatalog,
  storePreview,
  storeUrl,
  checkStoreSkinLatest,
  downloadStoreSkin,
  buildSubmissionJson,
  buildSubmissionUrl
};
