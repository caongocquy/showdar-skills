import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ALL_SKILLS, COMPANION_COUNT, COMPANION_SKILLS, PRIMITIVE_COUNT, SKILLS, PROFILES, TOTAL_COUNT, WORKFLOW_COUNT, WORKFLOW_SKILLS, primitiveSkillIdentity } from './catalog.js';
import { validateCapabilities } from './capabilities.js';
import { CANONICAL_RUNTIME_FILE, VENDORED_RUNTIME_FILES } from './runtime.js';
import { parseCsv } from '../engine/csv.mjs';

export const STACK_IDS = new Set([
  'android', 'android-testing', 'ci', 'cocoapods', 'compose', 'dart', 'detox', 'docker', 'electron',
  'expo', 'fastify', 'flutter', 'flutter-test', 'gradle', 'html-tailwind', 'integration_test', 'ios',
  'jest', 'kotlin', 'kubernetes', 'nestjs', 'nextjs', 'node', 'node-fastify', 'nuxt', 'package-manager',
  'playwright', 'react', 'react-native', 'react-testing-library', 'rust', 'svelte', 'spm', 'swift',
  'swiftui', 'tauri', 'typescript', 'vitest', 'vue', 'workspace', 'xctest',
]);

export const REQUIRED_SECTIONS = [
  'Purpose',
  'When to use',
  'When not to use',
  'Inputs and assumptions',
  'Non-negotiable rules',
  'Workflow',
  'Decision points',
  'Stack detection',
  'Failure modes',
  'Stop conditions',
  'Escalation conditions',
  'Verification',
  'Output contract',
  'Anti-patterns',
  'Example',
];

async function exists(target) {
  try { await access(target); return true; } catch { return false; }
}

function parseFrontmatter(text) {
  text = text.replaceAll('\r\n', '\n');
  if (!text.startsWith('---\n')) return {};
  const end = text.indexOf('\n---\n', 4);
  if (end === -1) return {};
  const out = {};
  for (const line of text.slice(4, end).split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function meaningfulLines(text) {
  return text.split(/\r?\n/).filter((line) => {
    const value = line.trim();
    return value && value !== '---' && !value.startsWith('#') && !/^[\-*]?$/.test(value);
  }).length;
}

function referencedLocalAssets(text) {
  const code = [...text.matchAll(/`((?:references|data|stacks|scripts|examples)\/[^`\n]+)`/g)].map((match) => match[1]);
  const links = [...text.matchAll(/\]\(((?:references|data|stacks|scripts|examples)\/[^)#\s]+)(?:#[^)\s]+)?\)/g)].map((match) => match[1]);
  return [...new Set([...code, ...links])];
}

function safeRelativePath(value) {
  return typeof value === 'string' && value.length > 0 && !path.isAbsolute(value) && !value.split(/[\\/]/).includes('..');
}

export async function validateSkillDirectory(skillDir, { minMeaningfulLines = 60 } = {}) {
  const errors = [];
  const warnings = [];
  const skillFile = path.join(skillDir, 'SKILL.md');
  if (!(await exists(skillFile))) return { ok: false, errors: ['missing SKILL.md'], warnings };

  const text = await readFile(skillFile, 'utf8');
  const frontmatter = parseFrontmatter(text);
  const basename = path.basename(skillDir);

  if (!frontmatter.name) errors.push('frontmatter is missing name');
  else if (frontmatter.name !== basename) errors.push(`frontmatter name "${frontmatter.name}" does not match directory "${basename}"`);
  if (!frontmatter.description || frontmatter.description.length < 30) errors.push('frontmatter description must be at least 30 characters');

  for (const section of REQUIRED_SECTIONS) {
    const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`^##\\s+${escaped}\\s*$`, 'mi').test(text)) errors.push(`missing section: ${section}`);
  }

  const lines = meaningfulLines(text);
  if (lines < minMeaningfulLines) errors.push(`SKILL.md has ${lines} meaningful lines; expected at least ${minMeaningfulLines}`);

  const placeholder = text.match(/\b(TODO|TBD|FIXME)\b|fill\s+(?:this\s+)?later|lorem ipsum|placeholder content/i);
  if (placeholder) errors.push(`placeholder marker found: ${placeholder[0]}`);

  for (const relative of referencedLocalAssets(text)) {
    if (!(await exists(path.join(skillDir, relative)))) errors.push(`referenced asset does not exist: ${relative}`);
  }

  async function validateScripts(dir) {
    if (!(await exists(dir))) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await validateScripts(target);
        continue;
      }
      if (!entry.name.endsWith('.mjs') && !entry.name.endsWith('.js')) continue;
      const syntax = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
      if (syntax.status !== 0) errors.push(`script ${path.relative(skillDir, target)} is not runnable JavaScript: ${(syntax.stderr || syntax.stdout).trim()}`);
      const source = await readFile(target, 'utf8');
      const imports = [
        ...source.matchAll(/(?:from\s+|import\s*)['"](\.{1,2}\/[^'"]+)['"]/g),
      ].map((match) => match[1]);
      for (const specifier of imports) {
        const resolved = path.resolve(path.dirname(target), specifier);
        if (!(await exists(resolved))) {
          errors.push(`script ${path.relative(skillDir, target)} has missing relative import: ${specifier}`);
        }
      }
    }
  }
  await validateScripts(path.join(skillDir, 'scripts'));
  await validateCsvFiles(skillDir, errors);

  return { ok: errors.length === 0, errors, warnings };
}

