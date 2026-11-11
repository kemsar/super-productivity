const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

require('ts-node/register/transpile-only');

const { evaluateElectronRuntimeVersion } = require(
  path.resolve(__dirname, 'electron-runtime-version-guard.ts'),
);

const withTempDir = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-electron-version-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('records the first runtime and permits the same runtime', () =>
  withTempDir((dir) => {
    const first = evaluateElectronRuntimeVersion(dir, '43.5.0');
    assert.equal(first.allowLaunch, true);
    assert.equal(first.reason, 'first-run');

    const same = evaluateElectronRuntimeVersion(dir, '43.5.0');
    assert.equal(same.allowLaunch, true);
    assert.equal(same.reason, 'same-version');
  }));

test('updates the marker on an upgrade', () =>
  withTempDir((dir) => {
    evaluateElectronRuntimeVersion(dir, '41.4.0');
    const upgrade = evaluateElectronRuntimeVersion(dir, '43.5.0');

    assert.equal(upgrade.allowLaunch, true);
    assert.equal(upgrade.reason, 'upgrade');
    assert.equal(fs.readFileSync(upgrade.markerPath, 'utf8').trim(), '43.5.0');
  }));

test('blocks a downgrade without replacing the newer marker', () =>
  withTempDir((dir) => {
    evaluateElectronRuntimeVersion(dir, '43.5.0');
    const downgrade = evaluateElectronRuntimeVersion(dir, '41.4.0');

    assert.equal(downgrade.allowLaunch, false);
    assert.equal(downgrade.reason, 'downgrade');
    assert.equal(downgrade.previousVersion, '43.5.0');
    assert.equal(fs.readFileSync(downgrade.markerPath, 'utf8').trim(), '43.5.0');
  }));

test('fails closed for an invalid marker', () =>
  withTempDir((dir) => {
    const marker = path.join(dir, '.electron-runtime-version');
    fs.writeFileSync(marker, 'not-a-version\n');

    const decision = evaluateElectronRuntimeVersion(dir, '43.5.0');
    assert.equal(decision.allowLaunch, false);
    assert.equal(decision.reason, 'invalid-marker');
    assert.equal(fs.readFileSync(marker, 'utf8').trim(), 'not-a-version');
  }));
