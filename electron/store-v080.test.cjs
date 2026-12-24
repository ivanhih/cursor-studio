'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  CATALOG_URL,
  catalog,
  StoreCatalogManager,
  validateCatalogEntry,
  extractAniFirstFrame,
  storePreview,
  checkStoreSkinLatest,
  downloadStoreSkin,
  buildSubmissionJson,
  buildSubmissionUrl
} = require('./skin-store.cjs');
const { StoreStateManager, isNewerVersion } = require('./store-state.cjs');
const { StoreDownloadManager } = require('./store-downloads.cjs');

async function withTempDir(action) {
  await fs.mkdir('dist', { recursive: true });
  const dir = await fs.mkdtemp(path.resolve('dist/store-v080-test-'));
  try { await action(dir); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}

function makeFakeAni(iconPayload) {
  const iconHeader = Buffer.alloc(8);
  iconHeader.write('icon', 0, 'ascii');
  iconHeader.writeUInt32LE(iconPayload.length, 4);
  const pad = iconPayload.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  const iconChunk = Buffer.concat([iconHeader, iconPayload, pad]);

  const listBody = Buffer.concat([Buffer.from('fram', 'ascii'), iconChunk]);
  const listHeader = Buffer.alloc(8);
  listHeader.write('LIST', 0, 'ascii');
  listHeader.writeUInt32LE(listBody.length, 4);

  const riffBody = Buffer.concat([Buffer.from('ACON', 'ascii'), listHeader, listBody]);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write('RIFF', 0, 'ascii');
  riffHeader.writeUInt32LE(riffBody.length, 4);
  return Buffer.concat([riffHeader, riffBody]);
}

test('online catalog refreshes from GitHub raw, caches to disk, and falls back safely on error', async () => {
  await withTempDir(async dir => {
    const cacheFile = path.join(dir, 'store-catalog-cache.json');
    const manager = new StoreCatalogManager({ cacheFile });
    assert.equal(manager.meta.source, 'builtin');
    assert.ok(manager.entries.length >= 11);

    const sampleEntry = {
      id: 'demo-remote-skin',
      name: '远程测试皮肤',
      author: 'tester',
      version: 'v2.0.0',
      repository: 'tester/demo-cursors',
      license: 'MIT',
      summary: '来自在线目录的测试皮肤',
      categories: ['简约', '浅色'],
      folder: 'win',
      filenameTemplate: 'demo-{tag}.zip',
      preview: ['https://raw.githubusercontent.com/tester/demo-cursors/main/preview.png'],
      files: Array.from({ length: 15 }, (_, i) => i === 2 ? 'working.ani' : `role${i}.cur`)
    };

    const remoteResult = await manager.refresh(async url => {
      assert.equal(url, CATALOG_URL);
      return Response.json({
        schemaVersion: 1,
        updatedAt: '2026-12-14T10:00:00.000Z',
        entries: [
          sampleEntry,
          // Malicious entry with non-raw preview URL must be silently dropped
          { ...sampleEntry, id: 'bad-url', preview: ['https://evil.example.com/x.png'] },
          // Malicious entry with folder traversal must be dropped
          { ...sampleEntry, id: 'bad-folder', folder: '../etc' }
        ]
      });
    });

    assert.equal(remoteResult.ok, true);
    assert.equal(manager.meta.source, 'remote');
    assert.equal(manager.entries.length, 1);
    assert.equal(manager.entries[0].id, 'demo-remote-skin');
    assert.equal(manager.entries[0].animated, true);
    assert.ok(manager.entries[0].categories.includes('动态'));

    // New manager instance loads from disk cache
    const reloaded = new StoreCatalogManager({ cacheFile });
    assert.equal(reloaded.meta.source, 'cache');
    assert.equal(reloaded.entries.length, 1);
    assert.equal(reloaded.entries[0].id, 'demo-remote-skin');

    // Offline failure keeps cached entries and records error
    const offline = await reloaded.refresh(async () => { throw new Error('network down'); });
    assert.equal(offline.ok, false);
    assert.equal(reloaded.entries.length, 1);
    assert.match(reloaded.meta.error, /network down/);
  });
});

test('validateCatalogEntry rejects unsafe repositories, traversal paths, and bad file counts', () => {
  const base = {
    id: 'ok-skin',
    name: 'Valid Skin',
    repository: 'owner/repo',
    license: 'MIT',
    summary: 'desc',
    folder: '',
    filenameTemplate: 'skin.zip',
    preview: ['https://raw.githubusercontent.com/owner/repo/main/a.png'],
    files: Array.from({ length: 15 }, (_, i) => `r${i}.cur`)
  };
  assert.ok(validateCatalogEntry(base));
  assert.equal(validateCatalogEntry({ ...base, repository: '../evil/repo' }), null);
  assert.equal(validateCatalogEntry({ ...base, archivePath: 'main/../secret.zip', filenameTemplate: undefined }), null);
  assert.equal(validateCatalogEntry({ ...base, files: ['only-one.cur'] }), null);
  assert.equal(validateCatalogEntry({ ...base, preview: ['https://github.com/owner/repo/a.png'] }), null);
});

test('ANI first-frame extraction serves role previews as image/x-icon', async () => {
  const fakeCur = Buffer.from([0, 0, 2, 0, 1, 0, 32, 32]);
  const fakeAni = makeFakeAni(fakeCur);
  const extracted = extractAniFirstFrame(fakeAni);
  assert.deepEqual(extracted, fakeCur);
  assert.equal(extractAniFirstFrame(Buffer.from('not-an-ani')), null);

  // Role index 2 of genshin-nahida is an .ani file
  const response = await storePreview('/store-preview/genshin-nahida/role/2', async url => {
    assert.match(url, /\.ani$/i);
    return new Response(fakeAni);
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/x-icon');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), fakeCur);
});

test('StoreStateManager tracks installed skins, reconciles deletions, toggles wishlist, and detects updates', async () => {
  await withTempDir(async dir => {
    const file = path.join(dir, 'store-state.json');
    const state = new StoreStateManager(file);

    assert.equal(state.toggleWishlist('genshin-nahida'), true);
    assert.equal(state.toggleWishlist('genshin-nahida'), false);
    assert.equal(state.toggleWishlist('genshin-furina'), true);

    state.recordInstalled('bibata', { themeId: 't1', familyId: 'f1', version: 'v2.0.6' });
    state.recordLatestVersion('bibata', 'v2.0.7');

    // Reconcile with active themes (familyId matches a newer revision t2)
    const snap1 = state.snapshot(catalog, [{ id: 't2', family: 'f1' }]);
    assert.equal(snap1.installed.bibata.themeId, 't2');
    assert.equal(snap1.updates.bibata.current, 'v2.0.6');
    assert.equal(snap1.updates.bibata.latest, 'v2.0.7');
    assert.deepEqual(snap1.wishlist, ['genshin-furina']);

    // When skin is deleted from library, installed & update flags disappear
    const snap2 = state.snapshot(catalog, []);
    assert.equal(snap2.installed.bibata, undefined);
    assert.equal(snap2.updates.bibata, undefined);

    // Persists across reload
    const reloaded = new StoreStateManager(file);
    assert.deepEqual(reloaded.state.wishlist, ['genshin-furina']);
    assert.equal(reloaded.state.installed.bibata.version, 'v2.0.6');

    assert.equal(isNewerVersion('v1.0.0', 'v1.0.1'), true);
    assert.equal(isNewerVersion('v1.0.1', 'v1.0.0'), false);
    assert.equal(isNewerVersion('millennium-1.3', 'millennium-1.4'), true);
    assert.equal(isNewerVersion('仓库版', 'v1.0.0'), false);
  });
});

test('checkStoreSkinLatest supports GitHub API and rate-limit redirect fallback', async () => {
  const entry = catalog.find(item => item.id === 'cthulhu');
  const apiResult = await checkStoreSkinLatest(entry, async () => Response.json({
    tag_name: 'v2.0.0',
    assets: [{
      name: 'CthulhuCursor.zip',
      browser_download_url: `https://github.com/${entry.repository}/releases/download/v2.0.0/CthulhuCursor.zip`,
      size: 1234,
      state: 'uploaded'
    }]
  }));
  assert.equal(apiResult.tag, 'v2.0.0');

  const fallbackResult = await checkStoreSkinLatest(entry, async url => {
    if (String(url).includes('api.github.com')) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 302,
      headers: { location: `https://github.com/${entry.repository}/releases/tag/v2.1.0` }
    });
  });
  assert.equal(fallbackResult.tag, 'v2.1.0');
});

test('StoreDownloadManager supports queue, cancellation, cleanup, and retry', async () => {
  await withTempDir(async dir => {
    const entryA = catalog.find(item => item.id === 'cthulhu');
    const entryB = catalog.find(item => item.id === 'bibata');
    const updates = [];
    const installed = [];
    let attemptA = 0;

    const manager = new StoreDownloadManager({
      directory: dir,
      downloader: async (entry, destination, onProgress, signal) => {
        if (entry.id === entryA.id) {
          attemptA++;
          if (attemptA === 1) {
            onProgress(40, 'v1.0.0', { received: 400, total: 1000 });
            await new Promise((resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason || new Error('aborted')), { once: true });
            });
          }
          await fs.writeFile(destination, Buffer.from('zip-a'));
          onProgress(100, 'v1.0.0', { received: 5, total: 5 });
          return 'v1.0.0';
        }
        await fs.writeFile(destination, Buffer.from('zip-b'));
        onProgress(100, 'v2.0.7', { received: 5, total: 5 });
        return 'v2.0.7';
      },
      importer: cmd => {
        setTimeout(() => manager.completeImport(cmd.key, 'saved', { theme: 'theme-' + cmd.name }), 10);
        return true;
      },
      onUpdate: event => updates.push(event),
      onInstalled: info => installed.push(info)
    });

    manager.enqueue(entryA);
    manager.enqueue(entryB);
    // Cancel active download A; B should automatically proceed and complete!
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(manager.cancel(entryA.id), true);

    await new Promise(resolve => setTimeout(resolve, 80));
    const snap1 = manager.snapshot();
    assert.equal(snap1.find(i => i.id === entryA.id).phase, 'cancelled');
    assert.equal(snap1.find(i => i.id === entryB.id).phase, 'saved');
    assert.equal(installed.length, 1);

    // Retry A -> succeeds!
    assert.equal(manager.retry(entryA.id), true);
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(manager.snapshot().find(i => i.id === entryA.id).phase, 'saved');
    assert.equal(installed.length, 2);

    // Clear finished removes all completed items
    assert.equal(manager.clearFinished(), true);
    assert.equal(manager.snapshot().length, 0);
  });
});