async function validateCsvFiles(skillDir, errors) {
  const dataDir = path.join(skillDir, 'data');
  const csvFiles = [];
  async function walk(dir) {
    if (!(await exists(dir))) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(target);
      else if (entry.name.endsWith('.csv')) csvFiles.push(target);
    }
  }
  await walk(dataDir);
  if (!csvFiles.length) return;

  const indexFile = path.join(dataDir, 'index.json');
  if (!(await exists(indexFile))) {
    errors.push('data contains CSV datasets but is missing data/index.json');
    return;
  }

  let index;
  try { index = JSON.parse(await readFile(indexFile, 'utf8')); }
  catch (error) { errors.push(`data/index.json is invalid JSON: ${error.message}`); return; }
  if (index.version !== 1) errors.push('data/index.json must declare version 1');
  if (index.skill !== path.basename(skillDir)) errors.push('data/index.json skill does not match directory');
  if (!Array.isArray(index.datasets) || !index.datasets.length) { errors.push('data/index.json must list at least one dataset'); return; }

  const indexed = new Set();
  for (const dataset of index.datasets) {
    if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset)) {
      errors.push('data/index.json contains a dataset that is not an object');
      continue;
    }
    const listFields = (name) => {
      const value = dataset[name];
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.some((field) => typeof field !== 'string' || !field.trim())) {
        errors.push(`data/index.json ${name} must be an array of non-empty strings`);
        return [];
      }
      const unique = new Set(value);
      if (unique.size !== value.length) errors.push(`data/index.json ${name} contains duplicates`);
      return value;
    };
    const requiredColumns = listFields('requiredColumns');
    const searchableFields = listFields('searchableFields');
    const filterFields = listFields('filterFields');
    if (dataset.idField !== undefined && (typeof dataset.idField !== 'string' || !dataset.idField.trim())) {
      errors.push('data/index.json idField must be a non-empty string');
    }
    const relative = dataset?.file;
    if (!safeRelativePath(relative) || !relative.endsWith('.csv')) { errors.push(`invalid indexed dataset path: ${relative ?? '<missing>'}`); continue; }
    if (indexed.has(relative)) errors.push(`duplicate indexed dataset: ${relative}`);
    indexed.add(relative);
    const target = path.join(skillDir, relative);
    if (!(await exists(target))) { errors.push(`indexed dataset does not exist: ${relative}`); continue; }
    let rows;
    try { rows = parseCsv(await readFile(target, 'utf8')); }
    catch (error) { errors.push(`${relative} is malformed CSV: ${error.message}`); continue; }
    if (!rows.length) { errors.push(`${relative} is an empty dataset`); continue; }
    const columns = Object.keys(rows[0]);
    const required = [...new Set([...requiredColumns, dataset.idField].filter(Boolean))];
    for (const column of required) if (!columns.includes(column)) errors.push(`${relative} is missing required column: ${column}`);
    for (const column of [...searchableFields, ...filterFields]) {
      if (!columns.includes(column)) errors.push(`${relative} indexes missing column: ${column}`);
    }
    const rowKeys = new Set();
    const idKeys = new Set();
    for (const row of rows) {
      const rowKey = JSON.stringify(columns.map((column) => row[column] ?? ''));
      if (rowKeys.has(rowKey)) errors.push(`${relative} contains duplicate row`);
      rowKeys.add(rowKey);
      if (dataset.idField) {
        const id = String(row[dataset.idField] ?? '').trim();
        if (!id) errors.push(`${relative} contains an empty ${dataset.idField}`);
        else if (idKeys.has(id)) errors.push(`${relative} contains duplicate id: ${id}`);
        idKeys.add(id);
      }
      for (const column of ['stack', 'stacks']) {
        for (const stack of String(row[column] ?? '').split(/[,;|]/).map((value) => value.trim()).filter(Boolean)) {
          if (stack !== '*' && !STACK_IDS.has(stack)) errors.push(`${relative} has invalid stack: ${stack}`);
        }
      }
      if (row.reference && (!safeRelativePath(row.reference) || !(await exists(path.join(skillDir, row.reference))))) {
        errors.push(`${relative} references missing asset: ${row.reference}`);
      }
    }
    if (dataset.reference && (!safeRelativePath(dataset.reference) || !(await exists(path.join(skillDir, dataset.reference))))) {
      errors.push(`${relative} references missing asset: ${dataset.reference}`);
    }
  }
  for (const target of csvFiles) {
    const relative = path.relative(skillDir, target).replaceAll(path.sep, '/');
    if (!indexed.has(relative)) errors.push(`${relative} is not listed in data/index.json`);
  }
}

