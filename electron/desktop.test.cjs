'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdir, mkdtemp, readFile, rm } = require('node:fs/promises');
const path = require('node:path');
const { compareVersions, selectRelease, downloadRelease, latestRelease, UpdateService } = require('./updates.cjs');
const { loadPreferences, normalizePreferences, savePreferences, rotationDelay } = require('./preferences.cjs');

const payload = 'Cursor Studio simulated release asset';
const digest = createHash('sha256').update(payload).digest('hex');
const zip = 'CursorStudio-Portable-v0.6.2-Win11-x64.zip';
const setup = 'CursorStudio-Setup-v0.6.2-Win11-x64.exe';
const root = 'https://github.com/ivanhih/cursor-studio/releases/download/v0.6.2/';
const asset = name => ({ name, browser_download_url: root + name, digest: 'sha256:' + digest,
  size: Buffer.byteLength(payload), state: 'uploaded' });
const release = { tag_name: 'v0.6.2', assets: [asset(zip), asset(setup)] };
async function testDirectory(name) {
  const base = path.resolve('dist');
  await mkdir(base, { recursive: true });
  return mkdtemp(path.join(base, name));
}

test('selects the matching stable asset and refuses downgrades and another repository', () => {
  assert.equal(compareVersions('0.10.0', '0.9.8'), 1);
  assert.equal(selectRelease(release, '0.6.0', 'portable').name, zip);
  assert.equal(selectRelease(release, '0.6.0', 'setup').name, setup);
  assert.equal(selectRelease(release, '0.6.2', 'setup'), null);
  assert.equal(selectRelease({ ...release, prerelease: true }, '0.6.0', 'portable'), null);
  assert.throws(() => selectRelease({ ...release, assets: [asset(zip)] }, '0.6.0', 'setup'), /尚未提供/);
  assert.throws(() => selectRelease({ ...release, assets: [{ ...asset(zip), browser_download_url: 'https://example.com/update.zip' }] },
    '0.6.0', 'portable'), /校验信息/);
});

test('missing public releases report no update', async () => {
  assert.equal(await latestRelease(async () => new Response(null, { status: 404 })), null);
});

test('download verifies bytes and hash, then publishes an atomic file only from allowlisted origins', async () => {
  const directory = await testDirectory('cursor-update-');
  try {
    const update = selectRelease(release, '0.6.0', 'portable');
    const destination = path.join(directory, 'verified.zip');
    const files = ['https://release-assets.githubusercontent.com/test', 'https://example.com/test'];
    const redirect = location => new Response(null, { status: 302, headers: { location } });
    const good = async url => url.hostname === 'github.com' ? redirect(files[0]) : new Response(payload);
    await downloadRelease(update, destination, () => {}, good);
    assert.equal(await readFile(destination, 'utf8'), payload);
    await assert.rejects(downloadRelease({ ...update, hash: '0'.repeat(64) }, path.join(directory, 'bad'), () => {}, good), /SHA-256/);
    await assert.rejects(readFile(path.join(directory, 'bad.part')), { code: 'ENOENT' });
    await assert.rejects(downloadRelease(update, path.join(directory, 'redirected'), () => {}, async () => redirect(files[1])), /未授权/);
    await assert.rejects(downloadRelease(update, path.join(directory, 'oversized'), () => {}, async () => new Response(payload + 'x')), /超过/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('both distribution modes stage their own verified update once per version', async () => {
  const directory = await testDirectory('cursor-release-');
  try {
    const fetcher = async url => String(url).includes('api.github.com') ?
      Response.json(release) : new Response(payload);
    for (const mode of ['setup', 'portable']) {
      const phase = [];
      const service = new UpdateService({ version: '0.6.0', mode, directory, fetcher, publish: state => phase.push(state.phase) });
      await service.check();
      assert.equal(service.state.phase, 'ready');
      assert.ok(phase.includes('downloading'));
      assert.equal(await readFile(service.pending.file, 'utf8'), payload);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('existing preferences opt out of shortcuts and keep the entire pool until explicitly configured', async () => {
  const directory = await testDirectory('cursor-upgrade-');
  try {
    const file = path.join(directory, 'settings.json');
    savePreferences(file, { randomEnabled: true, randomMinutes: 17, windowsScanSeen: true });
    const previous = loadPreferences(file);
    assert.equal(previous.selectedPool, false);
    assert.equal(previous.shortcutsEnabled, false);
    const chosen = normalizePreferences({ selectedPool: true, shortcutsEnabled: true }, previous);
    savePreferences(file, chosen);
    assert.deepEqual(loadPreferences(file), { ...previous, selectedPool: true, shortcutsEnabled: true });
    assert.equal(chosen.randomMinutes, 17);
    assert.equal(chosen.windowsScanSeen, true);
    assert.deepEqual(normalizePreferences({ selectedPool: 0, shortcutsEnabled: 'false' }, chosen), chosen);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('preferences persist and blocked rotation retries after 30 seconds', async () => {
  const directory = await testDirectory('cursor-settings-');
  try {
    const file = path.join(directory, 'settings.json');
    const preferences = normalizePreferences({ launchAtLogin: true, randomEnabled: true, randomMinutes: 15 });
    savePreferences(file, preferences);
    assert.deepEqual(loadPreferences(file), preferences);
    assert.equal(normalizePreferences({ randomMinutes: 0 }, preferences).randomMinutes, 15);
    assert.equal(rotationDelay(15, 'blocked'), 30000);
    assert.equal(rotationDelay(15, 'applied'), 900000);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
