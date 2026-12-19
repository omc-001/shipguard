import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRovoAccountId } from '../src/rovo-agent.js';

function route(strings, ...values) {
  return strings.reduce((result, part, index) => result + part + (values[index] || ''), '');
}

describe('Rovo invocation account identity', () => {
  it('uses accountId from invocationContext without making a Jira request', async () => {
    let requests = 0;
    const accountId = await resolveRovoAccountId('context-account', async () => { requests += 1; }, route);
    assert.equal(accountId, 'context-account');
    assert.equal(requests, 0);
  });

  it('resolves a missing invocation accountId with the asUser /myself request', async () => {
    const requests = [];
    const accountId = await resolveRovoAccountId('', async (path) => {
      requests.push(String(path));
      return { ok: true, json: async () => ({ accountId: 'resolved-account' }) };
    }, route);
    assert.equal(accountId, 'resolved-account');
    assert.deepEqual(requests, ['/rest/api/3/myself']);
  });
});
