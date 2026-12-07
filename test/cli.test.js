import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const bin = path.join(root, 'bin', 'showdar.js');

function run(args, cwd = root, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd, env: { ...process.env, ...extraEnv } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('showdar list prints V0.2 profiles and flagship skills', async () => {
  const result = await run(['list']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Profiles:/);
  assert.match(result.stdout, /showdar-debug/);
  assert.match(result.stdout, /showdar-git/);
  assert.match(result.stdout, /showdar-requirements/);
  assert.match(result.stdout, /showdar-quality/);
  assert.match(result.stdout, /showdar-security/);
  assert.match(result.stdout, /showdar-ops/);
  assert.doesNotMatch(result.stdout, /showdar-systematic-debugging/);
});

test('showdar prints the package version for --version and -V', async () => {
  const expected = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
  for (const flag of ['--version', '-V', '-v']) {
    const result = await run([flag]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
});

test('showdar init uses --ai and native destination', async () => {
  const project = await mkdtemp(path.join(tmpdir(), 'showdar-cli-'));
  const result = await run(['init', '--profile', 'minimal', '--ai', 'codex'], project);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /AI: codex/);
  const manifest = JSON.parse(await readFile(path.join(project, '.showdar.json'), 'utf8'));
  assert.equal(manifest.profile, 'minimal');
  assert.equal(manifest.ai, 'codex');
  assert.equal(manifest.scope, 'project');
  await access(path.join(project, '.agents/skills/showdar-debug/SKILL.md'));
  await assert.rejects(access(path.join(project, '.codex/skills/showdar-debug/SKILL.md')));
});

test('insurance skills can be installed individually or as an insurance profile', async () => {
  const individualProject = await mkdtemp(path.join(tmpdir(), 'showdar-insurance-skill-'));
  const individual = await run(['add', 'insurance-workflows', '--ai', 'codex'], individualProject);
  assert.equal(individual.code, 0, individual.stderr);
  await access(path.join(individualProject, '.agents/skills/showdar-insurance-workflows/SKILL.md'));
  await assert.rejects(access(path.join(individualProject, '.agents/skills/showdar-insurance-domain/SKILL.md')));

  const profileProject = await mkdtemp(path.join(tmpdir(), 'showdar-insurance-profile-'));
  const profile = await run(['init', '--profile', 'insurance', '--ai', 'codex'], profileProject);
  assert.equal(profile.code, 0, profile.stderr);
  for (const skill of ['domain', 'workflows', 'review']) {
    await access(path.join(profileProject, `.agents/skills/showdar-insurance-${skill}/SKILL.md`));
  }
});

test('showdar accepts legacy profile aliases and writes canonical profile metadata', async () => {
  const project = await mkdtemp(path.join(tmpdir(), 'showdar-cli-profile-alias-'));
  const result = await run(['init', '--profile', 'mobile', '--ai', 'codex'], project);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /profile "mobile" is deprecated; use "developer"/i);
  const manifest = JSON.parse(await readFile(path.join(project, '.showdar.json'), 'utf8'));
  assert.equal(manifest.profile, 'developer');
  await access(path.join(project, '.agents/skills/showdar-ship/SKILL.md'));
});

test('project init reports global skills outside the requested profile', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'showdar-cli-global-home-'));
  const project = await mkdtemp(path.join(tmpdir(), 'showdar-cli-global-project-'));
  const env = { HOME: home };
  const globalInit = await run(['init', '--scope', 'global', '--profile', 'full', '--ai', 'codex'], project, env);
  assert.equal(globalInit.code, 0, globalInit.stderr);
  const projectInit = await run(['init', '--profile', 'developer', '--ai', 'codex'], project, env);
  assert.equal(projectInit.code, 0, projectInit.stderr);
  assert.match(projectInit.stdout, /Global Showdar installation exposes skills outside project profile "developer"/);
});

test('diagnostic help describes both scopes without changing the removal default', async () => {
  for (const command of ['status', 'doctor']) {
    const result = await run([command, '--help']);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /checks both project and global installations/);
  }
  const remove = await run(['remove', '--help']);
  assert.equal(remove.code, 0, remove.stderr);
  assert.match(remove.stdout, /Default scope: project\. Use --scope global/);
  assert.doesNotMatch(remove.stdout, /checks both/);
});