export async function validateWorkflowStatePolicy(packageRoot, { includeDevelopmentScenarios = true } = {}) {
  const errors = [];
  const primitives = new Set(SKILLS.map((skill) => primitiveSkillIdentity(skill.id)));
  let policy;
  try {
    policy = await import('./workflow-state.js');
  } catch (error) {
    return { ok: false, errors: [`workflow-state policy unavailable: ${error.message}`] };
  }
  for (const workflow of WORKFLOW_SKILLS) {
    const stages = policy.selectableStages(workflow.id);
    if (!Array.isArray(stages) || !stages.length) {
      errors.push(`workflow-state: ${workflow.id} has no state policy coverage`);
      continue;
    }
    for (const stage of stages) {
      if (!primitives.has(primitiveSkillIdentity(stage))) errors.push(`workflow-state: ${workflow.id} policy references unknown stage ${stage}`);
    }
    const catalogStages = new Set(workflow.stages.map(primitiveSkillIdentity));
    for (const stage of stages) {
      if (!catalogStages.has(primitiveSkillIdentity(stage))) errors.push(`workflow-state: ${workflow.id} policy stage ${stage} not in catalog`);
    }
    for (const stage of workflow.stages) {
      if (!stages.some(id => primitiveSkillIdentity(id) === primitiveSkillIdentity(stage))) errors.push(`workflow-state: ${workflow.id} policy missing catalog stage ${stage}`);
    }
  }
  const moduleText = await readFile(path.join(packageRoot, 'src', 'workflow-state.js'), 'utf8').catch(() => '');
  const forbiddenPersisted = ['primaryCapability', 'authorizedAction', 'mutationPermission', 'routeAuthority'];
  for (const forbidden of forbiddenPersisted) {
    const pattern = new RegExp(`['"]${forbidden}['"]\\s*:|\\b${forbidden}\\b\\s*[:=]`, 'g');
    const matches = moduleText.match(pattern) ?? [];
    const rejectionList = (moduleText.match(/FORBIDDEN_AUTHORITY_KEYS[\s\S]{0,400}/) ?? [''])[0];
    const outsideRejection = matches.filter((m) => !rejectionList.includes(forbidden.toLowerCase()));
    if (outsideRejection.length) {
      errors.push(`workflow-state: checkpoint schema must not persist ${forbidden}`);
    }
  }
  for (const harness of ['adapters.js', 'adapter-renderers', '.opencode', '.claude', '.cursor']) {
    if (moduleText.includes(`from './${harness}`) || moduleText.includes(`from "./${harness}`) || moduleText.includes(`import '${harness}`)) {
      errors.push(`workflow-state: must not import harness module ${harness}`);
    }
  }
  for (const storage of ['.showdar/state', '~/.showdar', 'sqlite', 'telemetry']) {
    if (moduleText.toLowerCase().includes(storage.toLowerCase())) errors.push(`workflow-state: no storage layer reference ${storage}`);
  }
  // The benchmark corpus is source-only; installed packages still validate runtime policy.
  if (includeDevelopmentScenarios) {
    for (const error of (await validateWorkflowScenarioCoverage(packageRoot, policy)).errors) errors.push(error);
  }
  return { ok: errors.length === 0, errors };
}

