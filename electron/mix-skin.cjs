'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ROLE_DEFINITIONS } = require('./skin-store.cjs');

const hexIdPattern = /^[a-f0-9]{32}$/i;
const assetNamePattern = /^[a-f0-9]{64}\.(cur|ani)$/i;
const validRoleIds = new Set(ROLE_DEFINITIONS.map(role => role.id));

function readThemeManifest(libraryRoot, themeId) {
  if (typeof themeId !== 'string' || !hexIdPattern.test(themeId)) return null;
  const folder = path.join(libraryRoot, themeId);
  const manifestPath = path.join(folder, 'theme.json');
  try {
    const stat = fs.lstatSync(manifestPath);
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    const data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!data || typeof data !== 'object' || !data.Roles || typeof data.Roles !== 'object') return null;
    return { folder, data };
  } catch {
    return null;
  }
}

function readLibraryRoleMap(libraryRoot, themes = []) {
  const result = {};
  for (const theme of themes) {
    if (!theme?.id) continue;
    const manifest = readThemeManifest(libraryRoot, theme.id);
    if (!manifest) continue;
    const roles = {};
    for (const [roleId, assetFile] of Object.entries(manifest.data.Roles)) {
      if (!validRoleIds.has(roleId) || typeof assetFile !== 'string' || !assetNamePattern.test(assetFile)) continue;
      const fullPath = path.join(manifest.folder, assetFile);
      if (fs.existsSync(fullPath)) {
        roles[roleId] = { animated: assetFile.toLowerCase().endsWith('.ani') };
      }
    }
    result[theme.id] = roles;
  }
  return result;
}

function stageMixSkin({ dataRoot, libraryRoot, name, picks }) {
  const cleanName = typeof name === 'string' ? name.trim().replace(/[\x00-\x1f]/g, '').slice(0, 100) : '';
  if (!cleanName) throw new Error('请输入混搭皮肤名称。');
  if (!picks || typeof picks !== 'object') throw new Error('请选择至少一个自定义指针角色。');

  const resolvedRoles = [];
  for (const role of ROLE_DEFINITIONS) {
    const pick = picks[role.id];
    if (!pick || !pick.themeId) continue;
    const sourceRole = typeof pick.roleId === 'string' && validRoleIds.has(pick.roleId) ? pick.roleId : role.id;
    const manifest = readThemeManifest(libraryRoot, pick.themeId);
    if (!manifest) throw new Error(`找不到角色「${role.label}」对应的源皮肤。`);
    const assetFile = manifest.data.Roles[sourceRole];
    if (typeof assetFile !== 'string' || !assetNamePattern.test(assetFile)) {
      throw new Error(`源皮肤中不包含「${role.label}」角色。`);
    }
    const sourcePath = path.join(manifest.folder, assetFile);
    const stat = fs.lstatSync(sourcePath);
    if (!stat.isFile()) throw new Error(`角色「${role.label}」的指针文件已缺失。`);
    const ext = path.extname(assetFile).toLowerCase();
    resolvedRoles.push({ roleId: role.id, sourcePath, targetFile: `${role.id}${ext}` });
  }

  if (resolvedRoles.length === 0) {
    throw new Error('请至少为 1 个指针角色选择自定义皮肤。');
  }

  const stageDir = path.join(dataRoot, 'mix-staging', randomUUID().replaceAll('-', ''));
  fs.mkdirSync(stageDir, { recursive: true });
  const manifestRoles = {};
  try {
    for (const item of resolvedRoles) {
      fs.copyFileSync(item.sourcePath, path.join(stageDir, item.targetFile));
      manifestRoles[item.roleId] = item.targetFile;
    }
    const manifest = {
      schemaVersion: 1,
      name: cleanName,
      roles: manifestRoles
    };
    fs.writeFileSync(path.join(stageDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    return { stageDir, importPath: stageDir, count: resolvedRoles.length };
  } catch (error) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw error;
  }
}

function cleanupMixStage(stageDir) {
  if (!stageDir) return;
  fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => {});
}

module.exports = { readLibraryRoleMap, stageMixSkin, cleanupMixStage };
