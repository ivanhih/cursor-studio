'use strict';

class TrialManager {
  constructor({ applyTheme, undoSystem, onChange = () => {}, tickMs = 1000 }) {
    this.applyTheme = applyTheme;
    this.undoSystem = undoSystem;
    this.onChange = onChange;
    this.tickMs = tickMs;
    this.timer = null;
    this.state = { phase: 'idle', themeId: '', themeName: '', duration: 15, remaining: 0 };
  }

  get isActive() {
    return this.state.phase !== 'idle';
  }

  snapshot() {
    return { ...this.state };
  }

  emit(extra = {}) {
    this.onChange({ ...this.state, ...extra });
  }

  start({ themeId, themeName, durationSeconds = 15 }) {
    if (this.isActive || !themeId) return false;
    const duration = Math.max(5, Math.min(60, Number(durationSeconds) || 15));
    this.state = { phase: 'applying', themeId, themeName: themeName || '皮肤', duration, remaining: duration };
    this.emit();
    if (!this.applyTheme(themeId)) {
      this.state = { phase: 'idle', themeId: '', themeName: '', duration: 15, remaining: 0 };
      this.emit({ outcome: 'failed' });
      return false;
    }
    return true;
  }

  onApplyResult(applied) {
    if (this.state.phase !== 'applying') return;
    if (!applied) {
      this.state = { phase: 'idle', themeId: '', themeName: '', duration: 15, remaining: 0 };
      this.emit({ outcome: 'failed' });
      return;
    }
    this.state.phase = 'active';
    this.state.remaining = this.state.duration;
    this.emit();
    this.timer = setInterval(() => {
      if (this.state.phase !== 'active') {
        clearInterval(this.timer);
        this.timer = null;
        return;
      }
      this.state.remaining -= 1;
      if (this.state.remaining <= 0) {
        this.state.remaining = 0;
        this.revert();
      } else {
        this.emit();
      }
    }, this.tickMs);
  }

  keep() {
    if (this.state.phase !== 'active') return false;
    clearInterval(this.timer);
    this.timer = null;
    const keptName = this.state.themeName;
    this.state = { phase: 'idle', themeId: '', themeName: '', duration: 15, remaining: 0 };
    this.emit({ outcome: 'kept', lastThemeName: keptName });
    return true;
  }

  revert() {
    if (this.state.phase !== 'active' && this.state.phase !== 'applying') return false;
    clearInterval(this.timer);
    this.timer = null;
    const revertedName = this.state.themeName;
    this.state = { ...this.state, phase: 'reverting', remaining: 0 };
    this.emit();
    const sent = this.undoSystem();
    if (!sent) {
      this.state = { phase: 'idle', themeId: '', themeName: '', duration: 15, remaining: 0 };
      this.emit({ outcome: 'reverted', lastThemeName: revertedName });
    }
    return true;
  }

  onBusyChanged(busy) {
    if (this.state.phase === 'reverting' && !busy) {
      const revertedName = this.state.themeName;
      this.state = { phase: 'idle', themeId: '', themeName: '', duration: 15, remaining: 0 };
      this.emit({ outcome: 'reverted', lastThemeName: revertedName });
    }
  }

  dispose() {
    clearInterval(this.timer);
    this.timer = null;
  }
}

module.exports = { TrialManager };
