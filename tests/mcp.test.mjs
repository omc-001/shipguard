import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPathToGoPreview, searchMyReleaseBlockers } from '../src/mcp.js';

function route(strings, ...values) {
  return strings.reduce((result, part, index) => result + part + (values[index] || ''), '');
}

describe('ShipGuard MCP read-only Jira pagination', () => {
  it('collects more than 50 personally fixable issues using nextPageToken', async () => {
    const requests = [];
    const firstPage = Array.from({ length: 60 }, (_, index) => ({
      key: `PRJ-${index + 1}`,
      fields: { summary: `Issue ${index + 1}`, priority: { name: 'High' }, status: { name: 'Open' } },
    }));
    const secondPage = Array.from({ length: 15 }, (_, index) => ({
      key: `PRJ-${index + 61}`,
      fields: { summary: `Issue ${index + 61}`, priority: { name: 'Medium' }, status: { name: 'Open' } },
    }));
    const requestJira = async (path, options = {}) => {
      if (path.endsWith('/myself')) return { ok: true, json: async () => ({ accountId: 'acct-1', displayName: 'Test User' }) };
      const body = JSON.parse(options.body);
      requests.push({ path: String(path), body });
      if (!body.nextPageToken) return { ok: true, json: async () => ({ issues: firstPage, nextPageToken: 'page-2', isLast: false }) };
      return { ok: true, json: async () => ({ issues: secondPage, isLast: true }) };
    };

    const result = await searchMyReleaseBlockers({ requestJira, routeFn: route, projectKey: 'PRJ' });
    assert.equal(requests.length, 2);
    assert.equal(requests[1].body.nextPageToken, 'page-2');
    assert.equal(result.totalPersonallyFixable, 75);
    assert.equal(result.blockers.length, 75);
    assert.equal(result.hasMore, false);
  });
});

describe('ShipGuard MCP Path to GO preview', () => {
  function evaluation({ score = 65, verdict = 'CAUTION', selectedVersion = { id: 'v-1', name: 'Release 1' },
    confluence = { available: true, verified: true }, scopeMode = 'version' } = {}) {
    return {
      selectedProject: { key: 'PRJ' }, selectedVersion, confluence, scopeMode, issuesHasMore: false,
      report: { score, verdict, pathToGo: {
        shipGuardPoints: score < 80 ? 10 : 0,
        steps: score < 80 ? [{ ruleId: 'UNASSIGNED_ISSUE', title: 'Assign open issues', remediation: 'Assign an owner.', pointsRecovered: 10 }] : [],
        teamPoints: score < 80 ? 5 : 0,
        teamSteps: score < 80 ? [{ ruleId: 'MISSING_AC', title: 'Add acceptance criteria', remediation: 'Document criteria.', pointsRecovered: 5 }] : [],
        projectedScore: score < 80 ? 75 : score,
        projectedVerdict: score < 80 ? 'CAUTION' : 'GO',
        teamScore: score < 80 ? 80 : score,
        teamReachable: true,
      } },
    };
  }

  it('returns the structured current score, action split, projection, and summary', () => {
    const preview = buildPathToGoPreview(evaluation());
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.current, { score: 65, verdict: 'CAUTION' });
    assert.equal(preview.shipGuardCanDoNow.points, 10);
    assert.equal(preview.shipGuardCanDoNow.actions[0].ruleId, 'UNASSIGNED_ISSUE');
    assert.equal(preview.teamMustDo.points, 5);
    assert.equal(preview.teamMustDo.actions[0].ruleId, 'MISSING_AC');
    assert.deepEqual(preview.projected, { score: 75, verdict: 'CAUTION' });
    assert.equal(preview.summary, 'ShipGuard can add +10 now; your team can add +5 more to reach 80 (GO).');
  });

  it('returns an empty action plan cleanly for a release already at GO', () => {
    const preview = buildPathToGoPreview(evaluation({ score: 92, verdict: 'GO' }));
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.shipGuardCanDoNow.actions, []);
    assert.deepEqual(preview.teamMustDo.actions, []);
    assert.equal(preview.projected.verdict, 'GO');
  });

  it('returns a clear error when the project has no versions or the selected version is missing', () => {
    assert.match(buildPathToGoPreview(evaluation({ selectedVersion: null, scopeMode: 'no-versions' })).error, /no versions/i);
    assert.match(buildPathToGoPreview(evaluation({ selectedVersion: null, scopeMode: 'version-not-found' })).error, /not found/i);
  });

  it('marks unavailable Confluence as could not verify with zero penalty on Jira-only sites', () => {
    const preview = buildPathToGoPreview(evaluation({ confluence: { available: false, verified: false } }));
    assert.deepEqual(preview.confluence, { status: 'could not verify', penalty: 0 });
    assert.equal(preview.ok, true);
  });
});
