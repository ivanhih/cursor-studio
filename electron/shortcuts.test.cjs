'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createShortcuts } = require('./shortcuts.cjs');

const accelerators = ['Ctrl+Alt+Left', 'Ctrl+Alt+Right', 'Ctrl+Alt+Home'];
const foreignShortcut = 'Ctrl+Shift+F9';

function fakeGlobalShortcut(beforeRegister = () => {}) {
  const callbacks = new Map();
  const registrations = [];
  const unregistrations = [];
  return {
    callbacks, registrations, unregistrations,
    register(accelerator, callback) {
      registrations.push(accelerator);
      if (beforeRegister(accelerator) === false || callbacks.has(accelerator)) return false;
      callbacks.set(accelerator, callback);
      return true;
    },
    unregister(accelerator) {
      unregistrations.push(accelerator);
      callbacks.delete(accelerator);
    }
  };
}

test('registers once and dispatches the matching shortcut actions', () => {
  const api = fakeGlobalShortcut();
  const actions = [];
  const shortcuts = createShortcuts(api, action => actions.push(action));
  assert.equal(shortcuts.enable(), '');
  assert.deepEqual(api.registrations, accelerators);
  assert.equal(shortcuts.enable(), '');
  assert.deepEqual(api.registrations, accelerators);
  assert.deepEqual(actions, []);
  for (const accelerator of accelerators) api.callbacks.get(accelerator)();
  assert.deepEqual(actions, ['previous', 'next', 'reset']);
  assert.deepEqual(api.unregistrations, []);
});

test('disable is idempotent, preserves unrelated shortcuts, and permits re-enabling', () => {
  const api = fakeGlobalShortcut();
  const foreignCallback = () => {};
  api.callbacks.set(foreignShortcut, foreignCallback);
  const shortcuts = createShortcuts(api, () => {});
  shortcuts.disable();
  assert.deepEqual(api.unregistrations, []);
  assert.equal(shortcuts.enable(), '');
  shortcuts.disable();
  shortcuts.disable();
  assert.deepEqual(api.unregistrations, accelerators);
  assert.deepEqual([...api.callbacks], [[foreignShortcut, foreignCallback]]);
  assert.equal(shortcuts.enable(), '');
  assert.deepEqual(api.registrations, [...accelerators, ...accelerators]);
  assert.deepEqual([...api.callbacks.keys()], [foreignShortcut, ...accelerators]);
  shortcuts.disable();
  assert.deepEqual(api.unregistrations, [...accelerators, ...accelerators]);
  assert.deepEqual([...api.callbacks], [[foreignShortcut, foreignCallback]]);
});

for (const failure of ['conflict', 'exception']) {
  for (const [index, failed] of accelerators.entries()) {
    test(`${failure} at ${failed} rolls back only successful new registrations`, () => {
      let shouldThrow = failure === 'exception';
      const api = fakeGlobalShortcut(accelerator => {
        if (shouldThrow && accelerator === failed) throw new Error('Native registration failed');
      });
      api.callbacks.set(foreignShortcut, () => {});
      if (failure === 'conflict') api.callbacks.set(failed, () => {});
      const existing = [...api.callbacks];
      const shortcuts = createShortcuts(api, () => {});
      const error = shortcuts.enable();
      assert.equal(typeof error, 'string');
      assert.match(error, /快捷键/);
      assert.ok(error.includes(failed));
      assert.deepEqual(api.registrations, accelerators.slice(0, index + 1));
      assert.deepEqual(api.unregistrations, accelerators.slice(0, index));
      assert.deepEqual([...api.callbacks], existing);
      shortcuts.disable();
      assert.deepEqual(api.unregistrations, accelerators.slice(0, index));
      shouldThrow = false;
      api.callbacks.delete(failed);
      assert.equal(shortcuts.enable(), '');
      assert.deepEqual([...api.callbacks.keys()], [foreignShortcut, ...accelerators]);
    });
  }
}
