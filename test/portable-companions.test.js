import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_SKILLS, COMPANION_SKILLS, SKILLS, getPrimitive, getSkill, isWorkflowSkill, resolveProfile } from '../src/catalog.js';
import { initProject, initGlobal, globalManifestPath, addSkill, addSkills, inspectProject, hashTree, addPack, addWorkflow } from '../src/project.js';
import { validateSkillDirectory } from '../src/validate.js';
import { renderShowdarInstruction } from '../src/adapter-renderers.js';
import { createPackScaffold } from '../src/pack-scaffold.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'showdar-companion-'));
  const projectRoot = path.join(root, 'project');
  const homeRoot = path.join(root, 'home');
  await mkdir(projectRoot, { recursive: true });
  await mkdir(homeRoot, { recursive: true });
  return { root, projectRoot, homeRoot };
}

function hashFile(text) {
  return createHash('sha256').update('').update('\0').update(text).update('\0').digest('hex');
}

async function seedLegacy({ projectRoot }) {
  const legacy = path.join(projectRoot, '.cursor', 'commands', 'showdar-setup.md');
  await mkdir(path.dirname(legacy), { recursive: true });
  const content = 'Legacy setup command\n';
  await writeFile(legacy, content);
  const manifestPath = path.join(projectRoot, '.showdar.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.files.push({ path: '.cursor/commands/showdar-setup.md', hash: hashFile(content) });
  manifest.commands.push({ target: 'cursor', name: 'showdar-setup', path: '.cursor/commands/showdar-setup.md' });
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  return { legacy, manifestPath };
}

test('companions are installable first-class skills without changing lifecycle primitive membership', () => {
  assert.equal(SKILLS.length, 18);
  assert.equal(COMPANION_SKILLS.length, 4);
  assert.equal(ALL_SKILLS.length, 26);
  assert.ok(resolveProfile('full').includes('showdar-setup'));
  for (const skill of COMPANION_SKILLS) {
    assert.equal(getSkill(skill.id)?.kind, 'companion');
    assert.equal(getPrimitive(skill.id), null);
    assert.equal(isWorkflowSkill(skill.id), false);
  }
});

test('companion SKILL.md artifacts satisfy native portable format and approval guidance', async () => {
  for (const skill of COMPANION_SKILLS) {
    const dir = path.join(packageRoot, 'skills', skill.id);
    const result = await validateSkillDirectory(dir);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    const markdown = await readFile(path.join(dir, 'SKILL.md'), 'utf8');
    assert.match(markdown, /approval/i);
    assert.match(markdown, /CLI is unavailable|without any Showdar executable|skills-only/);
  }
  const refine = await readFile(path.join(packageRoot, 'skills/showdar-brainstorm/SKILL.md'), 'utf8');
  assert.match(refine, /whole.*spec|complete.*spec/i);
  const feature = await readFile(path.join(packageRoot, 'skills/showdar-feature/SKILL.md'), 'utf8');
  assert.match(feature, /Conditional refinement gate/);
});

test('native Cursor setup is installed without a colliding custom slash command', async () => {
  const f = await fixture();
  try {
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'developer', ai: 'cursor', skillIds: resolveProfile('developer'), packageVersion: '0.16.0' });
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-setup/SKILL.md'));
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-brainstorm/SKILL.md'));
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-domain-model/SKILL.md'));
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-tdd/SKILL.md'));
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-tdd/references/red-green-refactor.md'));
    await assert.rejects(access(path.join(f.projectRoot, '.cursor/commands/showdar-setup.md')));
    assert.equal((await inspectProject(f.projectRoot, { homeRoot: f.homeRoot })).healthy, true);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('legacy owned setup command migrates away during installation refresh', async () => {
  const f = await fixture();
  try {
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'minimal', ai: 'cursor', skillIds: ['showdar-debug'], packageVersion: '0.15.1' });
    const { legacy, manifestPath } = await seedLegacy(f);
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'developer', ai: 'cursor', skillIds: ['showdar-debug', 'showdar-setup'], packageVersion: '0.16.0' });
    await assert.rejects(access(legacy));
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-setup/SKILL.md'));
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.ok(!manifest.files.some(e => e.path.endsWith('commands/showdar-setup.md')));
    assert.ok(!manifest.commands.some(e => e.name === 'showdar-setup'));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('modified legacy setup command prevents destructive migration', async () => {
  const f = await fixture();
  try {
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'minimal', ai: 'cursor', skillIds: ['showdar-debug'], packageVersion: '0.15.1' });
    const { legacy } = await seedLegacy(f);
    await writeFile(legacy, 'My custom setup edits\n');
    await assert.rejects(initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'developer', ai: 'cursor', skillIds: ['showdar-debug', 'showdar-setup'], packageVersion: '0.16.0' }),
      /Modified legacy Showdar setup command/);
    assert.equal(await readFile(legacy, 'utf8'), 'My custom setup edits\n');
    await assert.rejects(access(path.join(f.projectRoot, '.cursor/skills/showdar-setup/SKILL.md')));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('addSkill migrates an owned legacy setup command without affecting existing skills', async () => {
  const f = await fixture();
  try {
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'minimal', ai: 'cursor', skillIds: ['showdar-debug'], packageVersion: '0.15.1' });
    const { legacy } = await seedLegacy(f);
    await addSkill({ cwd: f.projectRoot, home: f.homeRoot, packageRoot, skill: 'showdar-setup', packageVersion: '0.16.0' });
    await assert.rejects(access(legacy));
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-setup/SKILL.md'));
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-debug/SKILL.md'));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('companions are not added to canonical lifecycle primary routes', () => {
  const rendered = renderShowdarInstruction(['showdar-build', ...COMPANION_SKILLS.map(x => x.id)]);
  assert.match(rendered, /Companions are portable and do not compete for canonical lifecycle primary/);
});

