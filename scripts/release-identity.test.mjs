import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { checkEnginePin, checkReleaseIdentity, EDITOR, ENGINE, peerArchiveOverride } from './release-identity.mjs';

function fixture() {
  const bytes = Buffer.from('candidate fixture');
  const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  const ref = `file:vendor/rhemlet-engine-0.12.2-${digest}.tgz`;
  const pkg = { name: EDITOR, version: '0.5.2', peerDependencies: { [ENGINE]: '^0.12.2' }, devDependencies: { [ENGINE]: ref } };
  const pin = { version: '0.12.2', resolved: ref, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
  const lock = { name: pkg.name, version: pkg.version, packages: { '': structuredClone(pkg), [`node_modules/${ENGINE}`]: pin } };
  return { bytes, pkg, lock, pin };
}

test('accepts matching scoped release identities and a content-addressed engine pin', () => {
  const { pkg, lock, bytes } = fixture();
  assert.equal(checkReleaseIdentity(pkg, lock), '0.5.2');
  checkEnginePin(pkg, lock, bytes);
});
test('rejects a same-version unscoped editor or stale lock root', () => {
  const { pkg, lock } = fixture();
  assert.throws(() => checkReleaseIdentity({ ...pkg, name: 'reactive-md-editor' }, lock), /Selected ref/);
  lock.packages[''].name = 'reactive-md-editor';
  assert.throws(() => checkReleaseIdentity(pkg, lock), /Selected ref/);
});
test('rejects a stale unscoped peer declaration', () => {
  const { pkg, lock } = fixture();
  pkg.peerDependencies = { 'reactive-md': '^0.12.2' };
  assert.throws(() => checkReleaseIdentity(pkg, lock), /Missing @rhemlet/);
});
test('rejects a same-version legacy engine alias', () => {
  const { pkg, lock, pin, bytes } = fixture();
  pin.name = 'reactive-md';
  assert.throws(() => checkEnginePin(pkg, lock, bytes), /alias/);
});
test('rejects a renamed tarball, changed bytes, stale resolution or stale integrity', () => {
  const { pkg, lock, pin, bytes } = fixture();
  assert.throws(() => checkEnginePin(pkg, lock, Buffer.from('different archive')), /digest/);
  pin.integrity += 'x';
  assert.throws(() => checkEnginePin(pkg, lock, bytes), /integrity/);
  pin.resolved = 'file:vendor/reactive-md-0.12.2.tgz';
  assert.throws(() => checkEnginePin(pkg, lock, bytes), /Resolved engine pin/);
  pkg.devDependencies[ENGINE] = lock.packages[''].devDependencies[ENGINE] = pin.resolved;
  assert.throws(() => checkEnginePin(pkg, lock, bytes), /scoped engine filename/);
});
test('honors the historical peer archive override, preferring the new variable', () => {
  assert.equal(peerArchiveOverride({}), undefined);
  assert.equal(peerArchiveOverride({ RMD_EDITOR_PEER_ARCHIVE: 'a.tgz' }), 'a.tgz');
  assert.equal(peerArchiveOverride({ RMD_EDITOR_PEER_ARCHIVE: 'a.tgz', RHM_EDITOR_PEER_ARCHIVE: 'b.tgz' }), 'b.tgz');
});
