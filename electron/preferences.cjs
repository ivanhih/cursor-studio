'use strict';

const fs = require('node:fs');
const path = require('node:path');

const defaults = Object.freeze({ launchAtLogin: false, randomEnabled: false, randomMinutes: 60, autoUpdate: true });
const booleanSettings = ['launchAtLogin', 'randomEnabled', 'autoUpdate'];
const minute = 60000;

function normalizePreferences(data = {}, previous = defaults) {
  const next = { ...previous };
  for (const key of booleanSettings) if (typeof data?.[key] === 'boolean') next[key] = data[key];
  if (Number.isInteger(data?.randomMinutes) && data.randomMinutes >= 1 && data.randomMinutes <= 1440)
    next.randomMinutes = data.randomMinutes;
  return next;
}

function loadPreferences(file) {
  try { return normalizePreferences(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return { ...defaults };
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
