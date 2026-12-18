import { SCORE_CONFIG } from './scoreConfig.mjs';
import { calculatePathToGo } from './pathToGo.mjs';

const DONE_STATUSES = new Set(SCORE_CONFIG.doneStatuses);
const IN_PROGRESS_STATUSES = new Set(SCORE_CONFIG.inProgressStatuses);
const BLOCKER_PRIORITIES = new Set(SCORE_CONFIG.blockerPriorities);
const HIGH_PRIORITIES = new Set(SCORE_CONFIG.highPriorities);
const HOURS_48_MS = SCORE_CONFIG.staleAfterHours * 60 * 60 * 1000;

function normalize(value) {
  return String(value || '').trim().toLowerCase();
}

function buildIssueUrl(siteUrl, key) {
  const base = String(siteUrl || '').replace(/\/+$/, '');
  return base ? `${base}/browse/${key}` : `/browse/${key}`;
}

function makeIssueEvidence(issues, siteUrl, includeUpdatedAt = false) {
  return issues.map((issue) => ({
    label: issue.key,
    url: buildIssueUrl(siteUrl, issue.key),
    detail: includeUpdatedAt
      ? `${issue.summary} — last updated ${issue.updatedAt}`
      : `${issue.summary} (${issue.status || 'Open'})`,
  }));
}

function makeDeduction({ ruleId, category, severity, points, title, reason, evidence, remediation, effort, actionable = false, humanFixable = true }) {
  return {
    ruleId,
    category,
    severity,
    pointsDeducted: points,
    title,
    reason,
    evidence,
    remediation,
    fix: remediation,
    effort,
    actionable,
    humanFixable,
  };
}

export function getVerdict(score) {
  if (score >= SCORE_CONFIG.verdictThresholds.go) {
    return { verdict: 'GO', verdictLabel: 'GO — Ready to Ship' };
  }
  if (score >= SCORE_CONFIG.verdictThresholds.caution) {
    return { verdict: 'CAUTION', verdictLabel: 'CAUTION — Review Open Risks' };
  }
  return { verdict: 'NO-GO', verdictLabel: 'NO-GO — Release Blocked' };
}

/**
 * Pure scoring function: all time-dependent behavior comes from options.now.
 * When omitted, a stable epoch value keeps the result deterministic for callers and tests.
 */
