'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { normalizeProcessInput, AppRulesManager, AppSwitchController } = require('./app-rules.cjs');
const { TrialManager } = require('./trial.cjs');
const { readLibraryRoleMap, stageMixSkin, cleanupMixStage } = require('./mix-skin.cjs');

async function withTempDir(action) {
  await fs.mkdir('dist', { recursive: true });
  const dir = await fs.mkdtemp(path.resolve('dist/v090-test-'));
  try { await action(dir); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}

test('AppRulesManager normalizes process names, persists rules, and rejects self-rules', async () => {
  await withTempDir(async dir => {
    const file = path.join(dir, 'app-rules.json');
    const manager = new AppRulesManager(file);

    assert.deepEqual(normalizeProcessInput('C:\\Games\\GenshinImpact.exe'), { process: 'genshinimpact', match: 'GenshinImpact.exe' });
    assert.deepEqual(normalizeProcessInput('code'), { process: 'code', match: 'code.exe' });
    assert.equal(normalizeProcessInput(''), null);

    manager.setSettings({ enabled: true, restoreOnDesktop: true });
    manager.upsertRule({ match: 'GenshinImpact.exe', label: '原神', familyId: 'fam-nahida' });
    manager.upsertRule({ match: 'Code.exe', label: 'VS Code', familyId: 'fam-minimal' });
    assert.throws(() => manager.upsertRule({ match: 'CursorStudio.exe', familyId: 'fam-1' }), /Cursor Studio/);

    const reloaded = new AppRulesManager(file);
    assert.equal(reloaded.state.enabled, true);
    assert.equal(reloaded.state.rules.length, 2);
    assert.equal(reloaded.findMatch({ process: 'genshinimpact', isDesktop: false }).familyId, 'fam-nahida');
    assert.equal(reloaded.findMatch({ process: 'genshinimpact', isDesktop: true }), null);

    const ruleId = reloaded.state.rules[0].id;
    reloaded.toggleRule(ruleId, false);
    assert.equal(reloaded.findMatch({ process: 'genshinimpact', isDesktop: false }), null);
    reloaded.deleteRule(ruleId);
    assert.equal(reloaded.state.rules.length, 1);
  });
});

test('AppSwitchController switches on matched foreground app, ignores self, and restores baseline on desktop', async () => {
  await withTempDir(async dir => {
    const manager = new AppRulesManager(path.join(dir, 'app-rules.json'));
    manager.setSettings({ enabled: true, restoreOnDesktop: true });
    manager.upsertRule({ match: 'Code.exe', label: 'VS Code', familyId: 'fam-code' });

    const applied = [];
    let undoCount = 0;
    let current = { active: 'theme-default', family: 'fam-default' };
    const themes = [
      { id: 'theme-default', family: 'fam-default', eligible: true },
      { id: 'theme-code', family: 'fam-code', eligible: true }
    ];

    const controller = new AppSwitchController({
      rulesManager: manager,
      getThemes: () => themes,
      getActiveState: () => current,
      canSwitch: () => true,
      applyTheme: id => {
        applied.push(id);
        const t = themes.find(x => x.id === id);
        current = { active: t.id, family: t.family };
      },
      undoSystem: () => { undoCount++; },
      debounceMs: 0
    });

    // Switch to VS Code -> applies theme-code
    controller.handleForeground({ process: 'code', exe: 'Code.exe', isDesktop: false });
    assert.deepEqual(applied, ['theme-code']);
    assert.equal(controller.status().activeRuleLabel, 'VS Code');

    // Focus Cursor Studio -> ignored, does not restore
    controller.handleForeground({ process: 'cursorstudio', exe: 'CursorStudio.exe', isDesktop: false });
    assert.deepEqual(applied, ['theme-code']);

    // Return to desktop -> restores baseline theme-default
    controller.handleForeground({ process: 'explorer', exe: 'explorer.exe', isDesktop: true });
    assert.deepEqual(applied, ['theme-code', 'theme-default']);
    assert.equal(controller.status().activeRuleId, null);
    assert.equal(undoCount, 0);
  });
});

test('TrialManager counts down and auto-reverts, or keeps when user confirms', async () => {
  const events = [];
  let appliedId = null;
  let undoCalls = 0;

  const trial = new TrialManager({
    applyTheme: id => { appliedId = id; return true; },
    undoSystem: () => { undoCalls++; return true; },
    onChange: state => events.push(state),
    tickMs: 15
  });

  // Auto-revert flow
  assert.equal(trial.start({ themeId: 't-nahida', themeName: '纳西妲', durationSeconds: 5 }), true);
  assert.equal(appliedId, 't-nahida');
  assert.equal(trial.snapshot().phase, 'applying');
  trial.onApplyResult(true);
  assert.equal(trial.snapshot().phase, 'active');

  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(undoCalls, 1);
  assert.equal(trial.snapshot().phase, 'reverting');
  trial.onBusyChanged(false);
  assert.equal(trial.snapshot().phase, 'idle');

  // Keep flow
  assert.equal(trial.start({ themeId: 't-furina', themeName: '芙宁娜', durationSeconds: 10 }), true);
  trial.onApplyResult(true);
  assert.equal(trial.keep(), true);
  assert.equal(trial.snapshot().phase, 'idle');
  assert.equal(undoCalls, 1);
  assert.equal(events[events.length - 1].outcome, 'kept');
  trial.dispose();
});

test('mix-skin stages mixed cursor roles from multiple themes with manifest.json and cleans up', async () => {
  await withTempDir(async dir => {
    const libraryRoot = path.join(dir, 'library');
    const idA = 'a'.repeat(32);
    const idB = 'b'.repeat(32);
    const bytesA = Buffer.from('fake-cur-arrow');
    const bytesB = Buffer.from('fake-ani-wait');
    const hashA = createHash('sha256').update(bytesA).digest('hex') + '.cur';
    const hashB = createHash('sha256').update(bytesB).digest('hex') + '.ani';

    await fs.mkdir(path.join(libraryRoot, idA), { recursive: true });
    await fs.mkdir(path.join(libraryRoot, idB), { recursive: true });
    await fs.writeFile(path.join(libraryRoot, idA, hashA), bytesA);
    await fs.writeFile(path.join(libraryRoot, idB, hashB), bytesB);
    await fs.writeFile(path.join(libraryRoot, idA, 'theme.json'), JSON.stringify({
      Id: idA, FamilyId: idA, Revision: 0, Name: '芙宁娜', Roles: { Arrow: hashA }, Files: { 'Arrow.cur': hashA }
    }));
    await fs.writeFile(path.join(libraryRoot, idB, 'theme.json'), JSON.stringify({
      Id: idB, FamilyId: idB, Revision: 0, Name: '纳西妲', Roles: { Wait: hashB }, Files: { 'Wait.ani': hashB }
    }));

    const roleMap = readLibraryRoleMap(libraryRoot, [{ id: idA }, { id: idB }]);
    assert.deepEqual(roleMap[idA], { Arrow: { animated: false } });
    assert.deepEqual(roleMap[idB], { Wait: { animated: true } });

    const staged = stageMixSkin({
      dataRoot: dir,
      libraryRoot,
      name: '芙宁娜 × 纳西妲',
      picks: {
        Arrow: { themeId: idA, roleId: 'Arrow' },
        Wait: { themeId: idB, roleId: 'Wait' },
        IBeam: null
      }
    });

    assert.equal(staged.count, 2);
    const manifest = JSON.parse(await fs.readFile(path.join(staged.stageDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.name, '芙宁娜 × 纳西妲');
    assert.deepEqual(manifest.roles, { Arrow: 'Arrow.cur', Wait: 'Wait.ani' });
    assert.deepEqual(await fs.readFile(path.join(staged.stageDir, 'Arrow.cur')), bytesA);
    assert.deepEqual(await fs.readFile(path.join(staged.stageDir, 'Wait.ani')), bytesB);

    cleanupMixStage(staged.stageDir);
    await new Promise(resolve => setTimeout(resolve, 30));
    await assert.rejects(fs.stat(staged.stageDir));

    // Rejects empty picks and invalid theme IDs
    assert.throws(() => stageMixSkin({ dataRoot: dir, libraryRoot, name: '空混搭', picks: {} }), /至少为 1 个/);
    assert.throws(() => stageMixSkin({ dataRoot: dir, libraryRoot, name: '恶意', picks: { Arrow: { themeId: '../etc' } } }), /找不到/);
  });
});
