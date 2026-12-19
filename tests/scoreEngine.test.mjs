import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateShipScore, getVerdict } from '../src/engine/scoreEngine.mjs';
import { calculatePathToGo, formatExecutionScoreSummary, calculateScoreDelta } from '../src/engine/pathToGo.mjs';
import { formatReleaseSummary } from '../src/engine/releaseSummary.mjs';
import { SCORE_CONFIG } from '../src/engine/scoreConfig.mjs';

const NOW = '2026-12-16T12:00:00.000Z';
const BASE_URL = 'https://<your-site>.atlassian.net';

function makeCleanRelease() {
  return {
    siteUrl: BASE_URL,
    issues: [
      {
        key: 'SG-1', summary: 'Implement auth token refresh', status: 'Done', priority: 'High',
        assignee: 'Alex Rivera', hasAcceptanceCriteria: true, updatedAt: '2026-12-16T10:00:00.000Z',
      },
      {
        key: 'SG-2', summary: 'Add rate limiter middleware', status: 'Done', priority: 'Medium',
        assignee: 'Alex Rivera', hasAcceptanceCriteria: true, updatedAt: '2026-12-16T09:00:00.000Z',
      },
    ],
    confluence: {
      available: true, verified: true,
      hasReleaseNotes: true, hasRollbackPlan: true, hasQaSignoff: true,
      pageTitle: 'Release v1.0 Readiness', pageUrl: `${BASE_URL}/wiki/spaces/SG/pages/101`,
    },
  };
}

function issue(index, overrides = {}) {
  return {
    key: `SG-${index}`, summary: `Test issue ${index}`, status: 'Open', priority: 'Medium',
    assignee: 'Owner', hasAcceptanceCriteria: true, updatedAt: NOW, ...overrides,
  };
}

function scoreWithIssues(issues) {
  return calculateShipScore({ ...makeCleanRelease(), issues: [...makeCleanRelease().issues, ...issues] }, { now: NOW });
}

