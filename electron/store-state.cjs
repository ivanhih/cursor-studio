'use strict';

const fs = require('node:fs');
const path = require('node:path');

function parseVersionNumbers(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = /^([a-z-]*?)v?(\d+(?:\.\d+)*)$/i.exec(trimmed);
  if (!match) return null;
  return { prefix: match[1].toLowerCase(), parts: match[2].split('.').map(Number) };
}

function isNewerVersion(installedVersion, candidateVersion) {
  if (typeof installedVersion !== 'string' || typeof candidateVersion !== 'string') return false;
  const current = installedVersion.trim();
  const next = candidateVersion.trim();
  if (!current || !next || current === '仓库版' || next === '仓库版') return false;
  if (current.toLowerCase() === next.toLowerCase()) return false;
  const a = parseVersionNumbers(current);
  const b = parseVersionNumbers(next);
  if (a && b && a.prefix === b.prefix) {
    const length = Math.max(a.parts.length, b.parts.length);
    for (let i = 0; i < length; i++) {
      const left = a.parts[i] || 0;
      const right = b.parts[i] || 0;
      if (left !== right) return right > left;
    }
    return false;
  }
  return true;
}

class StoreStateManager {
  constructor(file) {
    this.file = file;
    this.state = { installed: {}, wishlist: [], latestVersions: {} };
    this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const installed = {};
      if (parsed?.installed && typeof parsed.installed === 'object') {
        for (const [id, info] of Object.entries(parsed.installed)) {
          if (typeof id === 'string' && info && typeof info === 'object' && typeof info.themeId === 'string') {
            installed[id] = {
              themeId: info.themeId,
              familyId: typeof info.familyId === 'string' ? info.familyId : '',
              version: typeof info.version === 'string' ? info.version : '',
              installedAt: typeof info.installedAt === 'string' ? info.installedAt : ''
            };
          }
        }
      }
      const wishlist = Array.isArray(parsed?.wishlist)
        ? [...new Set(parsed.wishlist.filter(id => typeof id === 'string' && id.length <= 64))]
        : [];
      const latestVersions = {};
      if (parsed?.latestVersions && typeof parsed.latestVersions === 'object') {
        for (const [id, info] of Object.entries(parsed.latestVersions)) {
          if (typeof id === 'string' && info && typeof info === 'object' && typeof info.version === 'string') {
            latestVersions[id] = {
              version: info.version,
              checkedAt: typeof info.checkedAt === 'string' ? info.checkedAt : ''
            };
          }
        }
      }
      this.state = { installed, wishlist, latestVersions };
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) {
        this.state = { installed: {}, wishlist: [], latestVersions: {} };
        return;
      }
      throw error;
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    fs.renameSync(temp, this.file);
  }

  toggleWishlist(storeId) {
    if (typeof storeId !== 'string' || !storeId) return false;
    const index = this.state.wishlist.indexOf(storeId);
    let added = false;
    if (index >= 0) this.state.wishlist.splice(index, 1);
    else { this.state.wishlist.push(storeId); added = true; }
    this.save();
    return added;
  }

  recordInstalled(storeId, { themeId, familyId = '', version = '' }) {
    if (typeof storeId !== 'string' || !storeId || typeof themeId !== 'string' || !themeId) return;
    this.state.installed[storeId] = {
      themeId,
      familyId: familyId || '',
      version: version || '',
      installedAt: new Date().toISOString()
    };
    this.save();
  }

  recordLatestVersion(storeId, version, checkedAt = new Date().toISOString()) {
    if (typeof storeId !== 'string' || !storeId || typeof version !== 'string' || !version) return;
    this.state.latestVersions[storeId] = { version, checkedAt };
    this.save();
  }

  reconcileInstalled(activeThemes = null) {
    if (!Array.isArray(activeThemes)) return { ...this.state.installed };
    const byId = new Map();
    const byFamily = new Map();
    for (const theme of activeThemes) {
      if (theme?.id) byId.set(theme.id, theme);
      if (theme?.family) byFamily.set(theme.family, theme);
    }
    const active = {};
    for (const [storeId, info] of Object.entries(this.state.installed)) {
      const matched = (info.familyId && byFamily.get(info.familyId)) || byId.get(info.themeId);
      if (matched) {
        active[storeId] = {
          ...info,
          themeId: matched.id,
          familyId: matched.family || info.familyId
        };
      }
    }
    return active;
  }

  snapshot(catalogEntries = [], activeThemes = null) {
    const installed = this.reconcileInstalled(activeThemes);
    const updates = {};
    for (const entry of catalogEntries) {
      const record = installed[entry.id];
      if (!record) continue;
      const checked = this.state.latestVersions[entry.id]?.version || '';
      const candidate = checked || entry.version || '';
      if (isNewerVersion(record.version, candidate)) {
        updates[entry.id] = {
          current: record.version,
          latest: candidate,
          checkedAt: this.state.latestVersions[entry.id]?.checkedAt || ''
        };
      }
    }
    return {
      installed,
      wishlist: [...this.state.wishlist],
      latestVersions: { ...this.state.latestVersions },
      updates
    };
  }
}

module.exports = { StoreStateManager, isNewerVersion };
