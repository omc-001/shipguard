import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { executeStoredRemediationPlan, storeRemediationPlan, remediationPlanStorageKey } from '../src/services/remediationPlan.mjs';

function fakeKvs() {
  const records = new Map();
  return {
    records,
    async get(key) { return records.get(key) || null; },
    async set(key, value, options = {}) {
      if (options.keyPolicy === 'FAIL_IF_EXISTS' && records.has(key)) throw new Error('exists');
      records.set(key, structuredClone(value));
    },
    async delete(key) { records.delete(key); },
  };
}

const identity = {
  installationId: 'install-test', product: 'jira', accountId: 'account-1', site: 'cloud-test',
  projectKey: 'PRJ', versionName: 'Release 1', versionId: 'version-1',
};
const proposedActions = [
  { id: 'assign-unassigned', type: 'assign', issueKeys: ['PRJ-1'], label: 'Assign PRJ-1' },
  { id: 'nudge-PRJ-1', type: 'comment', issueKey: 'PRJ-1', commentLines: ['Static safe comment'] },
];

function applyPayload(overrides = {}) {
  return {
    approved: true, confirmation: 'CONFIRM', planId: 'plan-1', actionIds: ['assign-unassigned'],
    projectKey: 'PRJ', versionName: 'Release 1', versionId: 'version-1', ...overrides,
  };
}

describe('stored Path to GO plans', () => {
  it('stores a 30-minute proposal, applies selected IDs only, re-scores, and marks actions executed', async () => {
    const kvs = fakeKvs();
    let writes = 0;
    const stored = await storeRemediationPlan({ kvs, identity, actions: proposedActions, planId: 'plan-1' });
    assert.equal(stored.actions.length, 2);
    assert.equal(stored.actions.every((action) => action.executed === false), true);
    const record = kvs.records.get(remediationPlanStorageKey(identity, 'plan-1'));
    assert.equal(record.expiresAt - record.createdAt, 30 * 60_000);

    const result = await executeStoredRemediationPlan({
      kvs, identity, payload: applyPayload(),
      executeActions: async (actions) => {
        writes += actions.length;
        assert.deepEqual(actions.map((action) => action.id), ['assign-unassigned']);
        return { succeeded: 1, failed: 0, results: [{ id: 'assign-unassigned-PRJ-1', ok: true, message: 'Assigned PRJ-1.' }] };
      },
      rescore: async () => ({ score: 85, verdict: 'GO' }),
    });
    assert.equal(result.alreadyDone, false);
    assert.deepEqual(result.updated, { score: 85, verdict: 'GO' });
    const saved = await kvs.get(remediationPlanStorageKey(identity, 'plan-1'));
    assert.equal(saved.actions[0].executed, true);
    assert.equal(saved.actions[0].result.ok, true);
    assert.equal(saved.actions[1].executed, false);
    assert.equal(writes, 1);
  });

  it('rejects plans owned by another user, another version, or with unknown action IDs', async () => {
    const kvs = fakeKvs();
    await storeRemediationPlan({ kvs, identity, actions: proposedActions, planId: 'plan-1' });
    const dependencies = { kvs, identity, payload: applyPayload(), executeActions: async () => { throw new Error('must not write'); }, rescore: async () => ({}) };
    await assert.rejects(executeStoredRemediationPlan({ ...dependencies, identity: { ...identity, accountId: 'account-2' } }), /another Atlassian user/);
    await assert.rejects(executeStoredRemediationPlan({ ...dependencies, payload: applyPayload({ versionName: 'Release 2' }) }), /project or release changed/);
    await assert.rejects(executeStoredRemediationPlan({ ...dependencies, payload: applyPayload({ versionId: 'version-2' }) }), /project or release changed/);
    await assert.rejects(executeStoredRemediationPlan({ ...dependencies, payload: applyPayload({ actionIds: ['not-in-plan'] }) }), /not in this stored plan/);
  });

  it('rejects expired plans and preserves installation and product storage boundaries', async () => {
    const kvs = fakeKvs();
    await storeRemediationPlan({ kvs, identity, actions: proposedActions, planId: 'plan-1' });
    const key = remediationPlanStorageKey(identity, 'plan-1');
    const saved = await kvs.get(key);
    saved.expiresAt = 0;
    await kvs.set(key, saved);
    await assert.rejects(executeStoredRemediationPlan({
      kvs, identity, payload: applyPayload(), executeActions: async () => ({}), rescore: async () => ({}),
    }), /expired/);
    await assert.rejects(executeStoredRemediationPlan({
      kvs, identity, payload: applyPayload({ planId: 'unknown-plan' }), executeActions: async () => ({}), rescore: async () => ({}),
    }), /expired/);
    assert.notEqual(remediationPlanStorageKey(identity, 'plan-1'), remediationPlanStorageKey({ ...identity, installationId: 'another-install' }, 'plan-1'));
    assert.notEqual(remediationPlanStorageKey(identity, 'plan-1'), remediationPlanStorageKey({ ...identity, product: 'confluence' }, 'plan-1'));
  });

  it('returns already done on repeat execution without running duplicate writes', async () => {
    const kvs = fakeKvs();
    await storeRemediationPlan({ kvs, identity, actions: proposedActions, planId: 'plan-1' });
    let writes = 0;
    const dependencies = {
      kvs, identity, payload: applyPayload(), executeActions: async () => {
        writes += 1;
        return { succeeded: 1, failed: 0, results: [{ id: 'assign-unassigned-PRJ-1', ok: true }] };
      }, rescore: async () => ({ score: 85, verdict: 'GO' }),
    };
    await executeStoredRemediationPlan(dependencies);
    const repeated = await executeStoredRemediationPlan(dependencies);
    assert.equal(repeated.alreadyDone, true);
    assert.match(repeated.message, /already done/);
    assert.equal(writes, 1);
  });

  it('requires explicit approval, rejects disabled action types, and prevents empty confirmation', async () => {
    const kvs = fakeKvs();
    await storeRemediationPlan({ kvs, identity, actions: [{ id: 'no-confluence', type: 'unavailable', disabled: true }], planId: 'plan-1' });
    await assert.rejects(executeStoredRemediationPlan({
      kvs, identity, payload: applyPayload({ approved: false }), executeActions: async () => ({}), rescore: async () => ({}),
    }), /Explicitly confirm/);
    await assert.rejects(executeStoredRemediationPlan({
      kvs, identity, payload: applyPayload({ actionIds: ['no-confluence'] }), executeActions: async () => ({}), rescore: async () => ({}),
    }), /cannot be executed/);
  });
});
