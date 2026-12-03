import assert from 'node:assert/strict';
import test from 'node:test';
import {
  completeStage, createWorkflowState, deserializeWorkflowState, interruptWorkflow,
  requiredStages, resumeFromCheckpoint, selectableStages, serializeWorkflowState,
  startStage, validateWorkflowState,
} from '../src/workflow-state.js';
import { createExecutionState, getStopConditions, resolveDecision } from '../src/evidence-state.js';

const legacy = 'showdar-build';
const current = 'showdar-implement';
const workflowId = 'showdar-feature';
const withCurrentName = (stages) => stages.map((stage) => stage === legacy ? current : stage);
const renamedCatalog = {
  selectableStages: { [workflowId]: withCurrentName(selectableStages(workflowId)) },
  requiredStages: { [workflowId]: withCurrentName(requiredStages(workflowId)) },
};
const receipt = (source, kind = 'change-implemented') => ({
  source, kind, quality: 'verified', detail: 'Reviewed output',
  timestamp: '2026-10-29T10:00:00.000Z',
  provenance: { path: 'receipts/showdar-build.json', digest: 'sha256:original' },
});

test('a legacy checkpoint resumes under the renamed catalog without rewriting stage or receipt strings', () => {
  const created = createWorkflowState(workflowId, { candidateStages: requiredStages(workflowId) });
  assert.ok(created.ok);
  const understood = completeStage(startStage(created.value, 'showdar-understand'), 'showdar-understand',
    [receipt('showdar-understand', 'architecture-understood')]);
  const checkpoint = serializeWorkflowState(interruptWorkflow(understood, 'pause'));
  const options = { extensionCatalog: renamedCatalog };
  assert.equal(serializeWorkflowState(deserializeWorkflowState(checkpoint, options), options), checkpoint);
  const resumed = resumeFromCheckpoint(checkpoint, { primary: { skill: current } }, options);
  assert.equal(resumed.replanRequired, false);
  assert.equal(resumed.state.nextStage, legacy);
  const active = startStage(resumed.state, current);
  assert.equal(active.activeStage, legacy);
  assert.throws(() => completeStage(active, current, [receipt('showdar-test')]), /must match completing stage/);
  const completed = completeStage(active, current, [receipt(current)]);
  assert.equal(completed.completedStages.at(-1).stage, legacy);
  assert.deepEqual(completed.completedStages.at(-1).evidenceReceipts, [receipt(current)]);
  assert.equal(completed.nextStage, 'showdar-test');
  const bytes = serializeWorkflowState(completed, options);
  assert.equal(serializeWorkflowState(deserializeWorkflowState(bytes), options), bytes);
});

test('the two spellings count as one stage but do not authorize unrelated stages or duplicate scheduling', () => {
  const candidateStages = requiredStages(workflowId);
  const created = createWorkflowState(workflowId, { candidateStages: withCurrentName(candidateStages) });
  assert.ok(created.ok);
  for (const field of ['candidateStages', 'selectedStages']) {
    const aliasDuplicate = { ...created.value, [field]: [...created.value[field], legacy] };
    assert.match(validateWorkflowState(aliasDuplicate).errors.join('; '), /must not schedule both/);
  }
  const ambiguous = {
    ...renamedCatalog,
    selectableStages: { [workflowId]: [...renamedCatalog.selectableStages[workflowId], legacy] },
  };
  assert.match(validateWorkflowState(created.value, { extensionCatalog: ambiguous }).errors.join('; '), /must not schedule both/);
  const release = createWorkflowState('showdar-release', { candidateStages: ['showdar-quality', 'showdar-ship', current] });
  assert.equal(release.ok, false);
});

test('evidence states and stop conditions accept only the exact supported implementation names', () => {
  const state = createExecutionState({ primary: current });
  assert.ok(state.ok);
  assert.equal(state.value.primary, current);
  const decision = createExecutionState({ decision: { type: 'handoff', target: current, reasons: ['approved'] } });
  assert.ok(decision.ok);
  assert.equal(decision.value.decision.target, current);
  assert.equal(createExecutionState({ primary: 'implement' }).ok, false);
  assert.ok(getStopConditions(current).length > 0);
  assert.deepEqual(getStopConditions(current), getStopConditions(legacy));
  const decisionContext = {
    intent: { action: 'implement' },
    routePlan: { primary: { skill: current } },
    verificationPlan: { required: ['targeted-test'] },
  };
  const implemented = { kind: 'change-implemented', status: 'verified' };
  const withEvidence = (evidence) => createExecutionState({ primary: current, evidence }).value;
  assert.equal(resolveDecision(withEvidence([implemented]), decisionContext).decision.type, 'continue');
  assert.equal(resolveDecision(withEvidence([implemented, { kind: 'targeted-tests-passed', status: 'verified' }]),
    decisionContext).decision.type, 'complete');
});
