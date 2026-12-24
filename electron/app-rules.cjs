'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const selfProcesses = new Set(['cursorstudio', 'electron']);

function normalizeProcessInput(value) {
  if (typeof value !== 'string') return null;
  let cleaned = value.trim().replace(/^["']|["']$/g, '');
  if (!cleaned || cleaned.length > 260 || /[\x00-\x1f]/.test(cleaned)) return null;
  const base = path.win32.basename(cleaned);
  if (!base || base === '.' || base === '..' || /[<>:"|?*]/.test(base)) return null;
  const withoutExt = base.toLowerCase().endsWith('.exe') ? base.slice(0, -4) : base;
  if (!withoutExt || withoutExt.length > 100) return null;
  const exe = base.toLowerCase().endsWith('.exe') ? base : base + '.exe';
  return { process: withoutExt.toLowerCase(), match: exe };
}

class AppRulesManager {
  constructor(file) {
    this.file = file;
    this.state = { enabled: false, restoreOnDesktop: true, rules: [] };
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const rules = [];
      const seen = new Set();
      if (Array.isArray(parsed?.rules)) {
        for (const item of parsed.rules) {
          const norm = normalizeProcessInput(item?.match || item?.process);
          if (!norm || typeof item?.familyId !== 'string' || !item.familyId || seen.has(norm.process)) continue;
          seen.add(norm.process);
          rules.push({
            id: typeof item.id === 'string' && item.id ? item.id : randomUUID().replaceAll('-', ''),
            match: norm.match,
            process: norm.process,
            label: typeof item.label === 'string' ? item.label.trim().slice(0, 60) : '',
            familyId: item.familyId,
            enabled: item.enabled !== false
          });
        }
      }
      this.state = {
        enabled: parsed?.enabled === true,
        restoreOnDesktop: parsed?.restoreOnDesktop !== false,
        rules
      };
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) {
        this.state = { enabled: false, restoreOnDesktop: true, rules: [] };
        return;
      }
      throw error;
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    fs.renameSync(temp, this.file);
  }

  setSettings({ enabled, restoreOnDesktop } = {}) {
    if (typeof enabled === 'boolean') this.state.enabled = enabled;
    if (typeof restoreOnDesktop === 'boolean') this.state.restoreOnDesktop = restoreOnDesktop;
    this.save();
    return this.snapshot();
  }

  upsertRule({ id, match, label = '', familyId, enabled = true } = {}) {
    const norm = normalizeProcessInput(match);
    if (!norm) throw new Error('请输入有效的程序名称（例如 Code.exe 或 GenshinImpact.exe）。');
    if (selfProcesses.has(norm.process)) throw new Error('不能为 Cursor Studio 自身设置联动规则。');
    if (typeof familyId !== 'string' || !familyId.trim()) throw new Error('请选择要切换的目标皮肤。');
    const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 60) : '';
    const existingById = id ? this.state.rules.find(r => r.id === id) : null;
    const duplicate = this.state.rules.find(r => r.process === norm.process && r !== existingById);
    if (duplicate) {
      duplicate.match = norm.match;
      duplicate.label = cleanLabel || duplicate.label;
      duplicate.familyId = familyId.trim();
      duplicate.enabled = enabled !== false;
    } else if (existingById) {
      existingById.match = norm.match;
      existingById.process = norm.process;
      existingById.label = cleanLabel;
      existingById.familyId = familyId.trim();
      existingById.enabled = enabled !== false;
    } else {
      if (this.state.rules.length >= 100) throw new Error('最多支持 100 条应用联动规则。');
      this.state.rules.push({
        id: randomUUID().replaceAll('-', ''),
        match: norm.match,
        process: norm.process,
        label: cleanLabel,
        familyId: familyId.trim(),
        enabled: enabled !== false
      });
    }
    this.save();
    return this.snapshot();
  }

  toggleRule(id, enabled) {
    const rule = this.state.rules.find(r => r.id === id);
    if (!rule) return this.snapshot();
    rule.enabled = Boolean(enabled);
    this.save();
    return this.snapshot();
  }

  deleteRule(id) {
    const next = this.state.rules.filter(r => r.id !== id);
    if (next.length !== this.state.rules.length) {
      this.state.rules = next;
      this.save();
    }
    return this.snapshot();
  }

  findMatch(event) {
    if (!event || event.isDesktop) return null;
    const process = typeof event.process === 'string' ? event.process.toLowerCase() : '';
    if (!process) return null;
    return this.state.rules.find(rule => rule.enabled && rule.process === process) || null;
  }

  snapshot() {
    return {
      enabled: this.state.enabled,
      restoreOnDesktop: this.state.restoreOnDesktop,
      rules: this.state.rules.map(rule => ({ ...rule }))
    };
  }
}

class AppSwitchController {
  constructor({ rulesManager, getThemes, getActiveState, canSwitch, applyTheme, undoSystem, onStatus = () => {}, debounceMs = 600 }) {
    this.rulesManager = rulesManager;
    this.getThemes = getThemes;
    this.getActiveState = getActiveState;
    this.canSwitch = canSwitch;
    this.applyTheme = applyTheme;
    this.undoSystem = undoSystem;
    this.onStatus = onStatus;
    this.debounceMs = debounceMs;
    this.timer = null;
    this.lastForeground = null;
    this.activeRuleId = null;
    this.baseline = null;
  }

  status() {
    const activeRule = this.activeRuleId ? this.rulesManager.state.rules.find(r => r.id === this.activeRuleId) || null : null;
    return {
      foreground: this.lastForeground,
      activeRuleId: this.activeRuleId,
      activeRuleLabel: activeRule ? (activeRule.label || activeRule.match) : ''
    };
  }

  resetOverride() {
    clearTimeout(this.timer);
    this.timer = null;
    this.activeRuleId = null;
    this.baseline = null;
    this.onStatus(this.status());
  }

  handleForeground(event) {
    if (!event || typeof event !== 'object') return;
    const process = typeof event.process === 'string' ? event.process.toLowerCase() : '';
    if (selfProcesses.has(process)) return;
    this.lastForeground = {
      process,
      exe: typeof event.exe === 'string' ? event.exe : '',
      title: typeof event.title === 'string' ? event.title : '',
      isDesktop: event.isDesktop === true
    };
    this.onStatus(this.status());
    if (!this.rulesManager.state.enabled) return;
    clearTimeout(this.timer);
    if (this.debounceMs <= 0) {
      this.evaluate();
    } else {
      this.timer = setTimeout(() => this.evaluate(), this.debounceMs);
    }
  }

  evaluate() {
    this.timer = null;
    if (!this.rulesManager.state.enabled || !this.lastForeground) return;
    if (!this.canSwitch()) return;

    const rule = this.rulesManager.findMatch(this.lastForeground);
    const themes = this.getThemes() || [];
    const current = this.getActiveState() || {};

    if (rule) {
      const target = themes.find(theme => theme.family === rule.familyId && theme.eligible !== false);
      if (!target) return;
      if (this.activeRuleId === rule.id && current.family === target.family) return;
      if (!this.activeRuleId) {
        this.baseline = { activeId: current.active || null, familyId: current.family || null };
      }
      this.activeRuleId = rule.id;
      this.onStatus(this.status());
      if (current.id !== target.id && current.active !== target.id) {
        this.applyTheme(target.id);
      }
      return;
    }

    if (this.activeRuleId && this.rulesManager.state.restoreOnDesktop) {
      const restore = this.baseline;
      this.activeRuleId = null;
      this.baseline = null;
      this.onStatus(this.status());
      if (restore?.activeId) {
        const prev = themes.find(t => t.id === restore.activeId || (restore.familyId && t.family === restore.familyId));
        if (prev && prev.eligible !== false) {
          this.applyTheme(prev.id);
          return;
        }
      }
      this.undoSystem();
    }
  }

  dispose() {
    clearTimeout(this.timer);
    this.timer = null;
  }
}

module.exports = { normalizeProcessInput, AppRulesManager, AppSwitchController };
