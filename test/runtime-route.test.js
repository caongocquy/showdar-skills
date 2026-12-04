import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildThinRoutePlan } from '../src/route-plan.js';
import { routeRequest, projectLifecycle, formatRoute } from '../src/runtime-route.js';
import { resolveIntentFromPrompt } from '../src/intent-resolver/index.js';
import { hashTree } from '../src/project.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin/showdar.js');
const run = (cwd, args, input) => spawnSync(process.execPath, [cli, 'route', ...args], { cwd, input, encoding: 'utf8' });

for (const [prompt, primary, advisor] of [
  ['Implement the approved feature', 'showdar-implement'],
  ['Investigate why the app crashes', 'showdar-debug'],
  ['Commit the task files', 'showdar-git'],
  ['Implement the approved feature and add regression tests', 'showdar-implement', 'showdar-test'],
  ['Implement the approved feature and review the code', 'showdar-implement', 'showdar-review'],
  ['Implement the approved feature and perform a security review', 'showdar-implement'],
]) test(`route canonical lifecycle: ${prompt}`, () => {
  const output = run(tmpdir(), ['--prompt', prompt, '--json']);
  assert.equal(output.status, 0, output.stderr);
  const result = JSON.parse(output.stdout);
  assert.equal(result.data.lifecycle.primary, primary);
  if (advisor) assert.ok(result.data.lifecycle.advisors.includes(advisor));
  assert.deepEqual(result.data.intent, resolveIntentFromPrompt(prompt).intent);
  assert.deepEqual(result.data.lifecycle.advisors, resolveIntentFromPrompt(prompt).advisors);
  assert.deepEqual(Object.keys(result.data.intent).sort(), ['action', 'evidence', 'mutation', 'object', 'phase', 'risks', 'secondaryActions']);
  for (const key of ['primaryCapability', 'resolverMeta', 'diagnostics', 'ActionCandidate', 'AuthorizedAction', 'requestFrame']) assert.ok(!output.stdout.includes(key));
});

for (const [prompt, domain] of [
  ['Explain insurance terminology', 'showdar-insurance-domain'],
  ['Implement underwriting and premium rating', 'showdar-insurance-workflows'],
  ['Review insurer API mapping and insurance UI terminology', 'showdar-insurance-review'],
  ['Explain thuật ngữ bảo hiểm', 'showdar-insurance-domain'],
]) test(`advisory domain: ${prompt}`, () => {
  const out = run(tmpdir(), ['--prompt', prompt, '--json']);
  assert.equal(out.status, 0, out.stderr);
  const data = JSON.parse(out.stdout).data;
  const canonical = resolveIntentFromPrompt(prompt);
  assert.ok(data.domain.matches.includes(domain));
  assert.equal(data.lifecycle.primary, canonical.primary.skill === 'showdar-build' ? 'showdar-implement' : canonical.primary.skill);
  assert.deepEqual(data.intent, canonical.intent);
});

