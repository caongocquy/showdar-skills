#!/usr/bin/env node
import { access, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = await mkdtemp(path.join(tmpdir(), 'showdar-package-smoke-'));
const packDir = path.join(sandbox, 'pack');
const prefix = path.join(sandbox, 'prefix');
const project = path.join(sandbox, 'project with spaces');
const projectAlias = path.join(sandbox, 'linked project');
const home = path.join(sandbox, 'home');
const configHome = path.join(home, '.config');
const childEnv = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: configHome, NO_COLOR: '1' };
await mkdir(packDir, { recursive: true });
await mkdir(project, { recursive: true });
await mkdir(configHome, { recursive: true });

function run(command, args, { cwd = root } = {}) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: childEnv });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.error?.message ?? result.signal ?? result.status})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function runNpm(args) {
  // npm supplies its JavaScript entry point to npm scripts. Windows .cmd
  // shims cannot be spawned directly, and these arguments need no shell.
  const npmCli = process.env.npm_execpath;
  if (npmCli) return run(process.execPath, [npmCli, ...args]);
  if (process.platform === 'win32') throw new Error('Run this smoke with npm run smoke on Windows.');
  return run('npm', args);
}

async function mustExist(target) { await access(target); }
async function mustNotExist(target) {
  try { await access(target); throw new Error(`Expected path to be absent: ${target}`); }
  catch (error) { if (error?.code !== 'ENOENT') throw error; }
}