test('default status and doctor inspect both scopes without treating absence as damage', async (t) => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'showdar-cli-scopes-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const home = path.join(sandbox, 'home');
  const project = path.join(sandbox, 'project');
  await Promise.all([mkdir(home), mkdir(project)]);
  const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config') };
  const cli = (args, cwd = project) => run(args, cwd, env);
  const setup = (scope, skill, cwd) => cli(['setup', '--scope', scope, '--ai', 'codex', '--skills', skill, '--yes'], cwd);
  const missing = await cli(['doctor']);
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /not installed in the current project or global scope/);
  assert.equal((await cli(['status'])).code, 0);

  assert.equal((await setup('project', 'showdar-understand')).code, 0);
  const onlyProject = await cli(['doctor']);
  assert.equal(onlyProject.code, 0);
  assert.match(onlyProject.stdout, /Scope: project/);
  assert.doesNotMatch(onlyProject.stdout, /Scope: global|not installed/);
  assert.equal((await setup('global', 'showdar-review')).code, 0);
  const both = await cli(['status']);
  assert.match(both.stdout, /Scope: project[\s\S]*Scope: global/);
  assert.equal((both.stdout.match(/Health: OK/g) ?? []).length, 2);
  assert.equal((both.stdout.match(/Location:/g) ?? []).length, 2);
  const explicit = await cli(['status', '--scope', 'global']);
  assert.match(explicit.stdout, /Scope: global/);
  assert.doesNotMatch(explicit.stdout, /Scope: project/);
  const missingScope = await cli(['doctor', '--scope']);
  assert.equal(missingScope.code, 1);
  assert.match(missingScope.stderr, /--scope requires a value/);
  const unknownScope = await cli(['status', '--scope', 'both']);
  assert.equal(unknownScope.code, 1);
  assert.match(unknownScope.stderr, /Unknown scope "both"/);


  const globalManifest = path.join(home, '.showdar', 'global.json');
  const globalBefore = await readFile(globalManifest);
  await writeFile(path.join(project, '.showdar.json'), 'invalid JSON');
  const broken = await cli(['doctor']);
  assert.equal(broken.code, 1);
  assert.equal(broken.stderr, '');
  assert.match(broken.stdout, /Scope: project[\s\S]*Health: BROKEN[\s\S]*Invalid Showdar manifest/);
  assert.match(broken.stdout, /Scope: global[\s\S]*Health: OK/);
  await rm(path.join(project, '.showdar.json'));
  const onlyGlobal = await cli(['doctor']);
  assert.equal(onlyGlobal.code, 0, onlyGlobal.stderr);
  assert.match(onlyGlobal.stdout, /Scope: global/);
  assert.doesNotMatch(onlyGlobal.stdout, /Scope: project|not installed/);
  assert.deepEqual(await readFile(globalManifest), globalBefore);
  assert.equal((await cli(['doctor', '--scope', 'project'])).code, 1);

  assert.equal((await setup('project', 'showdar-understand', home)).code, 0);
  const sharedRoot = await cli(['doctor'], home);
  assert.equal(sharedRoot.code, 0);
  assert.match(sharedRoot.stdout, /Scope: project[\s\S]*Scope: global/);
  assert.deepEqual(await readFile(globalManifest), globalBefore);
});

test('status, doctor, and remove read manifests with legacy profile names', async () => {
  for (const profile of ['mobile', 'web']) {
    const project = await mkdtemp(path.join(tmpdir(), `showdar-cli-legacy-${profile}-`));
    const init = await run(['init', '--profile', 'full', '--ai', 'codex'], project);
    assert.equal(init.code, 0, init.stderr);
    const manifestPath = path.join(project, '.showdar.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.profile = profile;
    await writeFile(manifestPath, `${JSON.stringify(manifest)}\n`);

    const status = await run(['status'], project);
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, new RegExp(`Profile: ${profile}`));
    const doctor = await run(['doctor'], project);
    assert.equal(doctor.code, 0, doctor.stderr);
    const remove = await run(['remove'], project);
    assert.equal(remove.code, 0, remove.stderr);
    await assert.rejects(access(manifestPath));
  }
});

test('showdar command help exposes scope, target, and profile behavior', async () => {
  const helpCases = [
    [['init', '--help'], /--scope <project\|global>/],
    [['status', '--help'], /status \[--scope <project\|global>\]/],
    [['doctor', '--help'], /doctor \[--scope <project\|global>\]/],
    [['remove', '--help'], /remove \[--scope <project\|global>\]/],
  ];
  for (const [args, expected] of helpCases) {
    const result = await run(args);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, expected);
  }
  const initHelp = await run(['init', '--help']);
  assert.match(initHelp.stdout, /Deprecated aliases: mobile -> developer, web -> developer/);
});

test('showdar rejects legacy --agent target syntax', async () => {
  const project = await mkdtemp(path.join(tmpdir(), 'showdar-cli-legacy-'));
  const result = await run(['init', '--agent', 'codex'], project);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /--agent is no longer supported/);
});

test('showdar doctor returns non-zero when not installed', async () => {
  const project = await mkdtemp(path.join(tmpdir(), 'showdar-doctor-'));
  const result = await run(['doctor'], project);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /not installed/i);
});