test('availability observes managed native files; missing primary never substitutes', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'route-availability-'));
  try {
    const prompt = 'Investigate why the app crashes during underwriting';
    let out = JSON.parse(run(cwd, ['--prompt', prompt, '--json']).stdout);
    assert.equal(out.data.availability.managed, false);
    assert.equal(out.data.availability.missingLifecyclePrimary, null);
    const ids = ['showdar-implement', 'showdar-insurance-workflows'];
    for (const id of ids) {
      await mkdir(path.join(cwd, '.agents/skills', id), { recursive: true });
      await writeFile(path.join(cwd, '.agents/skills', id, 'SKILL.md'), 'fixture');
    }
    await writeFile(path.join(cwd, '.showdar.json'), JSON.stringify({ version: 2, skills: [...ids, 'showdar-debug'], files: ids.map(id => ({ path: `.agents/skills/${id}` })) }));
    out = JSON.parse(run(cwd, ['--prompt', prompt, '--json']).stdout);
    assert.equal(out.data.lifecycle.primary, 'showdar-debug');
    assert.equal(out.data.availability.missingLifecyclePrimary, true);
    assert.deepEqual(out.data.availability.missingDomainMatches, []);
    await rm(path.join(cwd, '.agents/skills/showdar-insurance-workflows'), { recursive: true });
    out = JSON.parse(run(cwd, ['--prompt', prompt, '--json']).stdout);
    assert.deepEqual(out.data.availability.missingDomainMatches, ['showdar-insurance-workflows']);
    const human = run(cwd, ['--prompt', prompt]);
    assert.match(human.stdout, /showdar add debug/);
    assert.match(human.stdout, /showdar add insurance-workflows/);
    await mkdir(path.join(cwd, '.agents/skills/showdar-debug'), { recursive: true });
    await writeFile(path.join(cwd, '.agents/skills/showdar-debug/SKILL.md'), 'fixture');
    const manifest = JSON.parse(await readFile(path.join(cwd, '.showdar.json')));
    manifest.files.push({ path: '.agents/skills/showdar-debug' });
    await writeFile(path.join(cwd, '.showdar.json'), JSON.stringify(manifest));
    out = JSON.parse(run(cwd, ['--prompt', prompt, '--json']).stdout);
    assert.equal(out.data.availability.missingLifecyclePrimary, false);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test('stdin, multiline Unicode and shell metacharacters remain inert and deterministic', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'route-input-'));
  try {
    const prompt = 'Implement bảo hiểm\n"quotes" `touch sentinel` ; $(touch sentinel) | & > sentinel';
    const outputs = Array.from({ length: 3 }, () => run(cwd, ['--stdin', '--json'], prompt));
    for (const out of outputs) assert.equal(out.status, 0, out.stderr);
    assert.equal(outputs[0].stdout, outputs[1].stdout);
    assert.equal(outputs[1].stdout, outputs[2].stdout);
    assert.equal(outputs[0].stdout, run(cwd, ['--prompt', prompt, '--json']).stdout);
    await assert.rejects(readFile(path.join(cwd, 'sentinel')), { code: 'ENOENT' });
    assert.match(run(cwd, ['--prompt', 'Implement feature']).stdout, /Lifecycle: showdar-implement/);
    for (const args of [[], ['--stdin', '--prompt', 'x'], ['--prompt'], ['--wat']]) {
      const out = run(cwd, [...args, '--json'], '');
      assert.notEqual(out.status, 0);
      assert.equal(JSON.parse(out.stdout).ok, false);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test('security advisor projection preserves the canonical thin route without adding authority', () => {
  const intent = resolveIntentFromPrompt('Implement approved feature').intent;
  const thin = buildThinRoutePlan({ ...intent, secondaryActions: ['security'] }, { primaryCapability: 'implement' });
  assert.deepEqual(projectLifecycle(thin), { primary: 'showdar-build', advisors: ['showdar-security'] });
});


test('malformed manifest and option-like prompt fail explicitly', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'route-invalid-'));
  try {
    await writeFile(path.join(cwd, '.showdar.json'), 'null');
    const out = run(cwd, ['--prompt', 'Implement feature', '--json']);
    assert.notEqual(out.status, 0);
    assert.equal(JSON.parse(out.stdout).ok, false);
    const helpData = run(cwd, ['--prompt', '--help', '--json']);
    assert.notEqual(helpData.status, 0);
    assert.equal(JSON.parse(helpData.stdout).ok, false);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});