test('downloadStoreSkin aborts cleanly and removes .part file when cancelled', async () => {
  const entry = catalog.find(item => item.id === 'cthulhu');
  const controller = new AbortController();
  await withTempDir(async dir => {
    const dest = path.join(dir, 'aborted.zip');
    await assert.rejects(
      downloadStoreSkin(entry, dest, () => {}, async () => {
        controller.abort(new Error('user cancelled'));
        return new Response(null, { status: 200 });
      }, controller.signal)
    );
    const files = await fs.readdir(dir);
    assert.deepEqual(files, []);
  });
});

test('community submission validates fields and builds a GitHub issue URL', () => {
  const json = buildSubmissionJson({
    name: '星穹铁道 · 银狼',
    repository: 'https://github.com/example-user/silver-wolf-cursors/',
    license: 'MIT',
    categories: '游戏、二次元、动态',
    summary: '像素风银狼主题指针'
  });
  assert.equal(json.repository, 'example-user/silver-wolf-cursors');
  assert.deepEqual(json.categories, ['游戏', '二次元', '动态']);

  const url = buildSubmissionUrl({
    name: '星穹铁道 · 银狼',
    repository: 'example-user/silver-wolf-cursors',
    license: 'MIT',
    categories: '游戏',
    summary: '像素风银狼主题指针'
  });
  assert.ok(url.startsWith('https://github.com/ivanhih/cursor-studio-catalog/issues/new?'));
  assert.throws(() => buildSubmissionJson({ name: 'x', repository: 'not-a-repo', license: 'MIT', summary: 's' }), /有效的 GitHub 仓库/);
});