try {
  const packed = JSON.parse(runNpm(['pack', '--json', '--pack-destination', packDir]));
  const filename = packed[0]?.filename;
  if (!filename) throw new Error('npm pack did not return a tarball filename');
  const tarball = path.join(packDir, filename);

  runNpm(['install', '--prefix', prefix, '--ignore-scripts', tarball]);
  const installed = path.join(prefix, 'node_modules', 'showdar-skills');
  const cli = path.join(installed, 'bin', 'showdar.js');
  await mustExist(cli);
  const validation = run(process.execPath, [cli, 'validate']);
  if (!/validation OK/.test(validation)) throw new Error(`unexpected packaged validation: ${validation}`);

  await writeFile(path.join(project, 'AGENTS.md'), '# User rules\n\nKeep this.\n');
  const userSkill = path.join(project, '.agents', 'skills', 'user-skill');
  await mkdir(userSkill, { recursive: true });
  await writeFile(path.join(userSkill, 'SKILL.md'), 'user-owned\n');

  const setup = JSON.parse(run(process.execPath, [cli, 'setup', '--yes', '--json', '--ai', 'all', '--profile', 'full'], { cwd: project }));
  if (!setup.ok || setup.data.plan.skills.length !== 22) throw new Error(`unexpected setup output: ${JSON.stringify(setup)}`);

  const roots = ['.agents/skills', '.opencode/skills', '.claude/skills'];
  const skillIds = ['showdar-understand','showdar-plan','showdar-design','showdar-implement','showdar-debug','showdar-test','showdar-review','showdar-upgrade','showdar-ship','showdar-recover','showdar-git','showdar-requirements','showdar-quality','showdar-security','showdar-ops','showdar-insurance-domain','showdar-insurance-workflows','showdar-insurance-review','showdar-setup','showdar-brainstorm','showdar-domain-model','showdar-tdd'];
  for (const skillRoot of roots) {
    for (const id of skillIds) await mustExist(path.join(project, skillRoot, id, 'SKILL.md'));
  }
  const commands = await readdir(path.join(project, '.opencode', 'commands', 'showdar'));
  if (commands.filter((name) => name.endsWith('.md')).length !== 23) throw new Error(`expected 23 OpenCode nested commands (22 direct + skill.md), got ${commands.length}`);
  await mustNotExist(path.join(project, '.opencode', 'commands', 'showdar-setup.md'));
  await mustNotExist(path.join(project, '.cursor', 'commands', 'showdar-setup.md'));
  await mustExist(path.join(project, '.cursor', 'skills', 'showdar-setup', 'SKILL.md'));
  await mustExist(path.join(project, '.cursor', 'skills', 'showdar-tdd', 'SKILL.md'));
  await mustExist(path.join(project, '.cursor', 'skills', 'showdar-tdd', 'references', 'red-green-refactor.md'));
  await mustExist(path.join(project, '.cursor', 'skills', 'showdar-tdd', 'examples', 'behavior-change.md'));

  const claudeCommands = await readdir(path.join(project, '.claude', 'commands', 'showdar'));
  if (claudeCommands.filter((name) => name.endsWith('.md')).length !== 23) throw new Error(`expected 23 Claude nested commands (22 direct + skill.md), got ${claudeCommands.length}`);

  await mustNotExist(path.join(project, '.claude', 'commands', 'showdar-setup.md'));

  // Prove installed skills are self-contained: their helper imports must work outside the source package.
  const searchOut = run(process.execPath, [path.join(project, '.agents/skills/showdar-design/scripts/search.mjs'), '--query', 'wedding editorial elegant', '--domain', 'products', '--limit', '1'], { cwd: project });
  if (!/Wedding Invitation/.test(searchOut)) throw new Error('installed design search did not return expected knowledge');
  const debugOut = run(process.execPath, [path.join(project, '.agents/skills/showdar-debug/scripts/collect-context.mjs'), project], { cwd: project });
  if (!/"cwd"/.test(debugOut) || !/"stacks"/.test(debugOut)) throw new Error('installed debug context script returned incomplete JSON');
  const understandOut = run(process.execPath, [path.join(project, '.claude/skills/showdar-understand/scripts/inspect-repo.mjs'), project], { cwd: project });
  if (!/"root"/.test(understandOut) || !/"signals"/.test(understandOut)) throw new Error('installed understand script returned incomplete JSON');
  const shipOut = run(process.execPath, [path.join(project, '.opencode/skills/showdar-ship/scripts/release-check.mjs'), project], { cwd: project });
  if (!/"checks"/.test(shipOut) || !/"note"/.test(shipOut)) throw new Error('installed ship script returned incomplete JSON');
  const securityOut = run(process.execPath, [path.join(project, '.agents/skills/showdar-security/scripts/inspect-security-surface.mjs'), project], { cwd: project });
  if (!/"securitySensitiveFiles"/.test(securityOut) || !/"envFiles"/.test(securityOut)) throw new Error('installed security surface script returned incomplete JSON');
  const opsOut = run(process.execPath, [path.join(project, '.opencode/skills/showdar-ops/scripts/inspect-ops-state.mjs'), project], { cwd: project });
  if (!/"ciFiles"/.test(opsOut) || !/"packageScripts"/.test(opsOut)) throw new Error('installed ops state script returned incomplete JSON');

  const detectorFixture = path.join(sandbox, 'detector-fixture');
  await mkdir(path.join(detectorFixture, 'Client.xcodeproj'), { recursive: true });
  await mkdir(path.join(detectorFixture, '.github', 'workflows'), { recursive: true });
  await writeFile(path.join(detectorFixture, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  await writeFile(path.join(detectorFixture, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  await writeFile(path.join(detectorFixture, 'package.json'), JSON.stringify({
    packageManager: 'pnpm@9.12.0', workspaces: ['packages/*'], dependencies: {
      '@fastify/core': '^10.0.0', electron: '^32.0.0', expo: '^51.0.0', react: '^18.0.0', tailwindcss: '^3.0.0',
    },
  }));
  const expectedStacks = ['ci', 'electron', 'expo', 'fastify', 'html-tailwind', 'ios', 'node', 'package-manager', 'react', 'workspace'];
  const detectorPaths = [
    path.join(installed, 'engine/detect-stack.mjs'),
    ...['debug', 'plan', 'ship', 'understand', 'upgrade'].map((id) => path.join(project, `.agents/skills/showdar-${id}/scripts/lib/detect-stack.mjs`)),
  ];
  for (const detectorPath of detectorPaths) {
    const detector = await import(pathToFileURL(detectorPath).href);
    const stacks = await detector.detectStacks(detectorFixture);
    if (JSON.stringify(stacks) !== JSON.stringify(expectedStacks)) throw new Error(`detector drift at ${detectorPath}: ${JSON.stringify(stacks)}`);
  }

  const doctor = run(process.execPath, [cli, 'doctor'], { cwd: project });
  if (!/Health: OK/.test(doctor)) throw new Error(`doctor is not healthy: ${doctor}`);
  const status = run(process.execPath, [cli, 'status'], { cwd: project });
  if (!/AI: all/.test(status) || !/Skills: 22/.test(status)) throw new Error(`unexpected status: ${status}`);

  run(process.execPath, [cli, 'remove'], { cwd: project });
  await mustNotExist(path.join(project, '.showdar.json'));
  for (const skillRoot of roots) for (const id of skillIds) await mustNotExist(path.join(project, skillRoot, id));
  await mustExist(path.join(userSkill, 'SKILL.md'));
  const agents = await readFile(path.join(project, 'AGENTS.md'), 'utf8');
  if (agents.trim() !== '# User rules\n\nKeep this.') throw new Error(`AGENTS.md user content changed after remove:\n${agents}`);

  // Prove an additive reinstall preserves an existing project skill and changes
  // managed route availability without changing the route's read-only intent.
  // A directory junction avoids elevated symlink privileges on Windows.
  const windows = process.platform === 'win32';
  await symlink(project, projectAlias, windows ? 'junction' : 'dir');
  const setupArgs = [cli, 'setup', '--yes', '--json', '--ai', 'codex', '--skills', 'showdar-understand'];
  if (windows) {
    // Keep the managed-path guard fail-closed when cwd retains the junction.
    const blocked = spawnSync(process.execPath, setupArgs, { cwd: projectAlias, encoding: 'utf8', env: childEnv });
    if (blocked.status !== 1 || !/Refusing managed path through symlink: .*linked project/i.test(blocked.stdout + blocked.stderr)) {
      throw new Error(`expected managed junction refusal: ${blocked.status} ${blocked.stdout} ${blocked.stderr}`);
    }
    await mustNotExist(path.join(project, '.showdar.json'));
    await mustNotExist(path.join(project, '.agents', 'skills', 'showdar-understand'));
    if (await readFile(path.join(project, 'AGENTS.md'), 'utf8') !== agents
        || await readFile(path.join(userSkill, 'SKILL.md'), 'utf8') !== 'user-owned\n') {
      throw new Error('Refusing the project junction changed user-owned files');
    }
  }
  const lifecycleCwd = windows ? project : projectAlias;
  await mkdir(path.join(project, '.agents', 'skills'), { recursive: true });
  run(process.execPath, setupArgs, { cwd: lifecycleCwd });
  const runReviewRoute = () => JSON.parse(run(process.execPath, [cli, 'route', '--prompt', 'Review this PR', '--json'], { cwd: lifecycleCwd }));
  const before = runReviewRoute();
  if (!before.ok || before.data.lifecycle.primary !== 'showdar-review' || before.data.intent.mutation !== 'read-only'
      || !before.data.availability.managed || !before.data.availability.missingLifecyclePrimary) {
    throw new Error(`expected review to be missing before add: ${JSON.stringify(before)}`);
  }
  run(process.execPath, [cli, 'add', 'review'], { cwd: lifecycleCwd });
  await mustExist(path.join(project, '.agents', 'skills', 'showdar-understand', 'SKILL.md'));
  await mustExist(path.join(project, '.agents', 'skills', 'showdar-review', 'SKILL.md'));
  const after = runReviewRoute();
  if (!after.ok || after.data.lifecycle.primary !== 'showdar-review' || after.data.intent.mutation !== 'read-only'
      || !after.data.availability.managed || after.data.availability.missingLifecyclePrimary) {
    throw new Error(`unexpected managed review route after add: ${JSON.stringify(after)}`);
  }

  const linkedDoctor = run(process.execPath, [cli, 'doctor', '--scope', 'project'], { cwd: lifecycleCwd });
  if (!/Health: OK/.test(linkedDoctor)) throw new Error(`project doctor is not healthy after additive setup: ${linkedDoctor}`);
  run(process.execPath, [cli, 'remove', '--scope', 'project'], { cwd: lifecycleCwd });
  await mustNotExist(path.join(project, '.showdar.json'));
  await mustNotExist(path.join(project, '.agents', 'skills', 'showdar-review'));
  await mustNotExist(path.join(project, '.agents', 'skills', 'showdar-understand'));
  if (await readFile(path.join(projectAlias, '.agents', 'skills', 'user-skill', 'SKILL.md'), 'utf8') !== 'user-owned\n') {
    throw new Error('Removing through the linked project changed the user-owned skill');
  }

  // At HOME, Codex project and global scopes share the same native skill root.
  // Removing the project install must not rewrite or remove the global install.
  const setupHome = (scope, skill) => run(process.execPath,
    [cli, 'setup', '--yes', '--json', '--scope', scope, '--ai', 'codex', '--skills', skill], { cwd: home });
  const homeSkills = path.join(home, '.agents', 'skills');
  const homeProjectManifest = path.join(home, '.showdar.json');
  const homeGlobalManifest = path.join(home, '.showdar', 'global.json');
  const globalSkillFile = path.join(homeSkills, 'showdar-review', 'SKILL.md');
  const projectSkillPath = path.join(homeSkills, 'showdar-understand');
  setupHome('global', 'showdar-review');
  const originalGlobalManifest = await readFile(homeGlobalManifest);
  const originalGlobalSkill = await readFile(globalSkillFile);
  setupHome('project', 'showdar-understand');
  await mustExist(homeProjectManifest);
  await mustExist(path.join(projectSkillPath, 'SKILL.md'));
  run(process.execPath, [cli, 'remove', '--scope', 'project'], { cwd: home });
  await mustNotExist(homeProjectManifest);
  await mustNotExist(projectSkillPath);
  if (!(await readFile(homeGlobalManifest)).equals(originalGlobalManifest)
      || !(await readFile(globalSkillFile)).equals(originalGlobalSkill)) {
    throw new Error('Removing the home project changed the separate global install');
  }
  if (!/Health: OK/.test(run(process.execPath, [cli, 'status', '--scope', 'global'], { cwd: home }))) {
    throw new Error('The remaining global install is not healthy');
  }

  console.log(`Package smoke OK: ${filename}`);
  console.log('Lifecycle: pack -> isolated install -> setup all/full -> installed skill scripts -> doctor -> status -> remove -> reinstall -> add -> route -> linked project isolation -> HOME scope isolation');
} finally {
  await rm(sandbox, { recursive: true, force: true });
}