test('availability checks recorded global satisfaction, missing advisors and workflow installs', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'route-global-'));
  const home = path.join(cwd, 'home');
  try {
    const ids = ['showdar-implement', 'showdar-feature'];
    for (const id of ids) {
      await mkdir(path.join(cwd, '.agents/skills', id), { recursive: true });
      await writeFile(path.join(cwd, '.agents/skills', id, 'SKILL.md'), 'fixture');
    }
    const relative = '.agents/skills/showdar-insurance-workflows';
    await mkdir(path.join(home, relative), { recursive: true });
    await writeFile(path.join(home, relative, 'SKILL.md'), 'fixture');
    await mkdir(path.join(home, '.showdar'));
    await writeFile(path.join(home, '.showdar/global.json'), JSON.stringify({ version: 2, skills: ['showdar-insurance-workflows'], files: [{ path: relative }] }));
    const files = await Promise.all(ids.map(async id => { const pathInProject = `.agents/skills/${id}`; return { path: pathInProject, hash: await hashTree(path.join(cwd, pathInProject)) }; }));
    await writeFile(path.join(cwd, '.showdar.json'), JSON.stringify({ version: 2, scope: 'project', ai: 'codex', skills: [...ids, 'showdar-insurance-workflows'], files, satisfiedByGlobal: [{ skill: 'showdar-insurance-workflows', path: relative }] }));
    const options = { prompt: 'Implement underwriting and add regression tests', cwd, home, packageRoot: root };
    let data = await routeRequest(options);
    assert.equal(data.availability.missingLifecyclePrimary, false);
    assert.deepEqual(data.availability.missingAdvisors, ['showdar-test']);
    assert.ok(data.availability.installed.includes('showdar-feature'));
    assert.deepEqual(data.availability.missingDomainMatches, []);
    await rm(path.join(home, relative), { recursive: true });
    data = await routeRequest(options);
    assert.deepEqual(data.availability.missingDomainMatches, ['showdar-insurance-workflows']);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test('availability discovers globally owned requested skills without cached project satisfaction', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'route-global-discovery-'));
  const home = path.join(cwd, 'home');
  try {
    const relative = '.agents/skills/showdar-implement';
    await mkdir(path.join(home, relative), { recursive: true });
    await writeFile(path.join(home, relative, 'SKILL.md'), 'fixture');
    await mkdir(path.join(home, '.showdar'));
    await writeFile(path.join(home, '.showdar/global.json'), JSON.stringify({
      version: 2, scope: 'global',
      skills: ['showdar-implement'],
      files: [{ path: relative, hash: await hashTree(path.join(home, relative)) }],
    }));
    await writeFile(path.join(cwd, '.showdar.json'), JSON.stringify({
      version: 2,
      ai: 'codex',
      skills: ['showdar-implement'],
      files: [],
      satisfiedByGlobal: [],
    }));

    const data = await routeRequest({
      prompt: 'Implement the approved feature', cwd, home, packageRoot: root,
    });
    assert.deepEqual(data.availability.installed, ['showdar-implement']);
    assert.equal(data.availability.missingLifecyclePrimary, false);

    await writeFile(path.join(home, '.showdar/global.json'), JSON.stringify({
      version: 2,
      skills: ['showdar-implement'],
      files: [],
    }));
    const unowned = await routeRequest({
      prompt: 'Implement the approved feature', cwd, home, packageRoot: root,
    });
    assert.deepEqual(unowned.availability.installed, []);
    assert.equal(unowned.availability.missingLifecyclePrimary, true);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

for (const scope of ['project', 'global']) {
  test(`implementation discovery requires corroborated ${scope} ownership across the rename`, async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'route-implementation-alias-'));
    const home = path.join(cwd, 'home');
    const options = { prompt: 'Implement the approved feature', cwd, home, packageRoot: root };
    const projectManifestPath = path.join(cwd, '.showdar.json');
    const owner = scope === 'global' ? home : cwd;
    const ownerManifestPath = scope === 'global' ? path.join(home, '.showdar/global.json') : projectManifestPath;
    const relative = '.agents/skills/showdar-build';
    try {
      // Create an old, correctly receipted native asset without using the new installer.
      const asset = path.join(owner, relative, 'SKILL.md');
      const original = '---\nname: showdar-build\n---\nLegacy implementation skill\n';
      await mkdir(path.dirname(asset), { recursive: true });
      await writeFile(asset, original);
      await mkdir(path.dirname(ownerManifestPath), { recursive: true });
      const owned = { path: relative, hash: await hashTree(path.dirname(asset)) };
      const project = { version: 2, scope: 'project', ai: 'codex', targets: ['codex'], skills: ['showdar-implement'], files: [] };
      await writeFile(projectManifestPath, JSON.stringify(project));
      const manifest = { ...project, scope, skills: scope === 'global' ? ['showdar-build'] : project.skills, files: [owned] };
      await writeFile(ownerManifestPath, JSON.stringify(manifest));

      async function assertAvailable(expected) {
        const data = await routeRequest(options);
        assert.equal(data.lifecycle.primary, 'showdar-implement');
        assert.deepEqual(data.availability.installed, expected ? ['showdar-implement'] : []);
        assert.equal(data.availability.missingLifecyclePrimary, !expected);
        assert.equal(data.availability.legacyImplementation, expected ? 'showdar-build' : undefined);
      }
      await assertAvailable(true);
      const response = spawnSync(process.execPath, [cli, 'route', '--prompt', options.prompt, '--json'],
        { cwd, env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
      assert.equal(response.status, 0, response.stderr);
      assert.deepEqual(JSON.parse(response.stdout).data.availability.installed, ['showdar-implement']);

      await writeFile(asset, original + '\nmodified\n');
      await assertAvailable(false);
      await writeFile(asset, original);
      await writeFile(ownerManifestPath, JSON.stringify({ ...manifest, files: [] }));
      await assertAvailable(false);

      const falsePath = 'foreign/skills/showdar-build';
      await mkdir(path.join(owner, falsePath), { recursive: true });
      await writeFile(path.join(owner, falsePath, 'SKILL.md'), original);
      await writeFile(ownerManifestPath, JSON.stringify({ ...manifest, files: [{ ...owned, path: falsePath }] }));
      await assertAvailable(false);

      await writeFile(ownerManifestPath, JSON.stringify({ ...manifest, files: [owned, owned] }));
      await assertAvailable(false);

      await writeFile(ownerManifestPath, JSON.stringify(manifest));
      await rm(path.join(owner, relative), { recursive: true });
      await symlink(path.join(owner, falsePath), path.join(owner, relative), 'junction');
      await assert.rejects(routeRequest(options), /symlink|symbolic/i);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
}

test('human route output names the legacy loader only for a verified canonical implementation route', () => {
  const data = {
    lifecycle: { primary: 'showdar-implement', advisors: [] },
    domain: { matches: [] },
    intent: { mutation: 'local-write' },
    availability: {
      managed: true, installed: ['showdar-implement'], missingLifecyclePrimary: false,
      legacyImplementation: 'showdar-build',
    },
  };
  assert.match(formatRoute(data), /Load the installed implementation skill as showdar-build/);
  for (const changed of [
    { ...data, lifecycle: { ...data.lifecycle, primary: 'showdar-debug' },
      availability: { ...data.availability, installed: ['showdar-debug', 'showdar-implement'] } },
    { ...data, availability: { ...data.availability, missingLifecyclePrimary: true } },
    { ...data, availability: { ...data.availability, installed: [] } },
    { ...data, availability: { ...data.availability, legacyImplementation: 'foreign-skill' } },
  ]) {
    assert.doesNotMatch(formatRoute(changed), /Load the installed implementation skill/);
  }
});

test('a legacy project selection can load its globally replaced canonical implementation', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'route-global-replaced-'));
  const home = path.join(cwd, 'home');
  const asset = '.agents/skills/showdar-implement';
  const manifestPath = path.join(home, '.showdar/global.json');
  const options = { prompt: 'Implement the approved feature', cwd, home, packageRoot: root };
  try {
    await mkdir(path.join(home, asset), { recursive: true });
    await writeFile(path.join(home, asset, 'SKILL.md'), '---\nname: showdar-implement\n---\n');
    await mkdir(path.dirname(manifestPath));
    await writeFile(manifestPath, JSON.stringify({
      version: 2, scope: 'global', skills: ['showdar-implement'], files: [{ path: asset, hash: await hashTree(path.join(home, asset)) }],
    }));
    await writeFile(path.join(cwd, '.showdar.json'), JSON.stringify({
      version: 2, ai: 'codex', skills: ['showdar-build'], files: [], satisfiedByGlobal: [
        { skill: 'showdar-build', target: 'codex', path: '.agents/skills/showdar-build' },
      ],
    }));
    const replaced = await routeRequest(options);
    assert.deepEqual(replaced.availability.installed, ['showdar-implement']);
    assert.equal(replaced.availability.missingLifecyclePrimary, false);
    assert.equal(replaced.availability.legacyImplementation, undefined);
    await writeFile(path.join(home, asset, 'SKILL.md'), 'changed since the global install');
    const modified = await routeRequest(options);
    assert.deepEqual(modified.availability.installed, []);
    assert.equal(modified.availability.missingLifecyclePrimary, true);

    await writeFile(path.join(cwd, '.showdar.json'), JSON.stringify({
      version: 2, scope: 'project', ai: 'codex', skills: ['showdar-implement'], files: [],
      satisfiedByGlobal: [{ skill: 'showdar-implement', target: 'codex', path: asset }],
    }));
    const exactButModified = await routeRequest(options);
    assert.equal(exactButModified.availability.missingLifecyclePrimary, true);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
