'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');

const repository = 'ivanhih/cursor-studio';
const latestUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const githubOrigins = new Set([
  'https://github.com',
  'https://release-assets.githubusercontent.com',
  'https://objects.githubusercontent.com',
  'https://github-releases.githubusercontent.com'
]);
const maximumBytes = 600 * 1024 * 1024;

function versionParts(value) {
  if (typeof value !== 'string' || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(value)) return null;
  return value.split('.').map(Number);
}

function compareVersions(left, right) {
  const a = versionParts(left), b = versionParts(right);
  if (!a || !b) throw new Error('版本号无效。');
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return Math.sign(a[i] - b[i]);
  }
  return 0;
}

function assetName(mode, version) {
  if (mode === 'portable') return `CursorStudio-Portable-v${version}-Win11-x64.zip`;
  if (mode === 'setup') return `CursorStudio-Setup-v${version}-Win11-x64.exe`;
  throw new Error('不支持的更新包类型。');
}

function selectRelease(release, runningVersion, mode) {
  if (!release || release.draft || release.prerelease) return null;
  const tag = release.tag_name;
  if (typeof tag !== 'string' || !tag.startsWith('v') || !versionParts(tag.slice(1))) return null;
  const version = tag.slice(1);
  if (compareVersions(version, runningVersion) <= 0) return null;
  const name = assetName(mode, version);
  const expectedUrl = `https://github.com/${repository}/releases/download/${tag}/${name}`;
  const asset = Array.isArray(release.assets) && release.assets.find(item => item?.name === name);
  if (!asset) throw new Error(`版本 ${version} 尚未提供这类更新包。`);
  if (asset.state !== 'uploaded' || asset.browser_download_url !== expectedUrl ||
      !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > maximumBytes ||
      typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
    throw new Error('GitHub 更新包缺少有效的大小或 SHA-256 校验信息。');
  }
  return { version, name, url: expectedUrl, size: asset.size, hash: asset.digest.slice(7).toLowerCase() };
}

