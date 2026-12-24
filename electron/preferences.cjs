'use strict';

const fs = require('node:fs');
const path = require('node:path');

const themeModes = new Set(['system', 'light', 'dark']);
const languages = new Set(['zh-CN', 'zh-TW', 'en', 'ja']);
const bgPresets = new Set(['default', 'mint', 'twilight', 'midnight', 'sunset', 'custom']);
const cardSizes = new Set(['compact', 'medium', 'large']);
const cursorRoles = new Set([
  'Arrow', 'Help', 'AppStarting', 'Wait', 'Crosshair', 'IBeam', 'NWPen', 'No',
  'SizeNS', 'SizeWE', 'SizeNWSE', 'SizeNESW', 'SizeAll', 'UpArrow', 'Hand'
]);
const hexColorPattern = /^#[0-9a-f]{6}$/i;
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);

const defaults = Object.freeze({
  launchAtLogin: false,
  randomEnabled: false,
  randomMinutes: 60,
  autoUpdate: true,
  windowsScanSeen: false,
  selectedPool: false,
  shortcutsEnabled: false,
  themeMode: 'system',
  language: 'zh-CN',
  bgPreset: 'default',
  bgStart: '#e1e5fd',
  bgEnd: '#f4f6fc',
  cardSize: 'medium',
  cardOrder: Object.freeze([]),
  customCovers: Object.freeze({})
});

const booleanSettings = ['launchAtLogin', 'randomEnabled', 'autoUpdate', 'selectedPool', 'shortcutsEnabled'];
const minute = 60000;

function normalizeCardOrder(value) {
  const result = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || id.length > 64 || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= 500) break;
  }
  return result;
}

function normalizeCustomCovers(value) {
  const result = {};
  let count = 0;
  for (const [familyId, role] of Object.entries(value)) {
    if (typeof familyId !== 'string' || !familyId.trim() || familyId.length > 64 || forbiddenKeys.has(familyId)) continue;
    if (typeof role !== 'string' || !cursorRoles.has(role)) continue;
    result[familyId] = role;
    count += 1;
    if (count >= 500) break;
  }
  return result;
}

function normalizePreferences(data = {}, previous = defaults) {
  const base = previous && typeof previous === 'object' ? previous : defaults;
  const next = {
    ...defaults,
    ...base,
    cardOrder: Array.isArray(base.cardOrder) ? normalizeCardOrder(base.cardOrder) : [],
    customCovers: base.customCovers && typeof base.customCovers === 'object' && !Array.isArray(base.customCovers)
      ? normalizeCustomCovers(base.customCovers)
      : {}
  };

  for (const key of booleanSettings) if (typeof data?.[key] === 'boolean') next[key] = data[key];
  if (Number.isInteger(data?.randomMinutes) && data.randomMinutes >= 1 && data.randomMinutes <= 1440)
    next.randomMinutes = data.randomMinutes;
  if (typeof data?.themeMode === 'string' && themeModes.has(data.themeMode)) next.themeMode = data.themeMode;
  if (typeof data?.language === 'string' && languages.has(data.language)) next.language = data.language;
  if (typeof data?.bgPreset === 'string' && bgPresets.has(data.bgPreset)) next.bgPreset = data.bgPreset;
  if (typeof data?.bgStart === 'string' && hexColorPattern.test(data.bgStart)) next.bgStart = data.bgStart;
  if (typeof data?.bgEnd === 'string' && hexColorPattern.test(data.bgEnd)) next.bgEnd = data.bgEnd;
  if (typeof data?.cardSize === 'string' && cardSizes.has(data.cardSize)) next.cardSize = data.cardSize;
  if (Array.isArray(data?.cardOrder)) next.cardOrder = normalizeCardOrder(data.cardOrder);
  if (data?.customCovers && typeof data.customCovers === 'object' && !Array.isArray(data.customCovers))
    next.customCovers = normalizeCustomCovers(data.customCovers);

  return next;
}

function loadPreferences(file) {
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...normalizePreferences(stored), windowsScanSeen: stored?.windowsScanSeen === true };
  }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return normalizePreferences();
    throw error;
  }
}

function savePreferences(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(temp, file);
}

function rotationDelay(minutes, result) {
  return result === 'blocked' ? Math.min(30000, minutes * minute) : minutes * minute;
}

module.exports = { defaults, normalizePreferences, loadPreferences, savePreferences, rotationDelay };
