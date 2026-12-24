'use strict';

const fs = require('node:fs');
const path = require('node:path');

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  if (!id || !name) return null;
  const family = typeof entry.family === 'string' && entry.family.trim() ? entry.family.trim() : id;
  const usedAt = typeof entry.usedAt === 'string' && entry.usedAt.trim()
    ? entry.usedAt.trim()
    : new Date().toISOString();
  return { id, family, name, usedAt };
}

class HistoryManager {
  constructor(file, maxItems = 15) {
    this.file = file;
    this.maxItems = Number.isInteger(maxItems) && maxItems > 0 ? maxItems : 15;
    this.items = this.#load();
  }

  #load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const raw = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : []);
      const seen = new Set();
      const items = [];
      for (const entry of raw) {
        const normalized = normalizeEntry(entry);
        if (!normalized) continue;
        const key = normalized.family || normalized.id;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(normalized);
        if (items.length >= this.maxItems) break;
      }
      return items;
    }
    catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return [];
      throw error;
    }
  }

  #save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.items, null, 2) + '\n', 'utf8');
    fs.renameSync(temp, this.file);
  }

  record(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!id || !name) return null;
    const family = typeof entry.family === 'string' && entry.family.trim() ? entry.family.trim() : id;
    const key = family || id;
    const item = { id, family, name, usedAt: new Date().toISOString() };

    this.items = [
      item,
      ...this.items.filter(existing => (existing.family || existing.id) !== key && existing.id !== id)
    ].slice(0, this.maxItems);

    this.#save();
    return { ...item };
  }

  list(activeThemes = null) {
    if (!Array.isArray(activeThemes)) {
      return this.items.map(item => ({ ...item }));
    }

    const byFamily = new Map();
    const byId = new Map();
    for (const theme of activeThemes) {
      if (!theme || typeof theme !== 'object') continue;
      if (typeof theme.family === 'string' && theme.family.trim()) byFamily.set(theme.family.trim(), theme);
      if (typeof theme.id === 'string' && theme.id.trim()) byId.set(theme.id.trim(), theme);
    }

    const reconciled = [];
    const seen = new Set();
    for (const item of this.items) {
      const match =
        (item.family && byFamily.get(item.family)) ||
        byId.get(item.id) ||
        (item.family && byId.get(item.family)) ||
        byFamily.get(item.id);
      if (!match) continue;

      const id = typeof match.id === 'string' && match.id.trim() ? match.id.trim() : item.id;
      const family = typeof match.family === 'string' && match.family.trim()
        ? match.family.trim()
        : (item.family || id);
      const name = typeof match.name === 'string' && match.name.trim() ? match.name.trim() : item.name;
      const key = family || id;
      if (seen.has(key)) continue;
      seen.add(key);

      reconciled.push({ id, family, name, usedAt: item.usedAt });
    }
    return reconciled;
  }

  clear() {
    this.items = [];
    this.#save();
    return [];
  }
}

module.exports = { HistoryManager };