export function calculateShipScore(input = {}, options = {}) {
  const issues = Array.isArray(input.issues) ? input.issues : [];
  const confluence = input.confluence || {};
  const siteUrl = options.siteUrl || input.siteUrl || '';
  const parsedNow = options.now === undefined ? 0 : new Date(options.now).getTime();
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : 0;
  const { maxScore, rules } = SCORE_CONFIG;

  const deductions = [];
  const passedChecks = [];
  const unverifiedChecks = [];
  const doneIssues = [];
  const openIssues = [];
  const unresolvedBlockers = [];
  const unresolvedHigh = [];
  const unresolvedStandard = [];
  const staleInProgress = [];
  const missingAcIssues = [];
  const unassignedIssues = [];

  for (const issue of issues) {
    const status = normalize(issue.status);
    const priority = normalize(issue.priority);
    const isDone = DONE_STATUSES.has(status);

    if (isDone) {
      doneIssues.push(issue);
    } else {
      openIssues.push(issue);
      if (BLOCKER_PRIORITIES.has(priority)) unresolvedBlockers.push(issue);
      else if (HIGH_PRIORITIES.has(priority)) unresolvedHigh.push(issue);
      else unresolvedStandard.push(issue);

      if (!issue.assignee) unassignedIssues.push(issue);
      if (IN_PROGRESS_STATUSES.has(status) && issue.updatedAt) {
        const updatedMs = new Date(issue.updatedAt).getTime();
        if (Number.isFinite(updatedMs) && nowMs - updatedMs > HOURS_48_MS) staleInProgress.push(issue);
      }
    }

    if (!issue.hasAcceptanceCriteria) missingAcIssues.push(issue);
  }

  if (unresolvedBlockers.length) {
    const rule = rules.BLOCKER_UNRESOLVED;
    const points = Math.min(rule.cap, rule.first + (unresolvedBlockers.length - 1) * rule.additional);
    deductions.push(makeDeduction({
      ruleId: 'BLOCKER_UNRESOLVED', category: 'jira', severity: 'critical', points,
      title: `${unresolvedBlockers.length} unresolved Blocker issue(s)`,
      reason: 'Releases cannot safely ship with unresolved Blocker/Highest priority tickets.',
      evidence: makeIssueEvidence(unresolvedBlockers, siteUrl),
      remediation: 'Resolve or defer all Blocker tickets from the release version.',
      effort: rule.effortPerItem * unresolvedBlockers.length,
    }));
  } else passedChecks.push({ ruleId: 'BLOCKER_UNRESOLVED', label: 'Zero unresolved Blocker issues' });

  if (unresolvedHigh.length) {
    const rule = rules.HIGH_UNRESOLVED;
    deductions.push(makeDeduction({
      ruleId: 'HIGH_UNRESOLVED', category: 'jira', severity: 'major',
      points: Math.min(rule.cap, unresolvedHigh.length * rule.perItem),
      title: `${unresolvedHigh.length} unresolved High-priority issue(s)`,
      reason: 'High-priority defects or tasks remain incomplete in release scope.',
      evidence: makeIssueEvidence(unresolvedHigh, siteUrl),
      remediation: 'Complete verification or move non-critical High issues to the next release.',
      effort: rule.effortPerItem * unresolvedHigh.length,
    }));
  } else passedChecks.push({ ruleId: 'HIGH_UNRESOLVED', label: 'Zero unresolved High-priority issues' });

  if (unresolvedStandard.length) {
    const rule = rules.OPEN_SCOPE_ISSUES;
    deductions.push(makeDeduction({
      ruleId: 'OPEN_SCOPE_ISSUES', category: 'jira', severity: 'minor',
      points: Math.min(rule.cap, unresolvedStandard.length * rule.perItem),
      title: `${unresolvedStandard.length} open standard scope issue(s)`,
      reason: 'Release scope still contains unfinished Medium/Low priority work items.',
      evidence: makeIssueEvidence(unresolvedStandard, siteUrl),
      remediation: 'Close completed tickets or descope unfinished tasks before release.',
      effort: rule.effortPerItem * unresolvedStandard.length,
    }));
  } else passedChecks.push({ ruleId: 'OPEN_SCOPE_ISSUES', label: 'All standard scope issues completed' });

  if (staleInProgress.length) {
    const rule = rules.STALE_IN_PROGRESS;
    deductions.push(makeDeduction({
      ruleId: 'STALE_IN_PROGRESS', category: 'jira', severity: 'major',
      points: Math.min(rule.cap, staleInProgress.length * rule.perItem),
      title: `${staleInProgress.length} stale In-Progress issue(s) (>${SCORE_CONFIG.staleAfterHours}h)`,
      reason: `Active work items have had no updates for over ${SCORE_CONFIG.staleAfterHours} hours, signaling hidden blockers.`,
      evidence: makeIssueEvidence(staleInProgress, siteUrl, true),
      remediation: 'Sync with assignees to unblock or update ticket status.',
      effort: rule.effortPerItem * staleInProgress.length,
    }));
  } else passedChecks.push({ ruleId: 'STALE_IN_PROGRESS', label: `No stale In-Progress tickets (>${SCORE_CONFIG.staleAfterHours}h)` });

  if (missingAcIssues.length) {
    const rule = rules.MISSING_AC;
    deductions.push(makeDeduction({
      ruleId: 'MISSING_AC', category: 'jira', severity: 'minor',
      points: Math.min(rule.cap, missingAcIssues.length * rule.perItem),
      title: `${missingAcIssues.length} issue(s) missing Acceptance Criteria`,
      reason: 'Tickets without clear acceptance criteria risk incomplete QA verification.',
      evidence: missingAcIssues.map((issue) => ({ label: issue.key, url: buildIssueUrl(siteUrl, issue.key), detail: issue.summary })),
      remediation: 'Document testable Acceptance Criteria on each release ticket.',
      effort: rule.effortPerItem * missingAcIssues.length,
    }));
  } else passedChecks.push({ ruleId: 'MISSING_AC', label: 'All issues have Acceptance Criteria' });

  if (unassignedIssues.length) {
    const rule = rules.UNASSIGNED_ISSUE;
    deductions.push(makeDeduction({
      ruleId: 'UNASSIGNED_ISSUE', category: 'jira', severity: 'minor', actionable: true,
      points: Math.min(rule.cap, unassignedIssues.length * rule.perItem),
      title: `${unassignedIssues.length} open unassigned issue(s)`,
      reason: 'Open release items lack a clear owner accountable for completion.',
      evidence: unassignedIssues.map((issue) => ({ label: issue.key, url: buildIssueUrl(siteUrl, issue.key), detail: issue.summary })),
      remediation: 'Assign an owner to every open release ticket.',
      effort: rule.effortPerItem * unassignedIssues.length,
    }));
  } else passedChecks.push({ ruleId: 'UNASSIGNED_ISSUE', label: 'All open issues have assigned owners' });

  const pageTitle = confluence.pageTitle || 'Release Readiness Page';
  const pageUrl = confluence.pageUrl || '';
  const documentationRules = [
    {
      ruleId: 'MISSING_RELEASE_NOTES', present: Boolean(confluence.hasReleaseNotes), category: 'confluence', severity: 'major',
      title: 'Missing Confluence Release Notes', reason: 'No linked Confluence release notes page was found for stakeholder visibility.',
      detail: 'Release notes page missing or empty', remediation: 'Create and publish a Confluence Release Notes page linked to this release.',
    },
    {
      ruleId: 'MISSING_ROLLBACK_PLAN', present: Boolean(confluence.hasRollbackPlan), category: 'confluence', severity: 'major',
      title: 'Missing Rollback & Mitigation Plan', reason: 'Release documentation does not include a verified rollback procedure.',
      detail: 'No Rollback / Mitigation section detected', remediation: 'Add step-by-step rollback triggers and recovery steps to the release doc.',
    },
    {
      ruleId: 'MISSING_QA_SIGNOFF', present: Boolean(confluence.hasQaSignoff), category: 'governance', severity: 'minor',
      title: 'Missing QA / Release Sign-off', reason: 'QA verification checklist has not been signed off for this release.',
      detail: 'QA sign-off pending', remediation: 'Complete smoke testing and record QA sign-off before deployment.',
    },
  ];

  const confluenceVerified = confluence.available === true && confluence.verified === true;
  for (const item of documentationRules) {
    if (!confluenceVerified) {
      unverifiedChecks.push({ ruleId: item.ruleId, label: `${item.title.replace(/^Missing /, '')} — could not verify` });
      continue;
    }
    if (item.present) {
      passedChecks.push({ ruleId: item.ruleId, label: item.title.replace(/^Missing /, '').replace(' linked', '') });
      continue;
    }
    const rule = rules[item.ruleId];
    deductions.push(makeDeduction({
      ...item,
      points: rule.points,
      effort: rule.effort,
      evidence: [{ label: pageTitle, url: pageUrl, detail: item.detail }],
      remediation: item.remediation,
    }));
  }

  deductions.sort((a, b) => b.pointsDeducted - a.pointsDeducted || a.ruleId.localeCompare(b.ruleId));
  const totalDeductions = deductions.reduce((sum, item) => sum + item.pointsDeducted, 0);
  const score = Math.max(0, Math.min(maxScore, maxScore - totalDeductions));
  const { verdict, verdictLabel } = getVerdict(score);
  const pathToGo = calculatePathToGo(deductions, totalDeductions);

  return {
    score,
    maxScore,
    verdict,
    verdictLabel,
    totalDeductions,
    deductions,
    passedChecks,
    unverifiedChecks,
    pathToGo,
    metrics: {
      totalIssues: issues.length,
      doneIssues: doneIssues.length,
      openIssues: openIssues.length,
      blockerCount: unresolvedBlockers.length,
      highCount: unresolvedHigh.length,
      staleCount: staleInProgress.length,
      unassignedCount: unassignedIssues.length,
      missingAcCount: missingAcIssues.length,
      hasReleaseNotes: Boolean(confluence.hasReleaseNotes),
      hasRollbackPlan: Boolean(confluence.hasRollbackPlan),
      hasQaSignoff: Boolean(confluence.hasQaSignoff),
      confluenceVerified,
    },
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}
