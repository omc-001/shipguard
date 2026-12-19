import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPathToGoPreview, formatReadinessResponse, searchMyReleaseBlockers } from '../src/mcp.js';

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
    assert.equal(result.user, undefined);
    assert.match(result.untrustedContentNotice, /untrusted evidence/i);
  });

  it('returns a safe permission error without leaking Jira response details', async () => {
    const result = await searchMyReleaseBlockers({
      requestJira: async () => ({ ok: false, status: 403, text: async () => 'private server diagnostics' }),
      routeFn: route,
      projectKey: 'PRJ',
    });
    assert.equal(result.error, 'ShipGuard could not identify the current Jira user.');
    assert.equal(JSON.stringify(result).includes('private server diagnostics'), false);
  });

  it('returns only personally fixable open issues with specified risk signals', async () => {
    const records = [
      ['PRJ-1', 'High', 'Mine', 'Acceptance Criteria: verified', 'me'],
      ['PRJ-2', 'Highest', 'Unassigned', 'Acceptance Criteria: verified', null],
      ['PRJ-3', 'Blocker', 'Other owner', 'Acceptance Criteria: verified', 'other'],
      ['PRJ-4', 'Medium', 'No description', '', null],
      ['PRJ-5', 'Medium', 'No criteria', 'Plain details only', 'me'],
      ['PRJ-6', 'Medium', 'Routine complete description', 'Acceptance Criteria: verified', null],
      ['PRJ-7', 'High', 'Done high risk', 'Acceptance Criteria: verified', null],
    ];
    const requestJira = async (path, options = {}) => {
      if (String(path).endsWith('/myself')) return { ok: true, json: async () => ({ accountId: 'me' }) };
      const body = JSON.parse(options.body);
      assert.match(body.jql, /statusCategory != Done/);
      return { ok: true, json: async () => ({ issues: records.map(([key, priority, summary, description, accountId]) => ({
        key,
        fields: {
          priority: { name: priority }, summary,
          description: description ? { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: description }] }] } : null,
          status: { name: key === 'PRJ-7' ? 'Done' : 'Open', statusCategory: { key: key === 'PRJ-7' ? 'done' : 'new' } },
          assignee: accountId ? { accountId } : null,
        },
      })), isLast: true }) };
    };
    const result = await searchMyReleaseBlockers({ requestJira, routeFn: route, projectKey: 'PRJ' });
    assert.deepEqual(result.blockers.map((issue) => issue.key), ['PRJ-1', 'PRJ-2', 'PRJ-4', 'PRJ-5']);
    assert.match(result.blockers.find((issue) => issue.key === 'PRJ-4').whyBlocking.join(' '), /Missing description/);
    assert.match(result.blockers.find((issue) => issue.key === 'PRJ-5').whyBlocking.join(' '), /Missing Acceptance Criteria/);
    assert.match(result.untrustedContentNotice, /untrusted evidence/i);
  });

  it('requires project keys on both project-scoped MCP tools and removes project-key examples from manifest descriptions', () => {
    const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
    assert.match(manifest, /key: check-release-readiness[\s\S]*?projectKey:[\s\S]*?required: true/);
    assert.match(manifest, /key: my-release-blockers[\s\S]*?projectKey:[\s\S]*?required: true/);
    assert.doesNotMatch(manifest, /description:[^\n]*(?:\bSG\b|\bCLSD\b)/);
  });
});

describe('MCP release-readiness response metadata', () => {
  it('uses the evaluated project and release values, not request inputs', () => {
    const result = formatReadinessResponse({ project: { key: 'EVAL' }, version: { name: 'Evaluated release' }, score: 90 });
    assert.equal(result.projectKey, 'EVAL');
    assert.equal(result.versionName, 'Evaluated release');
    assert.equal(result.report.score, 90);
  });

  it('surfaces evaluation errors as ok false', () => {
    const result = formatReadinessResponse({ ok: false, error: 'No project is available.' });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'No project is available.');
    assert.equal(result.report, undefined);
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
