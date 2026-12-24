'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { catalog, storePreview, downloadStoreSkin } = require('./skin-store.cjs');

const entry = catalog.find(item => item.id === 'cthulhu');
const github = 'https://github.com/' + entry.repository + '/releases/';
const api = 'https://api.github.com/repos/' + entry.repository + '/releases/latest';
const archive = github + 'download/v9.1.0/CthulhuCursor.zip';
const content = Buffer.from('simulated zip contents');
const digest = 'sha256:' + createHash('sha256').update(content).digest('hex');
const redirect = location => new Response(null, { status: 302, headers: { location } });

async function withDestination(action) {
  await fs.mkdir('dist', { recursive: true });
  const folder = await fs.mkdtemp(path.resolve('dist/store-test-'));
  try { await action(path.join(folder, 'test.zip')); }
  finally { await fs.rm(folder, { recursive: true }); }
}

test('store preview requests only its configured image and prepares the authored palette', async () => {
  const response = await storePreview('/store-preview/bibata/0', async url => {
    assert.equal(url, catalog[0].preview[0]);
    return new Response('<svg><path fill="#00ff00"/></svg>');
  });
  assert.match(await response.text(), /#000000/);
  assert.equal((await storePreview('/store-preview/unknown/0', assert.fail)).status, 404);
});

test('store checks the latest release, verifies bytes and rejects a ZIP URL from another project', async () => {
  const asset = { name: 'CthulhuCursor.zip', browser_download_url: archive, size: content.length, state: 'uploaded', digest };
  await withDestination(async destination => {
    const progress = [];
    const version = await downloadStoreSkin(entry, destination, value => progress.push(value), async url => {
      if (String(url) === api) return Response.json({ tag_name: 'v9.1.0', assets: [asset] });
      assert.equal(String(url), archive);
      return new Response(content);
    });
    assert.equal(version, 'v9.1.0');
    assert.ok(progress.includes(100));
    assert.deepEqual(await fs.readFile(destination), content);
    const otherAsset = { ...asset, browser_download_url: archive.replace(entry.repository, 'someone/else') };
    await assert.rejects(downloadStoreSkin(entry, destination, assert.fail,
      async () => Response.json({ tag_name: 'v9.1.0', assets: [otherAsset] })), /信息无效/);
  });
});

test('rate limiting follows the curated project latest redirect and refuses a different project', async () => {
  await withDestination(async destination => {
    const calls = [];
    await downloadStoreSkin(entry, destination, () => {}, async url => {
      calls.push(String(url));
      if (String(url) === api) return new Response(null, { status: 403 });
      if (String(url) === github + 'latest') return redirect(github + 'tag/v9.1.0');
      assert.equal(String(url), archive);
      return new Response(content);
    });
    assert.deepEqual(calls, [api, github + 'latest', archive]);
    await assert.rejects(downloadStoreSkin(entry, destination, assert.fail, async url =>
      String(url) === api ? new Response(null, { status: 429 }) : redirect('https://github.com/someone/else/releases/tag/v9.1.0')
    ), /链接无效/);
  });
});