export async function validateWorkflowScenarioCoverage(packageRoot, policy = null) {
  const errors = [];
  const primitives = new Set(SKILLS.map((skill) => primitiveSkillIdentity(skill.id)));
  const workflows = new Set(WORKFLOW_SKILLS.map((w) => w.id));
  let trace;
  try {
    trace = await import('./workflow-trace.js');
  } catch (error) {
    return { ok: false, errors: [`workflow-trace unavailable: ${error.message}`] };
  }
  const eventTypes = new Set(trace.WORKFLOW_EVENT_TYPES);
  let files;
  try {
    files = await readdir(path.join(packageRoot, 'benchmark', 'scenarios', 'workflows'));
  } catch {
    return { ok: false, errors: ['workflow-scenarios: benchmark/scenarios/workflows missing'] };
  }
  const scenarioFiles = files.filter((f) => f.endsWith('.json')).sort();
  if (!scenarioFiles.length) return { ok: false, errors: ['workflow-scenarios: no scenario files'] };
  const seenIds = new Set();
  const coverage = new Map();
  for (const file of scenarioFiles) {
    let scenario;
    try {
      scenario = JSON.parse(await readFile(path.join(packageRoot, 'benchmark', 'scenarios', 'workflows', file), 'utf8'));
    } catch (error) {
      errors.push(`workflow-scenarios: ${file} is not valid JSON (${error.message})`);
      continue;
    }
    if (seenIds.has(scenario.id)) errors.push(`workflow-scenarios: duplicate id ${scenario.id}`);
    seenIds.add(scenario.id);
    if (!workflows.has(scenario.workflow)) {
      errors.push(`workflow-scenarios: ${file} references unknown workflow ${scenario.workflow}`);
      continue;
    }
    coverage.set(scenario.workflow, (coverage.get(scenario.workflow) ?? 0) + 1);
    const catalogStages = new Set((policy?.selectableStages?.(scenario.workflow) ?? []).map(primitiveSkillIdentity));
    for (const stage of scenario.selection?.selectedStages ?? []) {
      if (!primitives.has(primitiveSkillIdentity(stage))) errors.push(`workflow-scenarios: ${file} selects unknown stage ${stage}`);
      else if (catalogStages.size && !catalogStages.has(primitiveSkillIdentity(stage))) errors.push(`workflow-scenarios: ${file} selects non-catalog stage ${stage}`);
    }
    for (const step of scenario.steps ?? []) {
      if (step.stage && !primitives.has(primitiveSkillIdentity(step.stage))) errors.push(`workflow-scenarios: ${file} step references unknown stage ${step.stage}`);
    }
    for (const entry of scenario.expected?.trace ?? []) {
      if (!eventTypes.has(entry.type)) errors.push(`workflow-scenarios: ${file} expects unknown event type ${entry.type}`);
      if (entry.stage !== null && entry.stage !== undefined && !primitives.has(primitiveSkillIdentity(entry.stage))) {
        errors.push(`workflow-scenarios: ${file} expects unknown event stage ${entry.stage}`);
      }
    }
  }
  for (const workflow of WORKFLOW_SKILLS) {
    if (!coverage.get(workflow.id)) errors.push(`workflow-scenarios: ${workflow.id} has no scenario coverage`);
  }
  return { ok: errors.length === 0, errors };
}

