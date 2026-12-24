'use strict';

const bindings = [
  ['Ctrl+Alt+Left', 'previous'],
  ['Ctrl+Alt+Right', 'next'],
  ['Ctrl+Alt+Home', 'reset']
];

function createShortcuts(globalShortcut, dispatch) {
  const owned = new Set();

  function release(accelerators) {
    for (const accelerator of accelerators) {
      try {
        globalShortcut.unregister(accelerator);
        owned.delete(accelerator);
      } catch {
        // Keep ownership so disable() can retry a failed cleanup.
      }
    }
  }

  function enable() {
    const added = [];
    for (const [accelerator, action] of bindings) {
      if (owned.has(accelerator)) continue;
      let success;
      try {
        success = globalShortcut.register(accelerator, () => dispatch(action));
      } catch {
        success = false;
      }
      if (!success) {
        release(added);
        return `无法注册全局快捷键 ${accelerator}，可能已被其他应用占用，请关闭冲突应用后重试。`;
      }
      owned.add(accelerator);
      added.push(accelerator);
    }
    return '';
  }

  function disable() {
    release(owned);
  }

  return { enable, disable };
}

module.exports = { createShortcuts };
