import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const ENGINE = '@rhemlet/engine';
export const EDITOR = '@rhemlet/editor';

// An npm scope is part of the identity. The same version can exist under the old name.
export function checkReleaseIdentity(manifest, lock) {
  for (const record of [manifest, lock, lock.packages['']]) {
    assert.equal(record?.name, EDITOR, `Selected ref must contain ${EDITOR}, found ${record?.name}`);
    assert.ok(manifest.version && record.version === manifest.version, 'Editor manifest and lockfile versions differ');
  }
  assert.ok(manifest.peerDependencies?.[ENGINE], `Missing ${ENGINE} peer`);
  return manifest.version;
}

export function checkEnginePin(manifest, lock, archive) {
  const ref = manifest.devDependencies?.[ENGINE];
  const pin = lock.packages[`node_modules/${ENGINE}`];
  assert.ok(pin?.version, `Missing ${ENGINE} lockfile entry`);
  assert.equal(pin.name ?? ENGINE, ENGINE, 'A package alias cannot stand in for the scoped engine');
  assert.equal(lock.packages[''].devDependencies?.[ENGINE], ref, 'Root lockfile pin differs from manifest');
  assert.equal(pin.resolved, ref, 'Resolved engine pin differs from manifest');
  const digest = createHash('sha256').update(archive).digest('hex').slice(0, 12);
  assert.equal(ref, `file:vendor/rhemlet-engine-${pin.version}-${digest}.tgz`, 'Incorrect scoped engine filename or digest');
  assert.equal(pin.integrity, 'sha512-' + createHash('sha512').update(archive).digest('base64'), 'Engine integrity differs from lockfile');
}

export function peerArchiveOverride(env) {
  return env.RHM_EDITOR_PEER_ARCHIVE || env.RMD_EDITOR_PEER_ARCHIVE;
}