export async function validateRepository(packageRoot, { includeDevelopmentScenarios = true } = {}) {
  const errors = [];
  const warnings = [];
  const known = new Set(ALL_SKILLS.map((skill) => skill.id));
  const primitives = new Set([...SKILLS, ...COMPANION_SKILLS].map((skill) => skill.id));
  const skillsRoot = path.join(packageRoot, 'skills');

  if (SKILLS.length !== PRIMITIVE_COUNT || PRIMITIVE_COUNT !== 18) errors.push(`primitive skill count must remain 18 (found ${SKILLS.length})`);
  if (WORKFLOW_SKILLS.length !== WORKFLOW_COUNT || WORKFLOW_COUNT !== 4) errors.push(`workflow skill count must be 4 (found ${WORKFLOW_SKILLS.length})`);
  if (COMPANION_SKILLS.length !== COMPANION_COUNT || COMPANION_COUNT !== 4) errors.push(`companion skill count must be 4 (found ${COMPANION_SKILLS.length})`);
  if (ALL_SKILLS.length !== TOTAL_COUNT || TOTAL_COUNT !== 26) errors.push(`total installable skill count must be 26 (found ${ALL_SKILLS.length})`);

  for (const error of validateCapabilities().errors) errors.push(`capabilities: ${error}`);

  for (const skill of ALL_SKILLS) {
    const dir = path.join(skillsRoot, skill.id);
    const result = await validateSkillDirectory(dir);
    for (const error of result.errors) errors.push(`${skill.id}: ${error}`);
    warnings.push(...result.warnings.map((warning) => `${skill.id}: ${warning}`));
  }

  const primitiveIds = new Set(SKILLS.map((skill) => skill.id));
  for (const workflow of WORKFLOW_SKILLS) {
    if (!Array.isArray(workflow.stages) || !workflow.stages.length) {
      errors.push(`${workflow.id}: workflow declares no candidate stages`);
      continue;
    }
    for (const stage of workflow.stages) {
      if (!primitiveIds.has(stage)) errors.push(`${workflow.id}: references unknown primitive stage ${stage}`);
      if (stage === workflow.id) errors.push(`${workflow.id}: must not reference itself as a stage`);
    }
    if (new Set(workflow.stages).size !== workflow.stages.length) errors.push(`${workflow.id}: candidate stages contain duplicates`);
  }

  for (const error of (await validateWorkflowStatePolicy(packageRoot, { includeDevelopmentScenarios })).errors) errors.push(error);

  let canonicalRuntime;
  try {
    canonicalRuntime = await readFile(path.join(packageRoot, CANONICAL_RUNTIME_FILE));
  } catch (error) {
    errors.push(`missing canonical runtime detector: ${CANONICAL_RUNTIME_FILE} (${error.message})`);
  }
  if (canonicalRuntime) {
    for (const relative of VENDORED_RUNTIME_FILES) {
      try {
        const vendoredRuntime = await readFile(path.join(packageRoot, relative));
        if (!vendoredRuntime.equals(canonicalRuntime)) errors.push(`vendored runtime detector drift: ${relative} differs from ${CANONICAL_RUNTIME_FILE}`);
      } catch (error) {
        errors.push(`missing vendored runtime detector: ${relative} (${error.message})`);
      }
    }
  }

  if (await exists(skillsRoot)) {
    for (const entry of await readdir(skillsRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('showdar-') && !known.has(entry.name)) errors.push(`unexpected skill directory: ${entry.name}`);
    }
  }

  for (const [profile, ids] of Object.entries(PROFILES)) {
    const seen = new Set();
    for (const id of ids) {
      if (!known.has(id)) errors.push(`profile ${profile} references unknown skill ${id}`);
      if (!primitives.has(id)) errors.push(`profile ${profile} must reference only primitive skills (found ${id})`);
      if (seen.has(id)) errors.push(`profile ${profile} duplicates skill ${id}`);
      seen.add(id);
    }
    const profileFile = path.join(packageRoot, 'profiles', `${profile}.json`);
    if (!(await exists(profileFile))) errors.push(`missing profile file: profiles/${profile}.json`);
    else {
      try {
        const disk = JSON.parse(await readFile(profileFile, 'utf8'));
        if (JSON.stringify(disk.skills ?? []) !== JSON.stringify(ids)) errors.push(`profile file ${profile}.json does not match catalog`);
      } catch (error) { errors.push(`invalid profile file ${profile}.json: ${error.message}`); }
    }
  }

  const relationshipFiles = [
    'router/skill-map.yaml', 'router/triggers.yaml', 'router/conflicts.yaml',
    'bundles/bugfix.yaml', 'bundles/feature.yaml', 'bundles/design.yaml', 'bundles/upgrade.yaml', 'bundles/release.yaml',
  ];
  for (const relative of relationshipFiles) {
    const file = path.join(packageRoot, relative);
    if (!(await exists(file))) { errors.push(`missing routing asset: ${relative}`); continue; }
    const text = await readFile(file, 'utf8');
    for (const id of text.match(/showdar-[a-z-]+/g) ?? []) if (!known.has(id)) errors.push(`${relative} references unknown skill ${id}`);
  }

  const { ADAPTERS } = await import('./adapters.js');
  const {
    renderShowdarInstruction,
    renderShowdarCommand,
    renderShowdarAggregator,
    renderCursorRuleBody,
    renderManagedBlock,
  } = await import('./adapter-renderers.js');

  for (const [target, adapter] of Object.entries(ADAPTERS)) {
    if (!['codex', 'opencode', 'cursor', 'claude', 'universal'].includes(target)) {
      errors.push(`adapter references unknown AI target: ${target}`);
    }
    if (adapter.commands && !Array.isArray(adapter.commands.destination)) {
      errors.push(`adapter ${target} has invalid command destination`);
    }
  }

  const sampleIds = ['showdar-debug', 'showdar-test'];
  const instructionA = renderShowdarInstruction(sampleIds);
  const instructionB = renderShowdarInstruction([...sampleIds].reverse());
  if (instructionA !== instructionB) errors.push('canonical instruction renderer is not deterministic');
  if (renderShowdarCommand('showdar-debug') !== renderShowdarCommand('showdar-debug')) {
    errors.push('canonical command renderer is not deterministic');
  }
  const aggregator = renderShowdarAggregator(sampleIds);
  if (!aggregator.includes('$ARGUMENTS')) errors.push('generated aggregator does not accept $ARGUMENTS');
  for (const id of sampleIds) if (!aggregator.includes(id)) errors.push(`generated aggregator does not list ${id}`);
  const commandBody = renderShowdarCommand('showdar-debug');
  if (!commandBody.includes('$ARGUMENTS')) errors.push('generated command does not accept $ARGUMENTS');
  if (!commandBody.includes('showdar-debug')) errors.push('generated command does not route to showdar-debug');

  const agentsBlock = renderManagedBlock(sampleIds, 'block');
  const claudeBlock = renderManagedBlock(sampleIds, 'block');
  const cursorRule = renderCursorRuleBody(sampleIds);
  if (!agentsBlock.includes('showdar-skills:start') || !agentsBlock.includes('showdar-skills:end')) {
    errors.push('AGENTS managed block is missing markers');
  }
  if (!claudeBlock.includes('showdar-skills:start') || !claudeBlock.includes('showdar-skills:end')) {
    errors.push('CLAUDE managed block is missing markers');
  }
  if (!cursorRule.includes('alwaysApply: true')) errors.push('Cursor rule must always apply for Git pre-write safety guidance');
  if (!cursorRule.includes('showdar guard --mutation local-write --json')) errors.push('Cursor rule must include Git pre-write guard');

  const commandDir = path.join(packageRoot, 'commands', 'opencode', 'showdar');
  if (await exists(commandDir)) {
    for (const entry of await readdir(commandDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        const text = await readFile(path.join(commandDir, entry.name), 'utf8');
        for (const id of text.match(/showdar-[a-z-]+/g) ?? []) {
          if (!known.has(id)) errors.push(`commands/opencode/showdar/${entry.name} references unknown skill ${id}`);
        }
      }
    }
  }

  for (const [profile, ids] of Object.entries(PROFILES)) {
    for (const id of ids) {
      if (!primitives.has(id)) errors.push(`profile ${profile} must reference only primitive skills (found ${id})`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}
