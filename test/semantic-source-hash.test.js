import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { hashSemanticSource, canonicalSemanticFileList, SEMANTIC_SOURCE_FIXED_PREFIX, SEMANTIC_SOURCE_RESOLVER_DIR, SEMANTIC_SOURCE_FRAME_DIR, SEMANTIC_SOURCE_AUTHORITY_DIR, SEMANTIC_SOURCE_PROJECTORS_DIR } from '../scripts/semantic-source-hash.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// Phase 6F T21 legacy removal semantic-source hash (roll-forward at T21 completion:
// PRIMARY_SELECTION_RULES removed from structural path, legacy ownership machinery
// removed, thin route now requires primaryCapability; final freeze SHA is still
// recorded at T22). Guards the freeze: any semantic production change must go
// through a new freeze cycle, never a silent edit.
const FROZEN_SEMANTIC_SOURCE_SHA256 = '5c19f780a976a73a3907ac6b75e76fa00c3ae9782a58e21ba4e46bd40056050d';

// T19: every new authoritative frame/projector module must be inside the hash.
const EXPECTED_FRAME_FILES = [
  'src/intent-resolver/frame/action-frame.js',
  'src/intent-resolver/frame/clause-frame.js',
  'src/intent-resolver/frame/relations.js',
  'src/intent-resolver/frame/request-frame.js',
  'src/intent-resolver/frame/surface-map.js',
];

// T13: authority modules are authoritative semantic source.
const EXPECTED_AUTHORITY_FILES = [
  'src/intent-resolver/frame/authority/adjudicator.js',
  'src/intent-resolver/frame/authority/candidate.js',
  'src/intent-resolver/frame/authority/diagnostics.js',
  'src/intent-resolver/frame/authority/evidence.js',
  'src/intent-resolver/frame/authority/index.js',
  'src/intent-resolver/frame/authority/projectors.js',
  'src/intent-resolver/frame/authority/relations.js',
  'src/intent-resolver/frame/authority/shadow.js',
  'src/intent-resolver/frame/authority/types.js',
];

const EXPECTED_PROJECTOR_FILES = [
  'src/intent-resolver/frame/projectors/constraints.js',
  'src/intent-resolver/frame/projectors/metadata.js',
];

test('canonical file list is fixed prefix + resolver files + frame/ group + projectors/ group', () => {
  const files = canonicalSemanticFileList(repoRoot);
  assert.deepEqual(files.slice(0, 4), [...SEMANTIC_SOURCE_FIXED_PREFIX]);
  const rest = files.slice(4);
  const resolverFiles = rest.filter(
    (f) => f.startsWith(`${SEMANTIC_SOURCE_RESOLVER_DIR}/`) && !f.startsWith(`${SEMANTIC_SOURCE_FRAME_DIR}/`),
  );
  assert.ok(resolverFiles.length >= 12);
  assert.ok(resolverFiles.every((f) => /^src\/intent-resolver\/[^/]+\.js$/.test(f)));
  const frameFiles = rest.filter(
    (f) => f.startsWith(`${SEMANTIC_SOURCE_FRAME_DIR}/`) && !f.startsWith(`${SEMANTIC_SOURCE_AUTHORITY_DIR}/`) && !f.startsWith(`${SEMANTIC_SOURCE_PROJECTORS_DIR}/`),
  );
  const authorityFiles = rest.filter(
    (f) => f.startsWith(`${SEMANTIC_SOURCE_AUTHORITY_DIR}/`),
  );
  const projectorFiles = rest.filter((f) => f.startsWith(`${SEMANTIC_SOURCE_PROJECTORS_DIR}/`));
  assert.deepEqual(frameFiles, EXPECTED_FRAME_FILES);
  assert.deepEqual(authorityFiles, EXPECTED_AUTHORITY_FILES);
  assert.deepEqual(projectorFiles, EXPECTED_PROJECTOR_FILES);
  assert.deepEqual(files, [
    ...SEMANTIC_SOURCE_FIXED_PREFIX,
    ...resolverFiles,
    ...EXPECTED_FRAME_FILES,
    ...EXPECTED_AUTHORITY_FILES,
    ...EXPECTED_PROJECTOR_FILES,
  ]);
});

test('canonical file list ordering is deterministic and shuffle-insensitive', () => {
  const first = canonicalSemanticFileList(repoRoot);
  const second = canonicalSemanticFileList(repoRoot);
  assert.deepEqual(first, second);
  const rest = first.slice(4);
  const groups = [
    rest.filter((f) => !f.startsWith(`${SEMANTIC_SOURCE_FRAME_DIR}/`)),
    rest.filter((f) => f.startsWith(`${SEMANTIC_SOURCE_FRAME_DIR}/`) && !f.startsWith(`${SEMANTIC_SOURCE_AUTHORITY_DIR}/`) && !f.startsWith(`${SEMANTIC_SOURCE_PROJECTORS_DIR}/`)),
    rest.filter((f) => f.startsWith(`${SEMANTIC_SOURCE_AUTHORITY_DIR}/`)),
    rest.filter((f) => f.startsWith(`${SEMANTIC_SOURCE_PROJECTORS_DIR}/`)),
  ];
  for (const group of groups) assert.deepEqual([...group].sort(), group);
});

test('semantic-source hash fails when a listed file is missing', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'semantic-hash-'));
  try {
    mkdirSync(join(tmpRoot, SEMANTIC_SOURCE_RESOLVER_DIR), { recursive: true });
    mkdirSync(join(tmpRoot, SEMANTIC_SOURCE_FRAME_DIR), { recursive: true });
    mkdirSync(join(tmpRoot, SEMANTIC_SOURCE_AUTHORITY_DIR), { recursive: true });
    mkdirSync(join(tmpRoot, SEMANTIC_SOURCE_PROJECTORS_DIR), { recursive: true });
    assert.throws(() => hashSemanticSource(tmpRoot), /semantic source file missing/);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// T17 final: contract-primary regression fixes + orphaned frame/shadow.js
// deletion (zero importers, imported deleted 6F projectors). Final SHA below.
// The structural router's unused scoring chain was removed without changing route behavior.
// Q01 AUD-01 freeze cycle: reviewed bounded Vietnamese projection replaces the
// previous c52b97c pin, kept in Q01-IMPLEMENTATION.md with its historical evidence.
const Q01_SEMANTIC_SOURCE_SHA256 = 'd279ba60315fb2796a1202d752499a73fbc594454dc0195e89779d7454c85fd2';

test('semantic-source hash is deterministic and matches the Q01 ownership freeze', () => {
  const first = hashSemanticSource(repoRoot);
  const second = hashSemanticSource(repoRoot);
  const expectedCount = 4 + 13 + EXPECTED_FRAME_FILES.length + EXPECTED_AUTHORITY_FILES.length + EXPECTED_PROJECTOR_FILES.length;
  assert.equal(first.files.length, expectedCount);
  assert.ok(first.files.some(({ file }) => file === 'src/intent-resolver/vietnamese-request.js'));
  assert.deepEqual(first, second);
  for (const entry of first.files) assert.match(entry.sha256, /^[0-9a-f]{64}$/);
  assert.equal(first.combined, Q01_SEMANTIC_SOURCE_SHA256);
});