async function latestRelease(fetcher = fetch) {
  const response = await fetcher(latestUrl, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Cursor-Studio' },
    redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub 更新检查失败（${response.status}）。`);
  return response.json();
}

async function openDownload(url, fetcher, additionalOrigin, externalSignal) {
  const timeout = AbortSignal.timeout(20 * 60 * 1000);
  const signal = externalSignal ? AbortSignal.any([timeout, externalSignal]) : timeout;
  for (let redirect = 0; redirect < 6; redirect++) {
    signal.throwIfAborted();
    const address = new URL(url);
    if ((!githubOrigins.has(address.origin) && address.origin !== additionalOrigin) || address.username || address.password) {
      throw new Error('GitHub 下载重定向到未授权的来源。');
    }
    const response = await fetcher(address, { redirect: 'manual', signal, headers: { 'User-Agent': 'Cursor-Studio' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (response.body) await response.body.cancel();
      if (!location) throw new Error('GitHub 下载重定向无效。');
      url = new URL(location, address);
      continue;
    }
    if (response.status !== 200 || !response.body) throw new Error('GitHub 文件下载失败（' + response.status + '）。');
    return response;
  }
  throw new Error('GitHub 下载重定向过多。');
}

async function matchesFile(file, asset) {
  try {
    const info = await fsp.lstat(file);
    if (!info.isFile() || info.size !== asset.size) return false;
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex') === asset.hash;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function downloadRelease(asset, destination, onProgress = () => {}, fetcher = fetch) {
  if (!asset.hash) throw new Error('更新包缺少 SHA-256 校验信息。');
  await downloadGitHubAsset(asset, destination, onProgress, fetcher);
}

async function downloadGitHubAsset(asset, destination, onProgress, fetcher, signal) {
  const temporary = `${destination}.part`;
  const hash = createHash('sha256');
  const maximum = asset.maximum ?? maximumBytes;
  let expected = asset.size;
  let received = 0;
  let lastProgress = -1;
  const verifier = new Transform({
    transform(chunk, ignored, done) {
      if (signal?.aborted) return done(signal.reason || new Error('下载已取消。'));
      received += chunk.length;
      if (received > (expected ?? maximum)) return done(new Error('GitHub 文件超过下载大小限制。'));
      hash.update(chunk);
      const progress = expected ? Math.floor(received * 100 / expected) : null;
      if (progress !== lastProgress || progress === null) {
        lastProgress = progress;
        onProgress(progress, { received, total: expected ?? null });
      }
      done(null, chunk);
    }
  });
  try {
    await fsp.rm(temporary, { force: true });
    const response = await openDownload(asset.url, fetcher, asset.additionalOrigin, signal);
    if (expected == null && !response.headers.get('content-encoding')) {
      const length = Number(response.headers.get('content-length'));
      if (Number.isSafeInteger(length) && length > 0) expected = length;
    }
    if (expected > maximum) { await response.body.cancel(); throw new Error('GitHub 文件超过下载大小限制。'); }
    const streams = [Readable.fromWeb(response.body), verifier, fs.createWriteStream(temporary, { flags: 'wx' })];
    if (signal) await pipeline(...streams, { signal });
    else await pipeline(...streams);
    if (received === 0 || expected != null && received !== expected) throw new Error('下载文件的大小与 GitHub 发布记录不符。');
    if (asset.hash && hash.digest('hex') !== asset.hash) throw new Error('下载文件的 SHA-256 校验失败。');
    await fsp.rename(temporary, destination);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

class UpdateService {
  constructor({ version, mode, executable, helper, directory, publish, fetcher = fetch }) {
    Object.assign(this, { version, mode, executable, helper, directory, publish, fetcher });
    this.state = { phase: mode ? 'idle' : 'unsupported', version };
    this.pending = null;
    this.operation = null;
  }

  setState(phase, extra = {}) {
    this.state = { phase, version: this.version, ...extra };
    this.publish(this.state);
  }

  check() {
    if (!this.mode || this.pending) return Promise.resolve();
    if (!this.operation) this.operation = this.prepare().finally(() => { this.operation = null; });
    return this.operation;
  }

  async prepare() {
    try {
      this.setState('checking');
      const release = await latestRelease(this.fetcher);
      if (!release) { this.setState('no-release'); return; }
      const asset = selectRelease(release, this.version, this.mode);
      if (!asset) { this.setState('current'); return; }
      const target = path.join(this.directory, `v${asset.version}-${this.mode}`);
      await fsp.mkdir(target, { recursive: true });
      const file = path.join(target, asset.name);
      if (!await matchesFile(file, asset)) {
        await fsp.rm(file, { force: true });
        this.setState('downloading', { available: asset.version, progress: 0 });
        await downloadRelease(asset, file, progress => this.setState('downloading', { available: asset.version, progress }), this.fetcher);
      }
      this.pending = { asset, dir: target, file };
      this.setState('ready', { available: asset.version });
    } catch (error) {
      this.setState('error', { message: error.message });
    }
  }

  async install(restart) {
    if (!this.pending) return false;
    const { dir, file, asset } = this.pending;
    const runner = path.join(dir, 'CursorStudio.Update.exe');
    const job = path.join(dir, 'job.json');
    await fsp.copyFile(this.helper, runner);
    await fsp.writeFile(job, JSON.stringify({
      Mode: this.mode,
      Pid: process.pid,
      Executable: this.executable,
      Asset: file,
      Sha256: asset.hash,
      Restart: restart
    }), 'utf8');
    await new Promise((resolve, reject) => {
      const child = spawn(runner, ['--apply', job], { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
    return true;
  }
}

module.exports = { compareVersions, selectRelease, downloadRelease, downloadGitHubAsset, latestRelease, UpdateService };
