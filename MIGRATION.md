# Implementation skill naming transition

Explicit CLI skill selections accept both `build` / `showdar-build` and
`implement` / `showdar-implement`. All four resolve to the one skill this
version ships, `showdar-implement` (for example, `showdar add implement`).
The alias does not install a second skill. Project and global setup
in Replace mode will not replace or remove a modified, managed implementation skill or
command. If setup reports a conflict, preserve the edits and reconcile
the file before retrying; don't delete it just to force the refresh.

Additive project and global installs also check affected native skills and
generated commands before updating them, including commands for a later member
in a batch. A foreign destination or a modified owned file blocks the preflight;
it is never silently overwritten.
Existing project and global manifests keep the old name until a verified
Replace. Additive requests that include the implementation skill stop before
changing anything if that scope still selects the old name. For example, to
preview an existing OpenCode developer profile:

```sh
showdar setup --mode replace --scope project --ai opencode --profile developer --dry-run
```

Use your actual scope, target, profile (or `--skills`/`--workflow`), and any
extra built-in skills you intend to keep. The preview shows the intended
selection; file and ownership checks run when you apply it. Once reviewed,
replace `--dry-run` with `--yes`. Installed extension packs and standalone
workflows are preserved; the generated managed instruction block is refreshed,
leaving surrounding user text in place. Do not manually adopt or remove
implementation assets owned by another installer.

If the old global skill is visible to that project, replace the global selection
first, then update dependent projects. A project-owned legacy skill can still
be visible alongside the global new name until that project's Replace completes.

During workflow validation and resume, the two full skill IDs refer to one
implementation stage. Stored stage names and receipt contents (including
provenance) are preserved; checkpoints with both names scheduled for that
stage are rejected. This does not change verification or authorization rules.

During the naming transition, routing can discover a preserved legacy
installation only at a native target path with one matching v2 ownership
record and the original recorded hash. When this fallback is used,
`availability.legacyImplementation` shows the name to load. This is
read-only: unowned or edited legacy files are not adopted or changed.

---

# Upgrade from v0.17.0 to v0.18.0

No manifest, workflow-state or profile migration is required. The catalog remains 18 primitives, four companions and four workflows. Setup now exposes companions and shows profile-included skills separately; installed selections are not automatically changed.

Update the CLI with `showdar update` (or your existing package manager). Refresh an unchanged CLI-managed profile additively with `showdar add profile developer --ai cursor`, using your actual profile and target; or run `showdar setup` in Add mode. Additive operations preserve other installed and user-owned skills. Replace mode is explicit and changes the managed selection. Modified managed skills are protected by ownership hashes: inspect/reconcile the conflict rather than deleting them to force an upgrade. Global installations use `--scope global`.

Plan/task IDs, canonical document locations, prior receipts and approval boundaries are retained. Read revised skill references after refreshing; source instructions and static tests do not establish measured agent-quality gains. TASK-002 remains experimental and is not required to upgrade stable skills.

---

# v0.17.0 companion and documentation changes

`showdar-tdd` is a new optional companion installable with `showdar add tdd --ai cursor`; developer/backend/qa/full profiles include it. Existing installations retain their selection until explicitly updated. Canonical default plan and approved-spec documents now live under `docs/showdar/plans/` and `docs/showdar/specs/`. Existing project documentation conventions are never migrated or overwritten automatically. TDD is evidence-based RED → GREEN → REFACTOR where runnable tests exist, not a source of implicit Git or deployment authority.

# Upgrade from v0.16.0 to v0.17.0

The native skill `showdar-refine` is retired, and `showdar-brainstorm` is its sole replacement. **No CLI alias**: `showdar add refine` and `showdar add showdar-refine` are rejected. Use `showdar add brainstorm` or update the project profile.

For CLI-managed installs, `showdar init --profile developer --ai cursor` or `showdar add brainstorm --ai cursor` migrates matching owned v0.16 native files and commands only when their recorded hashes still match. If a managed file was modified, migration stops without deleting user changes. Independently installed skills (e.g. via `npx skills add`) have no Showdar ownership record: inspect and update them with their original installer.

Plans may stay in chat for small tasks. Complex, staged or cross-session plans can be saved to a repository's existing canonical plan path (default `docs/showdar/plans/<feature>.md`) with task IDs, dependencies and verification ledger. Build checks actual source/tests before completing tasks. A plan never stores authorization or replaces lifecycle checkpoints.

---

# Migrating to 0.8.0

0.8.0 adds local declarative extensibility (extension packs, custom
workflows, user-owned project overrides) over the unchanged 0.7
runtime. No user action is required.

- Existing 0.7 installs and configs remain valid: manifest stays
  version 2 (the `extensions` object is optional and additive),
  workflow state stays schemaVersion 1, and existing checkpoints remain
  valid.
- Built-in workflows (`showdar-feature`, `showdar-bugfix`,
  `showdar-release`, `showdar-incident`), the six built-in profiles,
  adapters, and Phase 6G authority are unchanged.
- Extensions are opt-in: `add-pack`, `add-workflow`, `init --pack`,
  `list --extensions`. Project overrides in `.showdar/overrides.json`
  are user-owned; Showdar reads and validates the file but never
  rewrites or deletes it.
- Pack sources in 0.8 are local directories/workspace paths only;
  tarball, URL, Git, and npm/registry sources are rejected.