async function seedRetiredSkill({ projectRoot, ai = 'cursor' }) {
  const prefix = ai === 'opencode' ? '.opencode' : '.cursor';
  const oldRel = prefix + '/skills/showdar-refine';
  const target = path.join(projectRoot, oldRel);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'SKILL.md'), '# Legacy refine skill (managed)\n');
  const manifestPath = path.join(projectRoot, '.showdar.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.skills.push('showdar-refine');
  manifest.files.push({ path: oldRel, hash: await hashTree(target) });
  let oldCommand = null;
  if (ai === 'opencode') {
    const commandRel = '.opencode/commands/showdar/refine.md';
    oldCommand = path.join(projectRoot, commandRel);
    const commandContent = 'Load and follow showdar-refine.\n';
    await mkdir(path.dirname(oldCommand), { recursive: true });
    await writeFile(oldCommand, commandContent);
    manifest.files.push({ path: commandRel, hash: hashFile(commandContent) });
    manifest.commands.push({ target: ai, name: 'refine', path: commandRel });
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  return { target, oldCommand, manifestPath };
}

test('init migrates pristine CLI-owned v0.16 refine skill and OpenCode command', async () => {
  const f = await fixture();
  try {
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'minimal', ai: 'opencode', skillIds: ['showdar-debug'], packageVersion: '0.16.0' });
    const previous = await seedRetiredSkill({ projectRoot: f.projectRoot, ai: 'opencode' });
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'developer', ai: 'opencode', skillIds: resolveProfile('developer'), packageVersion: '0.17.0' });
    await assert.rejects(access(previous.target));
    await assert.rejects(access(previous.oldCommand));
    await access(path.join(f.projectRoot, '.opencode/skills/showdar-brainstorm/SKILL.md'));
    await access(path.join(f.projectRoot, '.opencode/commands/showdar/brainstorm.md'));
    const manifest = JSON.parse(await readFile(previous.manifestPath, 'utf8'));
    assert.ok(manifest.skills.includes('showdar-brainstorm'));
    assert.ok(!manifest.skills.includes('showdar-refine'));
    assert.ok(!manifest.files.some(file => /showdar-refine|\/refine\.md$/.test(file.path)));
    assert.equal((await inspectProject(f.projectRoot, { homeRoot: f.homeRoot })).healthy, true);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('add brainstorm migrates pristine managed legacy while preserving profile', async () => {
  const f = await fixture();
  try {
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'minimal', ai: 'cursor', skillIds: ['showdar-debug'], packageVersion: '0.16.0' });
    const previous = await seedRetiredSkill(f);
    await addSkill({ cwd: f.projectRoot, home: f.homeRoot, packageRoot, skill: 'brainstorm', packageVersion: '0.17.0' });
    await assert.rejects(access(previous.target));
    await access(path.join(f.projectRoot, '.cursor/skills/showdar-brainstorm/SKILL.md'));
    const manifest = JSON.parse(await readFile(previous.manifestPath, 'utf8'));
    assert.equal(manifest.profile, 'minimal');
    assert.ok(manifest.skills.includes('showdar-brainstorm'));
    assert.ok(!manifest.skills.includes('showdar-refine'));
    assert.ok(!manifest.files.some(x => x.path.includes('showdar-refine')));
    assert.equal((await inspectProject(f.projectRoot, { homeRoot: f.homeRoot })).healthy, true);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('modified retired skill blocks migration without deleting user edits', async () => {
  const f = await fixture();
  try {
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'minimal', ai: 'cursor', skillIds: ['showdar-debug'], packageVersion: '0.16.0' });
    const previous = await seedRetiredSkill(f);
    const edited = '# My edits must survive\n';
    await writeFile(path.join(previous.target, 'SKILL.md'), edited);
    await assert.rejects(
      initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
        profile: 'developer', ai: 'cursor', skillIds: resolveProfile('developer'), packageVersion: '0.17.0' }),
      /Modified retired Showdar skill/
    );
    assert.equal(await readFile(path.join(previous.target, 'SKILL.md'), 'utf8'), edited);
    await assert.rejects(access(path.join(f.projectRoot, '.cursor/skills/showdar-brainstorm/SKILL.md')));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('foreign native refine remains untouched when Showdar never owned it', async () => {
  const f = await fixture();
  try {
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'minimal', ai: 'cursor', skillIds: ['showdar-debug'], packageVersion: '0.16.0' });
    const foreign = path.join(f.projectRoot, '.cursor/skills/showdar-refine');
    await mkdir(foreign, { recursive: true });
    await writeFile(path.join(foreign, 'SKILL.md'), 'user installed independently\n');
    await initProject({ projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'developer', ai: 'cursor', skillIds: resolveProfile('developer'), packageVersion: '0.17.0' });
    assert.equal(await readFile(path.join(foreign, 'SKILL.md'), 'utf8'), 'user installed independently\n');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

for (const [label, relative] of [
  ['skill', '.opencode/skills/showdar-implement/SKILL.md'],
  ['command', '.opencode/commands/showdar/implement.md'],
]) {
  test(`setup preserves modified managed implementation ${label} when dropping it`, async () => {
    const f = await fixture();
    const options = { projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
      profile: 'minimal', ai: 'opencode', packageVersion: '0.18.1' };
    try {
      await initProject({ ...options, skillIds: ['showdar-debug', 'showdar-implement'] });
      const target = path.join(f.projectRoot, relative);
      await access(target);
      const original = await readFile(target, 'utf8');
      const edited = original + '\n# Keep my local edits\n';
      await writeFile(target, edited);
      const manifestPath = path.join(f.projectRoot, '.showdar.json');
      const before = await readFile(manifestPath, 'utf8');
      await assert.rejects(initProject({ ...options, skillIds: ['showdar-debug'] }),
        /Modified Showdar implementation asset; preserve user changes/);
      assert.equal(await readFile(target, 'utf8'), edited);
      assert.equal(await readFile(manifestPath, 'utf8'), before);
      await access(path.join(f.projectRoot, '.opencode/skills/showdar-debug/SKILL.md'));
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
}

test('setup may remove pristine managed implementation assets', async () => {
  const f = await fixture();
  const options = { projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot,
    profile: 'minimal', ai: 'opencode', packageVersion: '0.18.1' };
  try {
    await initProject({ ...options, skillIds: ['showdar-debug', 'showdar-implement'] });
    const skillPath = path.join(f.projectRoot, '.opencode/skills/showdar-implement');
    const commandPath = path.join(f.projectRoot, '.opencode/commands/showdar/implement.md');
    await access(skillPath);
    await access(commandPath);
    await initProject({ ...options, skillIds: ['showdar-debug'] });
    await assert.rejects(access(skillPath), { code: 'ENOENT' });
    await assert.rejects(access(commandPath), { code: 'ENOENT' });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('build and implement selections install one managed skill and never adopt an unowned copy', async () => {
  const f = await fixture();
  try {
    const options = { cwd: f.projectRoot, home: f.homeRoot, packageRoot, ai: 'opencode', skills: ['build', 'showdar-implement'] };
    const root = path.join(f.projectRoot, '.opencode', 'skills');
    const oldPath = path.join(root, 'showdar-build');
    const newPath = path.join(root, 'showdar-implement');
    await mkdir(oldPath, { recursive: true });
    const customPath = path.join(oldPath, 'SKILL.md');
    await writeFile(customPath, 'unowned implementation notes\n');

    await assert.rejects(addSkills(options), /Refusing to overwrite existing non-Showdar-managed/);
    assert.equal(await readFile(customPath, 'utf8'), 'unowned implementation notes\n');
    await assert.rejects(access(path.join(f.projectRoot, '.showdar.json')), { code: 'ENOENT' });

    await rm(oldPath, { recursive: true });
    await addSkills(options);
    const manifest = JSON.parse(await readFile(path.join(f.projectRoot, '.showdar.json'), 'utf8'));
    assert.deepEqual(manifest.skills, ['showdar-implement']);
    assert.equal(manifest.files.filter(({ path: file }) => file.endsWith('/showdar-implement')).length, 1);
    await access(path.join(newPath, 'SKILL.md'));
    await assert.rejects(access(oldPath), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

for (const [scope, install, nativeRoot, manifestFor] of [
  ['project', initProject, f => path.join(f.projectRoot, '.opencode'), f => path.join(f.projectRoot, '.showdar.json')],
  ['global', initGlobal, f => path.join(f.homeRoot, '.config', 'opencode'), f => globalManifestPath(f.homeRoot)],
]) {
  for (const [kind, leaf] of [
    ['skill', 'skills/showdar-implement/SKILL.md'],
    ['command', 'commands/showdar/implement.md'],
    ['command index', 'commands/showdar/skill.md'],
  ]) {
    test(`setup refuses to refresh a modified implementation ${kind} before other ${scope} writes`, async () => {
      const f = await fixture();
      try {
        const options = { projectRoot: f.projectRoot, homeRoot: f.homeRoot, packageRoot, profile: 'minimal', ai: 'opencode' };
        const beforeSkills = ['showdar-implement', 'showdar-debug'];
        const afterSkills = ['showdar-implement', 'showdar-test'];
        await install({ ...options, skillIds: beforeSkills });
        const root = nativeRoot(f);
        const asset = path.join(root, leaf);
        const manifest = manifestFor(f);
        const before = await readFile(manifest, 'utf8');
        const original = await readFile(asset, 'utf8');
        const edited = original + '\n# Keep my implementation instructions\n';
        await writeFile(asset, edited);
        await assert.rejects(install({ ...options, skillIds: afterSkills }),
          /Modified Showdar implementation asset; preserve user changes before overwriting/);
        assert.equal(await readFile(asset, 'utf8'), edited);
        assert.equal(await readFile(manifest, 'utf8'), before);
        await access(path.join(root, 'skills/showdar-debug/SKILL.md'));
        await assert.rejects(access(path.join(root, 'skills/showdar-test')), { code: 'ENOENT' });

        // A pristine retry can complete and safely be repeated.
        await writeFile(asset, original);
        await install({ ...options, skillIds: afterSkills });
        await install({ ...options, skillIds: afterSkills });
        assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')).skills, afterSkills);
        await access(path.join(root, 'skills/showdar-test/SKILL.md'));
      } finally {
        await rm(f.root, { recursive: true, force: true });
      }
    });
  }
}

test('rename setup preflights foreign replacement before retiring pristine legacy assets', async () => {
  const f = await fixture();
  try {
    const stagedPackage = path.join(f.root, 'future-package');
    const source = path.join(stagedPackage, 'skills/showdar-implement');
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'SKILL.md'), 'New implementation skill\n');
    const options = { projectRoot: f.projectRoot, homeRoot: f.homeRoot, profile: 'minimal', ai: 'opencode' };
    const nativeRoot = path.join(f.projectRoot, '.opencode');
    const manifest = path.join(f.projectRoot, '.showdar.json');
    const previous = path.join(nativeRoot, 'skills/showdar-build/SKILL.md');
    const previousCommand = path.join(nativeRoot, 'commands/showdar/build.md');
    const replacement = path.join(nativeRoot, 'skills/showdar-implement/SKILL.md');
    const replacementCommand = path.join(nativeRoot, 'commands/showdar/implement.md');
    await mkdir(path.dirname(previous), { recursive: true });
    await mkdir(path.dirname(previousCommand), { recursive: true });
    await writeFile(previous, '---\nname: showdar-build\n---\nLegacy implementation skill\n');
    await writeFile(previousCommand, 'Legacy build command\n');
    const files = await Promise.all([path.dirname(previous), previousCommand].map(async asset => ({
      path: path.relative(f.projectRoot, asset).split(path.sep).join('/'), hash: await hashTree(asset),
    })));
    await writeFile(manifest, JSON.stringify({
      version: 2, scope: 'project', ai: 'opencode', targets: ['opencode'], skills: ['showdar-build'], files,
    }));
    const before = await readFile(manifest, 'utf8');
    const oldSkill = await readFile(previous, 'utf8');
    const oldCommand = await readFile(previousCommand, 'utf8');
    const upgrade = () => initProject({ ...options, packageRoot: stagedPackage, skillIds: ['showdar-implement'] });

    await mkdir(path.dirname(replacement), { recursive: true });
    await writeFile(replacement, 'Independent skill\n');
    await assert.rejects(upgrade(), /Refusing to overwrite existing non-Showdar-managed/);
    assert.equal(await readFile(manifest, 'utf8'), before);
    assert.equal(await readFile(previous, 'utf8'), oldSkill);
    assert.equal(await readFile(previousCommand, 'utf8'), oldCommand);
    assert.equal(await readFile(replacement, 'utf8'), 'Independent skill\n');
    await assert.rejects(access(replacementCommand), { code: 'ENOENT' });

    await rm(path.dirname(replacement), { recursive: true });
    await upgrade();
    await upgrade();
    const updated = await readFile(manifest, 'utf8');
    assert.deepEqual(JSON.parse(updated).skills, ['showdar-implement']);
    await assert.rejects(access(previous), { code: 'ENOENT' });
    await assert.rejects(access(previousCommand), { code: 'ENOENT' });

    const edited = 'Modified new implementation command\n';
    await writeFile(replacementCommand, edited);
    await assert.rejects(upgrade(), /Modified Showdar implementation asset.*overwriting/);
    assert.equal(await readFile(replacementCommand, 'utf8'), edited);
    assert.equal(await readFile(manifest, 'utf8'), updated);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

for (const scope of ['project', 'global']) {
  for (const batch of [false, true]) {
    test(`additive ${scope} ${batch ? 'batch' : 'single'} install rejects foreign command before native writes`, async () => {
      const f = await fixture();
      try {
        const options = { cwd: f.projectRoot, home: f.homeRoot, packageRoot, ai: 'opencode', scope };
        const root = scope === 'global' ? path.join(f.homeRoot, '.config/opencode') : path.join(f.projectRoot, '.opencode');
        const manifest = scope === 'global' ? globalManifestPath(f.homeRoot) : path.join(f.projectRoot, '.showdar.json');
        const foreign = path.join(root, 'commands/showdar/implement.md');
        await mkdir(path.dirname(foreign), { recursive: true });
        await writeFile(foreign, 'independent command\n');
        const install = () => batch ? addSkills({ ...options, skills: ['debug', 'build'] }) : addSkill({ ...options, skill: 'build' });
        await assert.rejects(install(), /Refusing to overwrite existing non-Showdar-managed command/);
        assert.equal(await readFile(foreign, 'utf8'), 'independent command\n');
        await assert.rejects(access(manifest), { code: 'ENOENT' });
        for (const id of ['implement', 'debug']) await assert.rejects(access(path.join(root, 'skills', 'showdar-' + id)), { code: 'ENOENT' });
        await assert.rejects(access(path.join(root, 'commands/showdar/debug.md')), { code: 'ENOENT' });
      } finally {
        await rm(f.root, { recursive: true, force: true });
      }
    });
  }

  test(`additive ${scope} refresh refuses edited owned commands and preserves manifest and native skill`, async () => {
    const f = await fixture();
    try {
      const options = { cwd: f.projectRoot, home: f.homeRoot, packageRoot, ai: 'opencode', scope, skill: 'build' };
      const root = scope === 'global' ? path.join(f.homeRoot, '.config/opencode') : path.join(f.projectRoot, '.opencode');
      const manifest = scope === 'global' ? globalManifestPath(f.homeRoot) : path.join(f.projectRoot, '.showdar.json');
      const command = path.join(root, 'commands/showdar/implement.md');
      const native = path.join(root, 'skills/showdar-implement');
      await addSkill(options);
      const before = await readFile(manifest, 'utf8');
      const savedCommand = await readFile(command, 'utf8');
      const nativeHash = await hashTree(native);
      await writeFile(command, savedCommand + '\ncustom instructions\n');
      await assert.rejects(addSkill({ ...options, packageVersion: '0.18.2' }), /Modified Showdar-owned command/);
      assert.equal(await readFile(manifest, 'utf8'), before);
      assert.equal(await readFile(command, 'utf8'), savedCommand + '\ncustom instructions\n');
      assert.equal(await hashTree(native), nativeHash);
      await writeFile(command, savedCommand);
      const retry = await addSkill(options);
      assert.equal(retry.added, false);
      assert.equal(await hashTree(native), nativeHash);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
}

test('additive target expansion refuses edited owned native skill before writing any new target', async () => {
  const f = await fixture();
  try {
    const options = { cwd: f.projectRoot, home: f.homeRoot, packageRoot, ai: 'opencode', skill: 'build' };
    await addSkill(options);
    const manifest = path.join(f.projectRoot, '.showdar.json');
    const before = await readFile(manifest, 'utf8');
    const asset = path.join(f.projectRoot, '.opencode/skills/showdar-implement/SKILL.md');
    await writeFile(asset, 'edited implementation\n');
    await assert.rejects(addSkill({ ...options, ai: 'all' }), /Modified Showdar-owned skill/);
    assert.equal(await readFile(asset, 'utf8'), 'edited implementation\n');
    assert.equal(await readFile(manifest, 'utf8'), before);
    await assert.rejects(access(path.join(f.projectRoot, '.agents/skills/showdar-implement')), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('additive batch preflights inherited targets after an earlier member would expand them', async () => {
  const f = await fixture();
  try {
    const options = { cwd: f.projectRoot, home: f.homeRoot, packageRoot };
    await addSkill({ ...options, ai: 'opencode', skill: 'build' });
    const manifest = path.join(f.projectRoot, '.showdar.json');
    const before = await readFile(manifest, 'utf8');
    const asset = path.join(f.projectRoot, '.opencode/skills/showdar-implement/SKILL.md');
    await writeFile(asset, 'edited implementation\n');
    await assert.rejects(addSkills({ ...options, ai: 'codex', skills: ['debug', 'build'] }), /Modified Showdar-owned skill/);
    assert.equal(await readFile(manifest, 'utf8'), before);
    assert.equal(await readFile(asset, 'utf8'), 'edited implementation\n');
    await assert.rejects(access(path.join(f.projectRoot, '.agents/skills/showdar-debug')), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('additive batch ignores foreign command that an earlier migration removes from the selection', async () => {
  const f = await fixture();
  try {
    await initProject({ ...f, packageRoot, profile: 'minimal', ai: 'cursor', skillIds: ['showdar-debug'] });
    const legacy = await seedRetiredSkill(f);
    const foreign = path.join(f.projectRoot, '.opencode/commands/showdar/refine.md');
    await mkdir(path.dirname(foreign), { recursive: true });
    await writeFile(foreign, 'independent refine command\n');
    await addSkills({ cwd: f.projectRoot, home: f.homeRoot, packageRoot, ai: 'opencode', skills: ['brainstorm', 'git'] });
    assert.equal(await readFile(foreign, 'utf8'), 'independent refine command\n');
    assert.deepEqual(JSON.parse(await readFile(legacy.manifestPath, 'utf8')).skills,
      ['showdar-debug', 'showdar-brainstorm', 'showdar-git']);
    await assert.rejects(access(legacy.target), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('additive batch aborts before an earlier member if the later legacy migration would lose edits', async () => {
  const f = await fixture();
  try {
    await initProject({ ...f, packageRoot, profile: 'minimal', ai: 'cursor', skillIds: ['showdar-debug'] });
    const legacy = await seedRetiredSkill(f);
    const edited = path.join(legacy.target, 'SKILL.md');
    const before = await readFile(legacy.manifestPath, 'utf8');
    await writeFile(edited, 'preserve legacy change\n');
    await assert.rejects(addSkills({ cwd: f.projectRoot, home: f.homeRoot, packageRoot, ai: 'opencode', skills: ['git', 'brainstorm'] }),
      /Modified retired Showdar skill/);
    assert.equal(await readFile(legacy.manifestPath, 'utf8'), before);
    assert.equal(await readFile(edited, 'utf8'), 'preserve legacy change\n');
    await assert.rejects(access(path.join(f.projectRoot, '.opencode/skills/showdar-git')), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('additive batch cannot redirect a project manifest to global scope', async () => {
  const f = await fixture();
  try {
    const manifest = path.join(f.projectRoot, '.showdar.json');
    const contents = JSON.stringify({ version: 2, scope: 'global', ai: 'opencode', files: [], skills: [] });
    await writeFile(manifest, contents);
    await assert.rejects(addSkills({ cwd: f.projectRoot, home: f.homeRoot, packageRoot, skills: ['debug', 'build'] }),
      /Showdar manifest scope does not match project/);
    assert.equal(await readFile(manifest, 'utf8'), contents);
    await assert.rejects(access(globalManifestPath(f.homeRoot)), { code: 'ENOENT' });
    await assert.rejects(access(path.join(f.homeRoot, '.config')), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('project Replace preserves owned legacy assets when the new global implementation has local edits', async () => {
  const f = await fixture();
  try {
    const options = { ...f, packageRoot, ai: 'opencode', profile: 'minimal', skillIds: ['showdar-implement'] };
    await initGlobal(options);
    const globalSkill = path.join(f.homeRoot, '.config/opencode/skills/showdar-implement/SKILL.md');
    const modified = (await readFile(globalSkill, 'utf8')) + '\n# Global edits\n';
    await writeFile(globalSkill, modified);
    const relative = '.opencode/skills/showdar-build';
    const oldRoot = path.join(f.projectRoot, relative);
    const oldFile = path.join(oldRoot, 'SKILL.md');
    const old = '---\nname: showdar-build\n---\n';
    await mkdir(oldRoot, { recursive: true });
    await writeFile(oldFile, old);
    const manifestPath = path.join(f.projectRoot, '.showdar.json');
    const snapshot = JSON.stringify({
      version: 2, scope: 'project', ai: 'opencode', targets: ['opencode'], skills: ['showdar-build'],
      files: [{ path: relative, hash: await hashTree(oldRoot) }],
    });
    await writeFile(manifestPath, snapshot);
    await assert.rejects(initProject(options), /Cannot verify global implementation ownership and state/);
    assert.equal(await readFile(manifestPath, 'utf8'), snapshot);
    assert.equal(await readFile(oldFile, 'utf8'), old);
    assert.equal(await readFile(globalSkill, 'utf8'), modified);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


test('implementation Replace retains installed extension bytes and manifest entries across retries', async () => {
  const f = await fixture();
  try {
    const options = { ...f, packageRoot, ai: 'opencode', profile: 'minimal', skillIds: ['showdar-implement'] };
    const manifestPath = path.join(f.projectRoot, '.showdar.json');
    const oldRelative = '.opencode/skills/showdar-build';
    const oldRoot = path.join(f.projectRoot, oldRelative);
    await mkdir(oldRoot, { recursive: true });
    await writeFile(path.join(oldRoot, 'SKILL.md'), '---\nname: showdar-build\n---\n');
    await writeFile(manifestPath, JSON.stringify({
      version: 2, scope: 'project', ai: 'opencode', targets: ['opencode'], skills: ['showdar-build'],
      files: [{ path: oldRelative, hash: await hashTree(oldRoot) }],
    }));
    const pack = await createPackScaffold({ destination: path.join(f.root, 'pack'), vendor: 'team', skillName: 'notes', name: 'team-notes' });
    await addPack({ cwd: f.projectRoot, source: pack.packDir, home: f.homeRoot });
    const doc = path.join(f.root, 'workflow.json');
    await writeFile(doc, JSON.stringify({ id: 'team-existing', description: 'Existing team workflow', stages: ['showdar-build'] }));
    await addWorkflow({ cwd: f.projectRoot, source: doc });
    const before = JSON.parse(await readFile(manifestPath, 'utf8'));
    const owned = before.files.filter(entry => entry.extension);
    assert.ok(owned.length > 1, 'the test must have both extension types to preserve');
    const readExtensions = () => Promise.all(owned.map(entry => readFile(path.join(f.projectRoot, entry.path), 'utf8')));
    const bytes = await readExtensions();
    for (let i = 0; i < 2; i += 1) {
      await initProject(options);
      const after = JSON.parse(await readFile(manifestPath, 'utf8'));
      assert.deepEqual(after.extensions, before.extensions);
      assert.deepEqual(after.files.filter(entry => entry.extension), owned);
      assert.deepEqual(await readExtensions(), bytes);
      assert.deepEqual(after.skills, ['showdar-implement']);
    }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('implementation Replace preserves an edited command index when switching native targets', async () => {
  const f = await fixture();
  try {
    const options = { ...f, packageRoot, ai: 'opencode', profile: 'minimal', skillIds: ['showdar-implement'] };
    await initProject(options);
    const manifest = path.join(f.projectRoot, '.showdar.json');
    const index = path.join(f.projectRoot, '.opencode/commands/showdar/skill.md');
    const before = await readFile(manifest, 'utf8');
    const edited = (await readFile(index, 'utf8')) + '\n# My extra command note\n';
    await writeFile(index, edited);
    await assert.rejects(initProject({ ...options, ai: 'codex' }), /Modified Showdar implementation asset.*removing/);
    assert.equal(await readFile(index, 'utf8'), edited);
    assert.equal(await readFile(manifest, 'utf8'), before);
    await assert.rejects(access(path.join(f.projectRoot, '.agents/skills/showdar-implement')), { code: 'ENOENT' });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
