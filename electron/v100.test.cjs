'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { defaults, loadPreferences, normalizePreferences, savePreferences } = require('./preferences.cjs');
const { HistoryManager } = require('./history.cjs');

async function makeTempDir(prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

test('preferences v1.0.0 defaults, validation, and persistence work cleanly', async () => {
  const dir = await makeTempDir('cursor-v100-prefs-');
  try {
    const file = path.join(dir, 'settings.json');
    const initial = loadPreferences(file);
    assert.equal(initial.themeMode, 'system');
    assert.equal(initial.language, 'zh-CN');
    assert.equal(initial.bgPreset, 'default');
    assert.equal(initial.bgStart, '#e1e5fd');
    assert.equal(initial.bgEnd, '#f4f6fc');
    assert.equal(initial.cardSize, 'medium');
    assert.deepEqual(initial.cardOrder, []);
    assert.deepEqual(initial.customCovers, {});

    const updated = normalizePreferences({
      themeMode: 'dark',
      language: 'ja',
      bgPreset: 'custom',
      bgStart: '#1a2b3c',
      bgEnd: '#AABBCC',
      cardSize: 'large',
      cardOrder: ['fam-a', 'fam-b', 'fam-a', '', '   ', 'x'.repeat(65), 123, 'fam-c'],
      customCovers: {
        'fam-a': 'Hand',
        'fam-b': 'Wait',
        'bad-role': 'NotARole',
        '': 'Arrow',
        ['y'.repeat(65)]: 'Arrow',
        constructor: 'Arrow'
      }
    }, initial);

    assert.equal(updated.themeMode, 'dark');
    assert.equal(updated.language, 'ja');
    assert.equal(updated.bgPreset, 'custom');
    assert.equal(updated.bgStart, '#1a2b3c');
    assert.equal(updated.bgEnd, '#AABBCC');
    assert.equal(updated.cardSize, 'large');
    assert.deepEqual(updated.cardOrder, ['fam-a', 'fam-b', 'fam-c']);
    assert.deepEqual(updated.customCovers, { 'fam-a': 'Hand', 'fam-b': 'Wait' });

    // Invalid values should preserve previous valid values
    const rejected = normalizePreferences({
      themeMode: 'neon',
      language: 'fr',
      bgPreset: 'rainbow',
      bgStart: '#fff',
      bgEnd: 'blue',
      cardSize: 'huge',
      cardOrder: 'not-an-array',
      customCovers: ['not-an-object']
    }, updated);
    assert.deepEqual(rejected, updated);

    // Card order max cap of 500
    const manyIds = Array.from({ length: 600 }, (_, i) => `fam-${i}`);
    const capped = normalizePreferences({ cardOrder: manyIds }, updated);
    assert.equal(capped.cardOrder.length, 500);
    assert.equal(capped.cardOrder[0], 'fam-0');
    assert.equal(capped.cardOrder[499], 'fam-499');

    // Persistence round-trip
    savePreferences(file, updated);
    assert.deepEqual(loadPreferences(file), updated);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('preferences remain backwards compatible with legacy settings files', async () => {
  const dir = await makeTempDir('cursor-v100-legacy-');
  try {
    const file = path.join(dir, 'settings.json');
    await writeFile(file, JSON.stringify({
      launchAtLogin: true,
      randomEnabled: true,
      randomMinutes: 30,
      windowsScanSeen: true
    }), 'utf8');

    const loaded = loadPreferences(file);
    assert.equal(loaded.launchAtLogin, true);
    assert.equal(loaded.randomEnabled, true);
    assert.equal(loaded.randomMinutes, 30);
    assert.equal(loaded.windowsScanSeen, true);
    assert.equal(loaded.themeMode, defaults.themeMode);
    assert.equal(loaded.language, defaults.language);
    assert.equal(loaded.bgPreset, defaults.bgPreset);
    assert.equal(loaded.cardSize, defaults.cardSize);
    assert.deepEqual(loaded.cardOrder, []);
    assert.deepEqual(loaded.customCovers, {});

    // Corrupted JSON falls back cleanly to defaults
    await writeFile(file, '{broken json', 'utf8');
    const recovered = loadPreferences(file);
    assert.equal(recovered.themeMode, 'system');
    assert.deepEqual(recovered.cardOrder, []);
    assert.deepEqual(recovered.customCovers, {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('HistoryManager records, deduplicates, caps, reconciles, reloads, and clears', async () => {
  const dir = await makeTempDir('cursor-v100-history-');
  try {
    const file = path.join(dir, 'history.json');
    const history = new HistoryManager(file, 3);
    assert.deepEqual(history.list(), []);

    // Rejects invalid entries
    assert.equal(history.record(null), null);
    assert.equal(history.record({ id: '', name: 'No Id' }), null);
    assert.equal(history.record({ id: 'a1', name: '   ' }), null);
    assert.deepEqual(history.list(), []);

    // Records and moves duplicates by family to front
    const r1 = history.record({ id: 'id-1', family: 'fam-1', name: 'Skin One' });
    assert.ok(r1.usedAt);
    history.record({ id: 'id-2', family: 'fam-2', name: 'Skin Two' });
    history.record({ id: 'id-3', family: 'fam-3', name: 'Skin Three' });
    history.record({ id: 'id-1-v2', family: 'fam-1', name: 'Skin One v2' });

    const afterDedup = history.list();
    assert.equal(afterDedup.length, 3);
    assert.deepEqual(afterDedup.map(x => x.family), ['fam-1', 'fam-3', 'fam-2']);
    assert.equal(afterDedup[0].id, 'id-1-v2');
    assert.equal(afterDedup[0].name, 'Skin One v2');

    // Enforces maxItems cap
    history.record({ id: 'id-4', family: 'fam-4', name: 'Skin Four' });
    const afterCap = history.list();
    assert.equal(afterCap.length, 3);
    assert.deepEqual(afterCap.map(x => x.family), ['fam-4', 'fam-1', 'fam-3']);

    // Reloads from disk
    const reloaded = new HistoryManager(file, 3);
    assert.deepEqual(reloaded.list(), afterCap);

    // Reconciles against active themes (updates id/name and drops deleted ones)
    const reconciled = reloaded.list([
      { id: 'id-1-v3', family: 'fam-1', name: 'Skin One Final' },
      { id: 'id-3', family: 'fam-3', name: 'Skin Three Renamed' }
    ]);
    assert.equal(reconciled.length, 2);
    assert.equal(reconciled[0].family, 'fam-1');
    assert.equal(reconciled[0].id, 'id-1-v3');
    assert.equal(reconciled[0].name, 'Skin One Final');
    assert.equal(reconciled[1].family, 'fam-3');
    assert.equal(reconciled[1].name, 'Skin Three Renamed');

    // Clears and persists
    reloaded.clear();
    assert.deepEqual(reloaded.list(), []);
    assert.deepEqual(new HistoryManager(file, 3).list(), []);

    // Tolerant of corrupted JSON on load
    await writeFile(file, 'not-json', 'utf8');
    assert.deepEqual(new HistoryManager(file, 3).list(), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('webview/ui/i18n.js parses cleanly, covers all 4 languages, applies DOM translations, and provides changelog', async () => {
  const i18nPath = path.resolve(__dirname, '..', 'webview', 'ui', 'i18n.js');
  const source = await readFile(i18nPath, 'utf8');

  const makeEl = (attr, value) => {
    const attrs = { [attr]: value };
    return {
      textContent: '',
      getAttribute: name => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
      setAttribute: (name, val) => { attrs[name] = String(val); },
      attrs
    };
  };

  const textEl = makeEl('data-i18n', 'home.title');
  const placeholderEl = makeEl('data-i18n-placeholder', 'home.searchPlaceholder');
  const ariaEl = makeEl('data-i18n-aria', 'settings.title');

  const mockDocument = {
    documentElement: { lang: 'zh-Hans' },
    querySelectorAll(selector) {
      if (selector === '[data-i18n]') return [textEl];
      if (selector === '[data-i18n-placeholder]') return [placeholderEl];
      if (selector === '[data-i18n-aria]') return [ariaEl];
      return [];
    }
  };

  const sandbox = { window: {}, document: mockDocument };
  sandbox.globalThis = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: i18nPath });

  const i18n = sandbox.window.cursorI18n;
  assert.ok(i18n, 'window.cursorI18n should be attached');

  const expectedLangs = ['zh-CN', 'zh-TW', 'en', 'ja'];
  for (const lang of expectedLangs) {
    assert.ok(i18n.messages[lang], `missing language pack: ${lang}`);
  }

  const baseKeys = Object.keys(i18n.messages['zh-CN']).sort();
  assert.ok(baseKeys.length >= 50, `expected at least 50 keys, got ${baseKeys.length}`);

  for (const lang of expectedLangs) {
    const keys = Object.keys(i18n.messages[lang]).sort();
    assert.deepEqual(keys, baseKeys, `key mismatch for language ${lang}`);
    for (const key of keys) {
      assert.equal(typeof i18n.messages[lang][key], 'string');
      assert.ok(i18n.messages[lang][key].trim().length > 0, `empty translation for ${lang}:${key}`);
    }
  }

  // Fallback behavior
  assert.equal(i18n.t('home.title', 'en'), 'My Skins');
  assert.equal(i18n.t('home.title', 'unknown-lang'), i18n.messages['zh-CN']['home.title']);
  assert.equal(i18n.t('missing.key.name', 'en'), 'missing.key.name');

  // applyI18n DOM updates
  i18n.applyI18n('en');
  assert.equal(mockDocument.documentElement.lang, 'en');
  assert.equal(textEl.textContent, 'My Skins');
  assert.equal(placeholderEl.attrs.placeholder, 'Search by name or tag');
  assert.equal(ariaEl.attrs['aria-label'], 'Settings');

  i18n.applyI18n('ja');
  assert.equal(mockDocument.documentElement.lang, 'ja');
  assert.equal(textEl.textContent, 'マイスキン');

  // Changelog entries
  assert.ok(Array.isArray(i18n.changelog));
  assert.deepEqual(Array.from(i18n.changelog, entry => entry.version), ['v1.0.0', 'v0.9.0', 'v0.8.0', 'v0.7.0']);
  for (const entry of i18n.changelog) {
    assert.equal(typeof entry.date, 'string');
    assert.ok(entry.date.length > 0);
    assert.equal(typeof entry.title, 'string');
    assert.ok(entry.title.length > 0);
    assert.ok(Array.isArray(entry.items) && entry.items.length >= 2);
  }
});