# Migrating to 0.7.0

0.7.0 adds deterministic workflow trace projection
(`src/workflow-trace.js`) and a workflow benchmark corpus over the
unchanged 0.6 runtime. No user action is required.

- Existing 0.6 installs and configs remain valid: no workflow-state
  schema migration (still schemaVersion 1), no config migration, no
  adapter migration, no checkpoint migration.
- Runtime workflow semantics are unchanged; traces observe released
  behavior only and never affect execution, routing, or authority.
- The new `src/workflow-trace.js` module ships in the package; benchmark
  scenarios, schema, loader, and eval driver are development/release
  tooling and do not ship.
- No telemetry, network reporting, automatic storage, or tracking is
  introduced.

# Migrating to 0.6.0

0.6.0 adds portable workflow execution state (`src/workflow-state.js`,
schemaVersion 1) over the unchanged 15 primitives, 4 workflows, and Phase 6G
authority.

- Existing 0.5 installs and configs remain valid; no adapter or config
  migration is required.
- The four workflows now support explicit portable execution state:
  stage selection and progression, evidence-backed skipping, stage vs
  workflow completion, interruption, and resume.
- Checkpoints are plain JSON at schemaVersion 1. Persistence is owned by
  the caller or harness; Showdar 0.6 defines no state directory, backend,
  session registry, or telemetry.
- Resume always re-resolves current context through Phase 6G. Stale
  checkpoints return `BLOCKED` with `replanRequired` instead of silently
  continuing.
- Checkpoints never persist authority. No migration of prior route or
  authority state exists or is needed.
- No config change is required. Callers that never persist a checkpoint
  keep the previous ephemeral-only behavior.

# Migrating to 0.5.0

0.5.0 adds a thin native adapter layer over the unchanged portable core.
Existing 0.4 `.showdar.json` v2 configs remain valid; no schema bump is
required (adapter metadata is additive and optional).

- Re-running `showdar init ...` may add native adapter artifacts for the
  selected harness. Existing skill content remains unchanged when hashes
  match.
- Claude: 0.5 adds the `CLAUDE.md` managed block plus native Showdar
  command files under `.claude/commands/showdar/`.
- Cursor: 0.5 adds `.cursor/rules/showdar.mdc` (Apply Intelligently,
  `alwaysApply: false`, no globs).
- OpenCode: existing command behavior is extended through the canonical
  generated command lifecycle (one direct command per installed skill plus
  `/showdar/skill`).
- `--ai all` is a defined compatibility aggregate: all skill roots,
  OpenCode and Claude commands, and only the `AGENTS.md` block (no
  `CLAUDE.md` block, no Cursor rule).
- Global scope installs skills and OpenCode/Claude commands where
  applicable, with no managed global instruction files.
- Removal deletes only Showdar-owned adapter artifacts and managed blocks;
  user content outside Showdar markers remains intact.
- Portable skill/workflow semantics and Phase 6G authority are unchanged.

# Migrating to 0.4.0

0.4.0 adds four optional workflow skills over the unchanged 15 primitives:

```bash
showdar add feature
showdar add bugfix
showdar add release
showdar add incident
```

- 0.3.0 `.showdar.json` v2 configs remain valid; no config-version migration
  is required.
- All 15 primitive IDs remain unchanged.
- Profile behavior and composition are unchanged: `minimal` (8), `developer`
  (12), `backend` (14), `qa` (9), `product` (6), `full` (15 primitives).
- Workflows are additive and optional; they complement rather than replace
  primitives. Nothing is removed.
- No Phase 6G routing migration is required; the authority engine and the
  15-capability primitive taxonomy are unchanged.
- Single primitive requests keep resolving to primitives; whole-task or
  lifecycle requests may select a workflow.

# Migrating to 0.3.0

## Skill install roots

`--ai universal` still installs to `.agents/skills` (project) and
`~/.agents/skills` (global). Explicit harness targets now use their native
roots:

- OpenCode: `.opencode/skills` / `~/.config/opencode/skills`
- Cursor: `.cursor/skills` / `~/.cursor/skills`
- Claude Code: `.claude/skills` / `~/.claude/skills`
- Codex: `.agents/skills` / `~/.agents/skills`

One invocation installs to one resolved root only; no compatibility copies
are made automatically.

## Existing projects

Existing `.showdar.json` v2 configs remain valid. No config-version migration
is required. Re-running `showdar init` with an explicit `--ai` target moves
managed skills to the newly requested native root; the previous root is not
silently deleted unless existing Showdar stale-cleanup semantics apply.

## Profiles

Profile names and composition are unchanged:

- `minimal` (8), `developer` (12), `backend` (14), `qa` (9), `product` (6),
  `full` (15).
- `mobile` and `web` remain accepted as deprecated aliases for `developer`;
  manifests store the canonical name.

## Single-skill additions

Use `showdar add <skill>` instead of re-running a larger profile to add one
skill:

```bash
showdar add debug
showdar add security --ai cursor
showdar add review --scope global --ai claude
```

Additions preserve the configured profile and are idempotent.

## Routing behavior

0.3.0 uses stricter deny-by-default authority semantics. Conditional,
hypothetical, contextual, and negated actions stay non-authoritative until
current request semantics permit them, and risk metadata no longer overrides
an explicit governing action. Do not assume byte-identical routing with older
releases where behavior intentionally tightened.
