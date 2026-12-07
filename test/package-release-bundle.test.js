import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const packager = new URL('../scripts/package-release-bundle.mjs', import.meta.url);
const args = ['--tool', 'showdar-skills', '--bin-name', 'showdar', '--package-name',
  'showdar-skills', '--entry', 'bin/showdar.js', '--version', '0.19.1'];

test('portable packager rejects a stale selected Node version before touching its output', (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'showdar-release-node-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const entry = `
    Object.defineProperty(process.versions, 'node', { value: '24.19.0' });
    process.argv.splice(1, 0, 'package-release-bundle.mjs');
    await import(${JSON.stringify(packager.href)});
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', entry, '--', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env, NPM_CONFIG_CACHE: path.join(cwd, 'cache'),
      RELEASE_NODE_VERSION: '24.23.0', RELEASE_PLATFORM: process.platform, RELEASE_ARCH: process.arch,
    },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Selected Node 24\.19\.0 does not match required portable runtime 24\.23\.0/);
  assert.equal(existsSync(path.join(cwd, '.release')), false);
});
