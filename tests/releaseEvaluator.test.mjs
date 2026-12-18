import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTextFromAdf,
  detectAcceptanceCriteria,
  analyzeSingleIssueRisk,
} from '../src/services/jiraService.mjs';
import { analyzeConfluencePage } from '../src/services/confluenceService.mjs';
import { buildDemoScenario, buildPathToGoActions, executeApprovedPathToGoActions } from '../src/services/releaseEvaluator.mjs';
import { calculateShipScore } from '../src/engine/scoreEngine.mjs';
import { SCORE_CONFIG } from '../src/engine/scoreConfig.mjs';

describe('Jira & Confluence Release Services', () => {
  it('proposes concrete Path to GO actions and marks only assignment as score-changing', () => {
    const evaluation = {
      selectedProject: { key: 'CLSD' }, selectedVersion: { name: 'ShipGuard Demo Release' },
      issues: [
        { key: 'CLSD-1', summary: 'Blocked payment retry', status: 'In Progress', priority: 'Blocker', assignee: 'Owner' },
        { key: 'CLSD-2', summary: 'Add session criteria', status: 'To Do', priority: 'Medium', assignee: null },
      ],
      confluence: { hasRollbackPlan: false, spaceId: '42' },
      report: { score: 39, verdict: 'NO-GO', deductions: [
        { ruleId: 'UNASSIGNED_ISSUE', pointsDeducted: 8, effort: 2 },
        { ruleId: 'STALE_IN_PROGRESS', evidence: [{ label: 'CLSD-1' }] },
        { ruleId: 'MISSING_AC', evidence: [{ label: 'CLSD-2' }] },
      ] },
    };
    const actions = buildPathToGoActions(evaluation);
    assert.deepEqual(actions.map((action) => action.type), ['assign', 'comment', 'subtask', 'comment', 'confluenceDraft']);
    assert.equal(actions[0].scoreChanging, true);
    assert.equal(actions[0].pointsRecovered, 8);
    assert.ok(actions.slice(1).every((action) => !action.scoreChanging));
  });

  it('executes only the actions supplied from the approved stored plan', async () => {
    const calls = [];
    const requestJira = async (path, options) => {
      calls.push({ path: String(path), options });
      return { ok: true, status: 204, json: async () => ({}) };
    };
    const summary = await executeApprovedPathToGoActions({
      requestJira, requestConfluence: async () => ({ ok: true, json: async () => ({}) }),
      route: (strings, ...values) => strings.reduce((out, part, index) => out + part + (values[index] || ''), ''),
      accountId: 'account-1', actions: [{ id: 'nudge-CLSD-1', type: 'comment', issueKey: 'CLSD-1', commentLines: ['Check in'] }],
    });
    assert.equal(summary.total, 1);
    assert.equal(summary.succeeded, 1);
    assert.equal(calls.length, 1);
    assert.match(calls[0].path, /CLSD-1\/comment/);
  });

  it('extracts nested ADF text and detects Acceptance Criteria accurately', () => {
    const adf = {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'heading',
          content: [{ type: 'text', text: 'Acceptance Criteria' }],
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Given a valid user, when they submit, then 200 OK.' }],
        },
      ],
    };

    const text = extractTextFromAdf(adf);
    assert.ok(text.includes('Acceptance Criteria'));
    assert.equal(detectAcceptanceCriteria({ description: adf }), true);
    assert.equal(detectAcceptanceCriteria({ description: null, labels: [] }), false);
  });

  it('identifies individual issue risks for the Jira Issue Panel', () => {
    const assessment = analyzeSingleIssueRisk(
      {
        key: 'SG-7',
        summary: 'Database pool exhaustion',
        status: 'In Progress',
        priority: 'Blocker',
        assignee: null,
        hasAcceptanceCriteria: false,
        updatedAt: '2026-12-10T00:00:00.000Z',
      },
      'https://<your-site>.atlassian.net',
      new Date('2026-12-16T00:00:00.000Z').getTime()
    );

    assert.equal(assessment.isReady, false);
    assert.equal(assessment.risks.length, 4);
    assert.ok(assessment.risks[0].message.includes(`-${SCORE_CONFIG.rules.BLOCKER_UNRESOLVED.first}`));
    assert.ok(assessment.risks[1].message.includes(`-${SCORE_CONFIG.rules.UNASSIGNED_ISSUE.perItem}`));
    assert.ok(assessment.risks[2].message.includes(`-${SCORE_CONFIG.rules.MISSING_AC.perItem}`));
    assert.ok(assessment.risks[3].message.includes(`>${SCORE_CONFIG.staleAfterHours}h`));
    assert.equal(assessment.url, 'https://<your-site>.atlassian.net/browse/SG-7');
  });

  it('parses Confluence HTML storage body for Release Notes, Rollback Plan, and QA Sign-off', () => {
    const parsed = analyzeConfluencePage(
      {
        title: 'Release v2.4.0 Readiness',
        _links: { webui: '/spaces/SG/pages/555' },
        body: {
          storage: {
            value:
              '<h2>Release Notes</h2><p>Includes webhook idempotency and rate limiting fixes across checkout.</p>' +
              '<h2>Rollback Plan</h2><p>Revert deployment tag v2.4.0 via ArgoCD if error rate exceeds 1%.</p>' +
              '<h2>QA Sign-off</h2><p>Approved by QA after full regression and smoke test passed.</p>',
          },
        },
      },
      'https://<your-site>.atlassian.net'
    );

    assert.equal(parsed.found, true);
    assert.equal(parsed.hasReleaseNotes, true);
    assert.equal(parsed.hasRollbackPlan, true);
    assert.equal(parsed.hasQaSignoff, true);
    assert.equal(
      parsed.pageUrl,
      'https://<your-site>.atlassian.net/wiki/spaces/SG/pages/555'
    );
  });

  it('builds consistent NO-GO, CAUTION, and GO demo scenarios', () => {
    const noGo = buildDemoScenario('no-go');
    const caution = buildDemoScenario('caution');
    const go = buildDemoScenario('go');
    const now = new Date();

    assert.equal(calculateShipScore(noGo, { now }).verdict, 'NO-GO');
    assert.equal(calculateShipScore(caution, { now }).verdict, 'CAUTION');
    assert.equal(calculateShipScore(go, { now }).verdict, 'GO');
    assert.equal(calculateShipScore(go, { now }).score, 100);
  });
});