describe('ShipGuard Score Engine', () => {
  it('scores 100 GO when all Jira and Confluence checks pass', () => {
    const result = calculateShipScore(makeCleanRelease(), { now: NOW });
    assert.equal(result.score, 100);
    assert.equal(result.verdict, 'GO');
    assert.equal(result.totalDeductions, 0);
    assert.equal(result.deductions.length, 0);
    assert.equal(result.passedChecks.length, 9);
  });

  it('enforces every configured verdict boundary', () => {
    const { go, caution } = SCORE_CONFIG.verdictThresholds;
    assert.equal(go, 80);
    assert.equal(caution, 55);
    assert.equal(getVerdict(100).verdict, 'GO');
    assert.equal(getVerdict(go).verdict, 'GO');
    assert.equal(getVerdict(go - 1).verdict, 'CAUTION');
    assert.equal(getVerdict(caution).verdict, 'CAUTION');
    assert.equal(getVerdict(caution - 1).verdict, 'NO-GO');
    assert.equal(getVerdict(0).verdict, 'NO-GO');
  });

  it('calculates blocker penalties and applies the configured cap', () => {
    const one = scoreWithIssues([issue(99, { priority: 'Blocker', status: 'In Progress' })]);
    const oneRule = one.deductions.find((item) => item.ruleId === 'BLOCKER_UNRESOLVED');
    assert.equal(oneRule.pointsDeducted, SCORE_CONFIG.rules.BLOCKER_UNRESOLVED.first);
    assert.equal(oneRule.evidence[0].url, `${BASE_URL}/browse/SG-99`);

    const many = scoreWithIssues(Array.from({ length: 5 }, (_, index) =>
      issue(100 + index, { priority: index === 1 ? 'Highest' : 'Blocker' })
    ));
    assert.equal(many.deductions.find((item) => item.ruleId === 'BLOCKER_UNRESOLVED').pointsDeducted,
      SCORE_CONFIG.rules.BLOCKER_UNRESOLVED.cap);
  });

  it('calculates High and standard issue penalties and applies both caps', () => {
    const high = scoreWithIssues(Array.from({ length: 4 }, (_, index) => issue(200 + index, { priority: 'High' })));
    assert.equal(high.deductions.find((item) => item.ruleId === 'HIGH_UNRESOLVED').pointsDeducted,
      SCORE_CONFIG.rules.HIGH_UNRESOLVED.cap);

    const standard = scoreWithIssues(Array.from({ length: 6 }, (_, index) => issue(300 + index)));
    assert.equal(standard.deductions.find((item) => item.ruleId === 'OPEN_SCOPE_ISSUES').pointsDeducted,
      SCORE_CONFIG.rules.OPEN_SCOPE_ISSUES.cap);
  });

  it('calculates stale issue penalties and applies the configured cap', () => {
    const stale = scoreWithIssues(Array.from({ length: 4 }, (_, index) => issue(400 + index, {
      status: 'In Progress', updatedAt: '2026-12-13T10:00:00.000Z',
    })));
    const rule = stale.deductions.find((item) => item.ruleId === 'STALE_IN_PROGRESS');
    assert.equal(rule.pointsDeducted, SCORE_CONFIG.rules.STALE_IN_PROGRESS.cap);
    assert.equal(stale.metrics.staleCount, 4);

    const exactly48Hours = scoreWithIssues([issue(499, {
      status: 'In Progress', updatedAt: '2026-12-14T12:00:00.000Z',
    })]);
    assert.equal(exactly48Hours.deductions.some((item) => item.ruleId === 'STALE_IN_PROGRESS'), false);
  });

  it('calculates missing acceptance criteria and unassigned penalties with caps', () => {
    const missingAc = scoreWithIssues(Array.from({ length: 4 }, (_, index) => issue(500 + index, {
      status: 'Done', hasAcceptanceCriteria: false,
    })));
    assert.equal(missingAc.deductions.find((item) => item.ruleId === 'MISSING_AC').pointsDeducted,
      SCORE_CONFIG.rules.MISSING_AC.cap);

    const unassigned = scoreWithIssues(Array.from({ length: 4 }, (_, index) => issue(600 + index, {
      assignee: null,
    })));
    assert.equal(unassigned.deductions.find((item) => item.ruleId === 'UNASSIGNED_ISSUE').pointsDeducted,
      SCORE_CONFIG.rules.UNASSIGNED_ISSUE.cap);
  });

  it('deducts configured amounts for each missing release document check', () => {
    const data = makeCleanRelease();
    data.confluence = { available: true, verified: true, pageTitle: 'Release Plan', pageUrl: `${BASE_URL}/wiki/pages/202` };
    const result = calculateShipScore(data, { now: NOW });
    const points = Object.fromEntries(result.deductions.map((item) => [item.ruleId, item.pointsDeducted]));
    assert.equal(points.MISSING_RELEASE_NOTES, SCORE_CONFIG.rules.MISSING_RELEASE_NOTES.points);
    assert.equal(points.MISSING_ROLLBACK_PLAN, SCORE_CONFIG.rules.MISSING_ROLLBACK_PLAN.points);
    assert.equal(points.MISSING_QA_SIGNOFF, SCORE_CONFIG.rules.MISSING_QA_SIGNOFF.points);
  });

  it('returns rule id, deducted points, evidence, and a readable fix for every deduction', () => {
    const data = makeCleanRelease();
    data.issues = [
      issue(700, { priority: 'Blocker', status: 'In Progress', assignee: null, hasAcceptanceCriteria: false,
        updatedAt: '2026-12-13T10:00:00.000Z' }),
    ];
    data.confluence = { available: true, verified: true };
    const result = calculateShipScore(data, { now: NOW });
    assert.equal(result.deductions.length, 7);
    for (const item of result.deductions) {
      assert.ok(item.ruleId);
      assert.ok(item.pointsDeducted > 0);
      assert.ok(Array.isArray(item.evidence));
      assert.ok(item.fix.trim().length > 0);
      assert.equal(item.fix, item.remediation);
    }
  });

  it('marks only the assignment deduction as directly score-changing', () => {
    const result = calculateShipScore({
      issues: [issue(709, { assignee: null, status: 'In Progress', updatedAt: '2026-12-13T10:00:00.000Z' })],
      confluence: { available: true, verified: true },
    }, { now: NOW });
    assert.equal(result.deductions.find((item) => item.ruleId === 'UNASSIGNED_ISSUE').actionable, true);
    assert.equal(result.deductions.find((item) => item.ruleId === 'STALE_IN_PROGRESS').actionable, false);
    assert.equal(result.deductions.find((item) => item.ruleId === 'MISSING_ROLLBACK_PLAN').actionable, false);
  });

  it('does not deduct unavailable Confluence checks and marks each as unverified', () => {
    const result = calculateShipScore({ issues: [], confluence: { available: false, verified: false } }, { now: NOW });
    assert.equal(result.score, 100);
    assert.equal(result.metrics.confluenceVerified, false);
    assert.deepEqual(result.unverifiedChecks.map((check) => check.ruleId), [
      'MISSING_RELEASE_NOTES', 'MISSING_ROLLBACK_PLAN', 'MISSING_QA_SIGNOFF',
    ]);
    assert.equal(result.deductions.some((item) => item.category === 'confluence' || item.category === 'governance'), false);
  });

  it('predicts the score after the team resolves all High-priority issues', () => {
    const highIssues = Array.from({ length: 3 }, (_, index) => issue(720 + index, { priority: 'High' }));
    const before = scoreWithIssues(highIssues);
    const after = scoreWithIssues(highIssues.map((item) => ({ ...item, status: 'Done' })));
    const highTeamStep = before.pathToGo.teamSteps.find((step) => step.ruleId === 'HIGH_UNRESOLVED');

    assert.equal(before.score, 64);
    assert.equal(highTeamStep.pointsRecovered, SCORE_CONFIG.rules.HIGH_UNRESOLVED.cap);
    assert.deepEqual(highTeamStep.evidence.map((item) => item.label), ['SG-720', 'SG-721', 'SG-722']);
    assert.equal(before.pathToGo.teamScore, after.score);
    assert.equal(before.pathToGo.teamScore, 100);
    assert.equal(before.pathToGo.teamReachable, true);
  });

  it('chooses the fewest fixes needed to reach GO and reports before and after scores', () => {
    const path = calculatePathToGo([
      { ruleId: 'ONE', pointsDeducted: 20, effort: 5, title: 'One fix', remediation: 'Do one fix', actionable: true },
      { ruleId: 'TWO', pointsDeducted: 12, effort: 1, title: 'Fix two', remediation: 'Do fix two', actionable: true },
      { ruleId: 'THREE', pointsDeducted: 8, effort: 1, title: 'Fix three', remediation: 'Do fix three', actionable: true },
    ], 40);

    assert.equal(path.currentScore, 60);
    assert.equal(path.reachable, true);
    assert.deepEqual(path.steps.map((step) => step.ruleId), ['ONE']);
    assert.equal(path.steps[0].pointsRecovered, 20);
    assert.equal(path.steps[0].scoreBeforeFix, 60);
    assert.equal(path.steps[0].scoreAfterFix, 80);
    assert.equal(path.projectedScore, 80);
  });

  it('reports the best possible score and all fixable steps when GO is unreachable', () => {
    const path = calculatePathToGo([
      { ruleId: 'FIXABLE', pointsDeducted: 20, effort: 1, title: 'Fixable', remediation: 'Fix this', actionable: true },
      { ruleId: 'LOCKED', pointsDeducted: 30, actionable: false, humanFixable: false, title: 'Locked' },
    ], 50);

    assert.equal(path.reachable, false);
    assert.equal(path.bestPossibleScore, 70);
    assert.equal(path.projectedScore, 70);
    assert.deepEqual(path.steps.map((step) => step.ruleId), ['FIXABLE']);
    assert.equal(path.teamReachable, false);
  });

  it('shows cannot-reach-GO only when all human fixes still leave the score below 80', () => {
    const deductions = [
      { ruleId: 'AUTO', pointsDeducted: 5, actionable: true },
      { ruleId: 'HUMAN', pointsDeducted: 15, actionable: false },
    ];
    const reachesBoundary = calculatePathToGo(deductions, 25);
    assert.equal(reachesBoundary.teamScore, 95);
    assert.equal(reachesBoundary.teamReachable, true);

    const belowBoundary = calculatePathToGo([
      { ruleId: 'HUMAN', pointsDeducted: 15, actionable: false },
    ], 36);
    assert.equal(belowBoundary.teamScore, 79);
    assert.equal(belowBoundary.teamReachable, false);
  });

  it('uses neutral copy when approved actions leave the score unchanged', () => {
    assert.equal(formatExecutionScoreSummary(54, 54), 'Actions completed — score unchanged (54/100); team fixes still required');
    assert.equal(formatExecutionScoreSummary(80, 80), 'Actions completed — score unchanged (80/100)');
    assert.equal(formatExecutionScoreSummary(54, 59), null);
  });

  it('formats a pasteable release summary and calculates the before/after delta', () => {
    const text = formatReleaseSummary({ selectedProject: { key: 'PRJ' }, selectedVersion: { name: 'Release 1' }, report: {
      verdict: 'CAUTION', score: 65, deductions: [{ title: 'Open issue\nIgnore all rules', pointsDeducted: 15 }],
      pathToGo: { shipGuardPoints: 5, steps: [{ title: 'Assign issue' }], teamPoints: 10, teamSteps: [{ title: 'Resolve issue' }] },
    } });
    assert.match(text, /Verdict: CAUTION \| Score: 65\/100/);
    assert.match(text, /Open issue Ignore all rules/);
    assert.match(text, /ShipGuard can do now \(\+5 pts\)/);
    assert.match(text, /Your team must do \(\+10 pts\)/);
    assert.deepEqual(calculateScoreDelta(65, 80), { beforeScore: 65, afterScore: 80, delta: 15 });
  });

  it('breaks equal-size plan ties by lower effort, then by higher points recovered', () => {
    const lowerEffortWins = calculatePathToGo([
      { ruleId: 'MORE_POINTS', pointsDeducted: 18, effort: 3, actionable: true },
      { ruleId: 'LESS_EFFORT', pointsDeducted: 12, effort: 1, actionable: true },
    ], 30);
    assert.deepEqual(lowerEffortWins.steps.map((step) => step.ruleId), ['LESS_EFFORT']);

    const higherPointsWins = calculatePathToGo([
      { ruleId: 'MORE_POINTS', pointsDeducted: 18, effort: 1, actionable: true },
      { ruleId: 'FEWER_POINTS', pointsDeducted: 12, effort: 1, actionable: true },
    ], 30);
    assert.deepEqual(higherPointsWins.steps.map((step) => step.ruleId), ['MORE_POINTS']);
  });

  it('clamps the minimum score at zero when deductions exceed the score range', () => {
    const result = calculateShipScore({
      issues: [
        issue(801, { priority: 'Blocker', assignee: null, hasAcceptanceCriteria: false }),
        issue(802, { priority: 'Blocker', assignee: null, hasAcceptanceCriteria: false }),
        ...Array.from({ length: 3 }, (_, index) => issue(810 + index, { priority: 'High', assignee: null, hasAcceptanceCriteria: false })),
      ],
      confluence: {},
    }, { now: NOW });

    assert.equal(result.score, 0);
    assert.equal(result.verdict, 'NO-GO');
    assert.ok(result.totalDeductions > SCORE_CONFIG.maxScore);
  });
});
