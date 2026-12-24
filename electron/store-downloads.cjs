'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

class StoreDownloadManager {
  constructor({ directory, downloader, importer, canImport = () => true, onUpdate = () => {}, onInstalled = () => {} }) {
    this.directory = directory;
    this.downloader = downloader;
    this.importer = importer;
    this.canImport = canImport;
    this.onUpdate = onUpdate;
    this.onInstalled = onInstalled;
    this.items = new Map();
    this.queue = [];
    this.active = null;
  }

  get isBusy() {
    return this.active !== null || this.queue.length > 0;
  }

  snapshot() {
    return [...this.items.values()].map(item => ({
      id: item.id,
      name: item.name,
      phase: item.phase,
      progress: item.progress,
      received: item.received,
      total: item.total,
      tag: item.tag,
      message: item.message,
      isUpdate: item.isUpdate,
      themeId: item.themeId || '',
      updatedAt: item.updatedAt
    }));
  }

  emit(item) {
    this.onUpdate({ item: item ? { ...item, entry: undefined, controller: undefined, file: undefined } : null, list: this.snapshot() });
  }

  enqueue(entry, { isUpdate = false } = {}) {
    if (!entry) return false;
    const existing = this.items.get(entry.id);
    if (existing && ['queued', 'checking', 'downloading', 'importing'].includes(existing.phase)) {
      return false;
    }
    const item = {
      id: entry.id,
      name: entry.name,
      entry,
      key: randomUUID().replaceAll('-', ''),
      file: '',
      phase: 'queued',
      progress: 0,
      received: 0,
      total: null,
      tag: '',
      message: '',
      isUpdate: Boolean(isUpdate),
      themeId: '',
      controller: null,
      updatedAt: Date.now()
    };
    this.items.set(entry.id, item);
    this.queue.push(item);
    this.emit(item);
    this.pump();
    return true;
  }

  retry(id, entryResolver) {
    const existing = this.items.get(id);
    const entry = entryResolver ? entryResolver(id) : existing?.entry;
    if (!entry) return false;
    if (existing && ['queued', 'checking', 'downloading', 'importing'].includes(existing.phase)) return false;
    return this.enqueue(entry, { isUpdate: existing?.isUpdate || false });
  }

  cancel(id) {
    const item = this.items.get(id);
    if (!item) return false;
    if (item.phase === 'queued') {
      this.queue = this.queue.filter(queued => queued !== item);
      item.phase = 'cancelled';
      item.message = '已取消下载。';
      item.updatedAt = Date.now();
      this.emit(item);
      return true;
    }
    if (this.active === item && ['checking', 'downloading'].includes(item.phase)) {
      item.controller?.abort(new Error('已取消下载。'));
      return true;
    }
    return false;
  }

  clearFinished() {
    let removed = false;
    for (const [id, item] of this.items.entries()) {
      if (['saved', 'existing', 'cancelled', 'error'].includes(item.phase)) {
        this.items.delete(id);
        removed = true;
      }
    }
    if (removed) this.emit(null);
    return removed;
  }

  completeImport(key, outcome, { message = '', theme = '' } = {}) {
    const item = this.active;
    if (!item || item.key !== key) return;
    this.finish(item, outcome, message, theme);
  }

  failActiveImport(message) {
    const item = this.active;
    if (item && item.phase === 'importing') {
      this.finish(item, 'error', message);
    }
  }

  finish(item, phase, message = '', themeId = '') {
    if (this.active === item) this.active = null;
    item.phase = phase;
    item.message = message;
    if (themeId) item.themeId = themeId;
    item.controller = null;
    item.updatedAt = Date.now();
    if (item.file) {
      fs.promises.rm(item.file, { force: true }).catch(() => {});
    }
    if (phase === 'saved' || phase === 'existing') {
      this.onInstalled({ id: item.id, themeId, version: item.tag || item.entry.version || '' });
    }
    this.emit(item);
    this.pump();
  }

  async pump() {
    if (this.active || !this.queue.length) return;
    const item = this.queue.shift();
    if (item.phase !== 'queued') {
      this.pump();
      return;
    }
    if (!this.canImport()) {
      this.finish(item, 'error', '请等当前操作完成，再重试。');
      return;
    }
    this.active = item;
    item.controller = new AbortController();
    item.file = path.join(this.directory, item.key + '.zip');
    item.phase = 'checking';
    item.progress = 0;
    item.received = 0;
    item.total = null;
    item.message = '';
    item.updatedAt = Date.now();
    this.emit(item);

    try {
      await fs.promises.mkdir(this.directory, { recursive: true });
      item.tag = await this.downloader(
        item.entry,
        item.file,
        (progress, tag, stats) => {
          if (this.active !== item || item.controller?.signal.aborted) return;
          item.phase = 'downloading';
          item.progress = typeof progress === 'number' ? progress : null;
          if (stats) {
            item.received = stats.received || 0;
            item.total = stats.total || null;
          }
          if (tag) item.tag = tag;
          item.updatedAt = Date.now();
          this.emit(item);
        },
        item.controller.signal
      );
      if (item.controller.signal.aborted) {
        this.finish(item, 'cancelled', '已取消下载。');
        return;
      }
      item.phase = 'importing';
      item.progress = 100;
      item.updatedAt = Date.now();
      this.emit(item);
      const sent = this.importer({
        command: 'importStoreSkin',
        key: item.key,
        name: item.entry.name,
        folder: item.entry.folder,
        files: item.entry.files
      });
      if (!sent) throw new Error('指针服务无法接收下载，请重启软件后重试。');
    } catch (error) {
      if (item.controller?.signal.aborted || error?.name === 'AbortError') {
        this.finish(item, 'cancelled', '已取消下载。');
      } else {
        this.finish(item, 'error', error?.message || '无法下载 Windows 指针皮肤。');
      }
    }
  }
}

module.exports = { StoreDownloadManager };
