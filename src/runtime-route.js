import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { ALL_SKILLS, primitiveSkillIdentity, SKILLS } from './catalog.js';
import { globalSkillRootFor, NATIVE_TARGETS, resolveTargets, skillRootFor } from './adapters.js';
import { resolveIntentFromPrompt } from './intent-resolver/index.js';
import { assertSafeManagedPath } from './path-safety.js';
import { hashTree, hasVerifiedCanonicalImplementation } from './project.js';

async function readJson(file) {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Manifest must be an object.');
    return value;
  }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error(`Cannot read Showdar manifest: ${error.message}`); }
}

async function skillPresent(root, relative) {
  const file = path.resolve(root, relative, 'SKILL.md');
  await assertSafeManagedPath(root, file);
  try { return (await stat(file)).isFile(); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

const LEGACY_IMPLEMENTATION_ID = 'showdar-build';
const IMPLEMENTATION_ID = SKILLS.find(({ id }) => primitiveSkillIdentity(id) === LEGACY_IMPLEMENTATION_ID)?.id;

function hasImplementationSelection(manifest) {
  return manifest?.version === 2 && Array.isArray(manifest.skills) &&
    manifest.skills.filter((id) => primitiveSkillIdentity(id) === LEGACY_IMPLEMENTATION_ID).length === 1;
}

async function hasOwnedImplementation(baseRoot, manifest, roots, id, scope) {
  if (manifest?.scope !== scope || !hasImplementationSelection(manifest) || !Array.isArray(manifest.files)) return false;
  for (const root of roots) {
    const relative = path.relative(baseRoot, path.join(root, id)).replaceAll(path.sep, '/');
    const entries = manifest.files.filter((entry) => entry?.path === relative);
    if (entries.length !== 1 || !/^[a-f0-9]{64}$/.test(entries[0].hash ?? '')) continue;
    if (await skillPresent(baseRoot, relative) && await hashTree(path.join(baseRoot, relative)) === entries[0].hash) return true;
  }
  return false;
}

// ponytail: inline JSON trigger arrays only; use a YAML parser if the canonical format changes.
// The canonical map uses JSON-compatible inline trigger arrays. Read only that
// documented subset; this is discovery data, never an authority input.
export async function discoverDomain(prompt, packageRoot) {
  const map = await readFile(path.join(packageRoot, 'router/skill-map.yaml'), 'utf8');
  const specialized = new Set(SKILLS.filter(s => primitiveSkillIdentity(s.id) !== `showdar-${s.domain}`).map(s => s.id));
  const text = String(prompt).normalize('NFC').toLowerCase();
  const matches = [];
  for (const entry of map.matchAll(/^  [\w-]+:\n    triggers: (\[[^\n]*\])\n    skill: ([\w-]+)$/gm)) {
    if (!specialized.has(entry[2])) continue;
    const triggers = JSON.parse(entry[1]);
    if (triggers.some(trigger => {
      const phrase = trigger.normalize('NFC').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![\\p{L}\\p{N}])${phrase}(?![\\p{L}\\p{N}])`, 'u').test(text);
    }) || text.includes(entry[2])) matches.push(entry[2]);
  }
  return [...new Set(matches)].sort();
}

export function projectLifecycle(route) {
  return { primary: route.primary.skill, advisors: [...route.advisors] };
}

export async function routeRequest({ prompt, cwd, packageRoot, home = homedir() }) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('A non-empty prompt is required. Use --stdin or --prompt.');
  const canonical = resolveIntentFromPrompt(prompt);
  const lifecycle = projectLifecycle(canonical);
  // Keep the frozen resolver's evidence and authority; translate only the CLI skill ID.
  if (IMPLEMENTATION_ID && lifecycle.primary === LEGACY_IMPLEMENTATION_ID) lifecycle.primary = IMPLEMENTATION_ID;
  if (IMPLEMENTATION_ID) lifecycle.advisors = lifecycle.advisors.map((id) => id === LEGACY_IMPLEMENTATION_ID ? IMPLEMENTATION_ID : id);
  const domain = { matches: await discoverDomain(prompt, packageRoot) };
  await assertSafeManagedPath(cwd, path.join(cwd, '.showdar.json'));
  const manifest = await readJson(path.join(cwd, '.showdar.json'));
  const installed = new Set();
  let legacyImplementation = null;
  if (manifest) {
    if (manifest.version !== 2 || !Array.isArray(manifest.skills) || !Array.isArray(manifest.files)) throw new Error('Invalid managed Showdar manifest v2.');
    for (const id of manifest.skills) {
      if (typeof id !== 'string' || id === IMPLEMENTATION_ID || !ALL_SKILLS.some(s => s.id === id)) continue;
      for (const entry of manifest.files) {
        if (typeof entry.path === 'string' && path.basename(entry.path) === id && await skillPresent(cwd, entry.path)) installed.add(id);
      }
    }
    if (manifest.satisfiedByGlobal?.length || manifest.skills.length) {
      const globalPath = path.join(home, '.showdar/global.json');
      await assertSafeManagedPath(home, globalPath);
      const global = await readJson(globalPath);
      const owned = new Set((global?.files ?? []).map(e => e.path));
      for (const entry of manifest.satisfiedByGlobal ?? []) {
        // A differently spelled implementation selection must use the strict ownership fallback below.
        if (primitiveSkillIdentity(entry.skill) === LEGACY_IMPLEMENTATION_ID) continue;
        if (manifest.skills.includes(entry.skill) && typeof entry.path === 'string' && path.basename(entry.path) === entry.skill && owned.has(entry.path) && await skillPresent(home, entry.path)) installed.add(entry.skill);
      }
      const targets = manifest.targets?.length ? manifest.targets : manifest.ai ? resolveTargets(manifest.ai) : [];
      for (const target of targets) {
        const root = globalSkillRootFor(target, { homeRoot: home });
        for (const id of manifest.skills) {
          if (id === IMPLEMENTATION_ID || !ALL_SKILLS.some(skill => skill.id === id)) continue;
          const relative = path.relative(home, path.join(root, id)).replaceAll(path.sep, '/');
          if (owned.has(relative) && await skillPresent(home, relative)) installed.add(id);
        }
      }
      if (IMPLEMENTATION_ID && !installed.has(IMPLEMENTATION_ID) && hasImplementationSelection(manifest)) {
        const knownTargets = targets.filter((target) => NATIVE_TARGETS.includes(target));
        const projectRoots = knownTargets.map((target) => skillRootFor(target, cwd));
        const globalRoots = knownTargets.map((target) => globalSkillRootFor(target, { homeRoot: home }));
        const hasCanonical = async (base, record, roots, scope) => {
          if (IMPLEMENTATION_ID === LEGACY_IMPLEMENTATION_ID) return false;
          for (const root of roots) {
            if (await hasVerifiedCanonicalImplementation(base, record, path.join(root, IMPLEMENTATION_ID), scope)) return true;
          }
          return false;
        };
        if (await hasCanonical(cwd, manifest, projectRoots, 'project')) {
          installed.add(IMPLEMENTATION_ID);
        } else if (await hasOwnedImplementation(cwd, manifest, projectRoots, LEGACY_IMPLEMENTATION_ID, 'project')) {
          installed.add(IMPLEMENTATION_ID);
          legacyImplementation = LEGACY_IMPLEMENTATION_ID;
        } else if (await hasCanonical(home, global, globalRoots, 'global')) {
          installed.add(IMPLEMENTATION_ID);
        } else if (await hasOwnedImplementation(home, global, globalRoots, LEGACY_IMPLEMENTATION_ID, 'global')) {
          installed.add(IMPLEMENTATION_ID);
          legacyImplementation = LEGACY_IMPLEMENTATION_ID;
        }
      }
    }
  }
  return {
    intent: canonical.intent,
    lifecycle,
    domain,
    availability: {
      managed: manifest !== null,
      ...(legacyImplementation ? { legacyImplementation } : {}),
      installed: manifest ? [...installed].sort() : null,
      missingLifecyclePrimary: manifest ? !installed.has(lifecycle.primary) : null,
      missingAdvisors: manifest ? lifecycle.advisors.filter(id => !installed.has(id)) : null,
      missingDomainMatches: manifest ? domain.matches.filter(id => !installed.has(id)) : null,
    },
  };
}

export function formatRoute(data) {
  const { lifecycle, domain, intent, availability: a } = data;
  const lines = [`Lifecycle: ${lifecycle.primary}`, `Domain: ${domain.matches.join(', ') || 'none'}`, `Advisors: ${lifecycle.advisors.join(', ') || 'none'}`, `Mutation: ${intent.mutation}`];
  lines.push(`Availability: ${!a.managed ? 'not-managed / unknown' : a.missingLifecyclePrimary ? 'lifecycle not installed' : 'lifecycle installed'}`);
  if (a.managed) {
    if (lifecycle.primary === 'showdar-implement' && a.missingLifecyclePrimary === false &&
        a.installed.includes(lifecycle.primary) && a.legacyImplementation === LEGACY_IMPLEMENTATION_ID) {
      lines.push(`Load the installed implementation skill as ${a.legacyImplementation}.`);
    }
    for (const id of [lifecycle.primary, ...lifecycle.advisors, ...domain.matches]) {
      const present = a.installed.includes(id);
      lines.push(`${id}: ${present ? 'installed' : 'not installed'}`);
      if (!present) lines.push(`Suggested command: showdar add ${id.replace(/^showdar-/, '')}`);
    }
  }
  return lines.join('\n');
}
