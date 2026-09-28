import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyCompatibilityPatch,
  checkCompatibilityPatch,
  HOST_PACKAGE_NAME,
  ORIGINAL_FRAGMENT,
  PATCHED_FRAGMENT,
  restoreCompatibilityPatch,
  SUPPORTED_HOST_VERSION,
} from '../scripts/compat.mjs';

function makeHostFixture(t, { version = SUPPORTED_HOST_VERSION, bundle } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-organizer-compat-'));
  const temporaryRoot = path.resolve(os.tmpdir());
  const resolvedRoot = path.resolve(root);
  assert.ok(resolvedRoot.startsWith(`${temporaryRoot}${path.sep}`), 'fixture lives under the OS temp directory');
  t.after(() => fs.rmSync(resolvedRoot, { recursive: true, force: true }));

  const lib = path.join(root, 'lib');
  fs.mkdirSync(lib);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: HOST_PACKAGE_NAME, version }));
  const bundlePath = path.join(lib, 'client.js');
  const initialBundle = bundle ?? `window.__ModuleLoader__.load({\n${ORIGINAL_FRAGMENT}\n});\n`;
  fs.writeFileSync(bundlePath, initialBundle);
  return { root, bundlePath, initialBundle, backupPath: `${bundlePath}.chat-organizer-0.2.7.bak` };
}

test('compat patch targets the rc.2 conversation client fragment and restores its exact backup', (t) => {
  const fixture = makeHostFixture(t);
  assert.equal(checkCompatibilityPatch(fixture.root).state, 'not-applied');

  const applied = applyCompatibilityPatch(fixture.root);
  assert.equal(applied.state, 'applied');
  assert.equal(applied.changed, true);
  assert.equal(fs.readFileSync(fixture.backupPath, 'utf8'), fixture.initialBundle);
  assert.equal(fs.readFileSync(fixture.bundlePath, 'utf8').includes(PATCHED_FRAGMENT), true);
  assert.equal(fs.readFileSync(fixture.bundlePath, 'utf8').includes(ORIGINAL_FRAGMENT), false);
  assert.equal(checkCompatibilityPatch(fixture.root).state, 'applied');
  assert.equal(applyCompatibilityPatch(fixture.root).changed, false, 'apply is idempotent');

  const restored = restoreCompatibilityPatch(fixture.root);
  assert.equal(restored.state, 'restored');
  assert.equal(restored.changed, true);
  assert.equal(fs.readFileSync(fixture.bundlePath, 'utf8'), fixture.initialBundle);
  assert.equal(fs.existsSync(fixture.backupPath), true, 'restore keeps the recovery copy');
  assert.equal(restoreCompatibilityPatch(fixture.root).changed, false, 'restore is idempotent');
});

test('compat patch fails closed on an unverified host package version', (t) => {
  const fixture = makeHostFixture(t, { version: '0.1.5-rc.1' });
  assert.throws(() => applyCompatibilityPatch(fixture.root), /только 0\.1\.5-rc\.2/);
  assert.equal(fs.readFileSync(fixture.bundlePath, 'utf8'), fixture.initialBundle);
  assert.equal(fs.existsSync(fixture.backupPath), false);
});

test('compat patch fails closed when the source fragment is missing or ambiguous', (t) => {
  const fixture = makeHostFixture(t, { bundle: `before\n${ORIGINAL_FRAGMENT}\nafter\n${ORIGINAL_FRAGMENT}\n` });
  assert.throws(() => applyCompatibilityPatch(fixture.root), /original=2, patched=0/);
  assert.equal(fs.readFileSync(fixture.bundlePath, 'utf8'), fixture.initialBundle);
  assert.equal(fs.existsSync(fixture.backupPath), false);

  const missing = makeHostFixture(t, { bundle: 'window.__ModuleLoader__.load({ id: "unknown" });\n' });
  assert.throws(() => applyCompatibilityPatch(missing.root), /original=0, patched=0/);
  assert.equal(fs.readFileSync(missing.bundlePath, 'utf8'), missing.initialBundle);
});

test('compat patch accepts only the expected package identity', (t) => {
  const fixture = makeHostFixture(t);
  fs.writeFileSync(path.join(fixture.root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/other-package', version: SUPPORTED_HOST_VERSION }));
  assert.throws(() => checkCompatibilityPatch(fixture.root), /Ожидался @deepseek-ai\/dsh-client-ui-conversation/);
});
