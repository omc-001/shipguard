import { calculateShipScore } from '../engine/scoreEngine.mjs';
import {
  fetchJiraReleaseData,
  normalizeJiraIssue,
  analyzeSingleIssueRisk,
} from './jiraService.mjs';
import { fetchConfluenceReleaseData } from './confluenceService.mjs';

const DONE_STATUSES = new Set(['done', 'closed', 'resolved', 'released']);

function isIssueKeyForProject(issueKey, projectKey) {
  const prefix = `${String(projectKey || '').toUpperCase()}-`;
  const key = String(issueKey || '').toUpperCase();
  return Boolean(projectKey) && key.startsWith(prefix) && /^\d+$/.test(key.slice(prefix.length));
}

export async function resolveSiteUrl(requestJira, route, fallbackUrl = '') {
  if (fallbackUrl) return String(fallbackUrl).replace(/\/+$/, '');
  try {
    const res = await requestJira(route`/rest/api/3/serverInfo`);
    if (res.ok) {
      const info = await res.json();
      if (info.baseUrl) return String(info.baseUrl).replace(/\/+$/, '');
    }
  } catch (_) {
    // Fallback to relative paths if serverInfo is unavailable
  }
  return '';
}

export function buildDemoScenario(scenario = 'caution', siteUrl = '') {
  const base = String(siteUrl || '').replace(/\/+$/, '');
  const now = new Date().toISOString();

  if (scenario === 'no-go') {
    return {
      mode: 'demo',
      scenario: 'no-go',
      project: { key: 'SG', name: 'ShipGuard Core' },
      version: { id: 'v2.4.0', name: 'v2.4.0', released: false },
      issues: [
        {
          key: 'SG-101',
          summary: 'Payment webhook drops idempotency key on retry',
          status: 'In Progress',
          priority: 'Blocker',
          assignee: 'Alex Rivera',
          hasAcceptanceCriteria: true,
          updatedAt: now,
        },
        {
          key: 'SG-102',
          summary: 'Session token expires early under concurrent requests',
          status: 'To Do',
          priority: 'High',
          assignee: null,
          hasAcceptanceCriteria: false,
          updatedAt: now,
        },
        {
          key: 'SG-103',
          summary: 'Audit log export CSV formatting',
          status: 'Done',
          priority: 'Medium',
          assignee: 'Alex Rivera',
          hasAcceptanceCriteria: true,
          updatedAt: now,
        },
      ],
      confluence: {
        available: true,
        verified: true,
        found: true,
        hasReleaseNotes: true,
        hasRollbackPlan: false,
        hasQaSignoff: false,
        pageTitle: 'Release v2.4.0 Readiness Plan',
        pageUrl: base ? `${base}/wiki` : '/wiki',
      },
    };
  }

  if (scenario === 'go') {
    return {
      mode: 'demo',
      scenario: 'go',
      project: { key: 'SG', name: 'ShipGuard Core' },
      version: { id: 'v2.4.0', name: 'v2.4.0', released: false },
      issues: [
        {
          key: 'SG-101',
          summary: 'Payment webhook idempotency guard',
          status: 'Done',
          priority: 'Blocker',
          assignee: 'Alex Rivera',
          hasAcceptanceCriteria: true,
          updatedAt: now,
        },
        {
          key: 'SG-102',
          summary: 'Session token refresh hardening',
          status: 'Done',
          priority: 'High',
          assignee: 'Alex Rivera',
          hasAcceptanceCriteria: true,
          updatedAt: now,
        },
        {
          key: 'SG-103',
          summary: 'Audit log export CSV formatting',
          status: 'Done',
          priority: 'Medium',
          assignee: 'Alex Rivera',
          hasAcceptanceCriteria: true,
          updatedAt: now,
        },
      ],
      confluence: {
        available: true,
        verified: true,
        found: true,
        hasReleaseNotes: true,
        hasRollbackPlan: true,
        hasQaSignoff: true,
        pageTitle: 'Release v2.4.0 Readiness Plan',
        pageUrl: base ? `${base}/wiki` : '/wiki',
      },
    };
  }

  return {
    mode: 'demo',
    scenario: 'caution',
    project: { key: 'SG', name: 'ShipGuard Core' },
    version: { id: 'v2.4.0', name: 'v2.4.0', released: false },
    issues: [
      {
        key: 'SG-101',
        summary: 'Payment webhook idempotency guard',
        status: 'Done',
        priority: 'Blocker',
        assignee: 'Alex Rivera',
        hasAcceptanceCriteria: true,
        updatedAt: now,
      },
      {
        key: 'SG-102',
        summary: 'Search index latency spike on large filters',
        status: 'In Progress',
        priority: 'High',
        assignee: 'Alex Rivera',
        hasAcceptanceCriteria: true,
        updatedAt: now,
      },
      {
        key: 'SG-103',
        summary: 'Audit log export CSV formatting',
        status: 'Done',
        priority: 'Medium',
        assignee: 'Alex Rivera',
        hasAcceptanceCriteria: true,
        updatedAt: now,
      },
    ],
    confluence: {
      available: true,
      verified: true,
      found: true,
      hasReleaseNotes: true,
      hasRollbackPlan: false,
      hasQaSignoff: true,
      pageTitle: 'Release v2.4.0 Readiness Plan',
      pageUrl: base ? `${base}/wiki` : '/wiki',
    },
  };
}

/** Creates a reviewable proposal. Only the assignment group can directly recover score. */
export function buildPathToGoActions(evaluation) {
  const issues = Array.isArray(evaluation?.issues) ? evaluation.issues : [];
  const deductions = evaluation?.report?.deductions || [];
  const projectKey = evaluation?.selectedProject?.key || '';
  const open = issues.filter((issue) => !DONE_STATUSES.has(String(issue.status || '').toLowerCase()));
  const actions = [];
  const unassigned = open.filter((issue) => !issue.assignee && isIssueKeyForProject(issue.key, projectKey));
  const assignmentPenalty = deductions.find((item) => item.ruleId === 'UNASSIGNED_ISSUE');
  const assignments = unassigned.map((issue) => suggestIssueAssignee(issue, evaluation.currentUser))
    .filter(Boolean);
  if (assignments.length && assignmentPenalty) actions.push({
    id: 'assign-unassigned', type: 'assign', assignments,
    label: `Assign ${assignments.length} unassigned issue(s) to suggested owners`,
    detail: 'Suggested owners are the issue reporter when available, otherwise the current Jira user.',
    scoreChanging: true, pointsRecovered: assignmentPenalty.pointsDeducted,
    effort: assignmentPenalty.effort,
  });

  const staleEvidence = deductions.find((item) => item.ruleId === 'STALE_IN_PROGRESS')?.evidence || [];
  const staleKeys = new Set(staleEvidence.map((item) => item.label));
  for (const issue of open.filter((item) => isIssueKeyForProject(item.key, projectKey) && staleKeys.has(item.key)).slice(0, 5)) {
    actions.push({
      id: `nudge-${issue.key}`, type: 'comment', issueKey: issue.key,
      label: `Post a check-in on stale issue ${issue.key}`,
      detail: 'Asks the owner for a current status and blockers; this comment alone does not recover score.',
      commentLines: ['ShipGuard release check-in', 'Please update the current status, next step, and any blocker for this stale release issue.'],
    });
  }

  const blockers = open.filter((issue) => isIssueKeyForProject(issue.key, projectKey) && ['blocker', 'highest'].includes(String(issue.priority || '').toLowerCase()));
  for (const blocker of blockers.slice(0, 5)) actions.push({
    id: `subtask-${blocker.key}`, type: 'subtask', issueKey: blocker.key, projectKey,
    summary: `[ShipGuard] Verify release blocker ${blocker.key}`,
    label: `Create a blocker follow-up subtask under ${blocker.key}`,
    detail: 'Tracks investigation and verification; the parent stays a blocker until someone resolves or descopes it.',
  });

  const missingAcEvidence = deductions.find((item) => item.ruleId === 'MISSING_AC')?.evidence || [];
  const missingAcKeys = new Set(missingAcEvidence.map((item) => item.label));
  for (const issue of open.filter((item) => isIssueKeyForProject(item.key, projectKey) && missingAcKeys.has(item.key)).slice(0, 5)) {
    actions.push({
      id: `request-ac-${issue.key}`, type: 'comment', issueKey: issue.key,
      label: `Request acceptance criteria on ${issue.key}`,
      detail: 'Requests testable criteria; the score changes after the issue is edited and re-evaluated.',
      commentLines: ['ShipGuard request: please add testable Acceptance Criteria (Given/When/Then or verification steps) to this issue.'],
    });
  }

  if (!evaluation.confluence?.hasRollbackPlan) {
    if (evaluation.confluence?.available !== false && evaluation.confluence?.spaceId) {
      actions.push({
        id: 'rollback-draft', type: 'confluenceDraft', spaceId: evaluation.confluence.spaceId,
        title: 'ShipGuard Rollback Plan Draft',
        label: 'Create a rollback plan draft in Confluence',
        detail: 'Creates an editable draft. It does not count as a verified rollback plan or recover score.',
      });
    } else {
      actions.push({
        id: 'rollback-draft-unavailable', type: 'unavailable', disabled: true,
        label: 'Create a rollback plan draft in Confluence',
        detail: evaluation.confluence?.available === false
          ? 'Confluence is unavailable for this site or your account; no draft can be created.'
          : 'No Confluence space is available for this release; link a release page in a space to enable draft creation.',
      });
    }
  }
  return actions;
}

/** Prefers the issue reporter; uses the current Jira user when no reporter account is present. */
export function suggestIssueAssignee(issue = {}, currentUser = null) {
  const reporter = issue.reporter?.accountId ? issue.reporter : null;
  const fallback = currentUser?.accountId ? currentUser : null;
  const assignee = reporter || fallback;
  return assignee ? {
      issueKey: issue.key,
      accountId: assignee.accountId,
      displayName: assignee.displayName || 'Suggested Jira user',
      reason: reporter ? 'Suggested because they reported this issue.' : 'Suggested as the current Jira user because no reporter account is available.',
    } : null;
}

/** Executes only the selected actions that were loaded from the server-side proposal. */
export async function executeApprovedPathToGoActions({ requestJira, requestConfluence, route, accountId, actions = [] }) {
  const results = [];
  let subtaskTypeId;
  for (const action of actions) {
    try {
      if (action.type === 'assign') {
        const assignments = action.assignments?.length
          ? action.assignments
          : (action.issueKeys || []).map((issueKey) => ({ issueKey, accountId, displayName: 'current Jira user' }));
        for (const assignment of assignments) {
          const { issueKey } = assignment;
          const targetAccountId = assignment.accountId || accountId;
          if (!targetAccountId) {
            results.push({ id: `${action.id}-${issueKey}`, ok: false, message: `Failed: No suggested Jira owner is available for ${issueKey}.` });
            continue;
          }
          try {
            const response = await requestJira(route`/rest/api/3/issue/${issueKey}/assignee`, {
              method: 'PUT', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
              body: JSON.stringify({ accountId: targetAccountId }),
            });
            results.push({ id: `${action.id}-${issueKey}`, ok: response.ok,
              message: response.ok ? `Assigned ${issueKey} to ${assignment.displayName || 'the suggested owner'} (${assignment.reason || 'current Jira user fallback'}).` : `Failed: Jira rejected assignment for ${issueKey} (HTTP ${response.status}).` });
          } catch {
            results.push({ id: `${action.id}-${issueKey}`, ok: false,
              message: `Failed: Could not assign ${issueKey}.` });
          }
        }
      } else if (action.type === 'comment') {
        const response = await requestJira(route`/rest/api/3/issue/${action.issueKey}/comment`, {
          method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ body: { type: 'doc', version: 1, content: (action.commentLines || []).map((line) => ({
            type: 'paragraph', content: [{ type: 'text', text: line }],
          })) } }),
        });
        if (!response.ok) throw new Error(`Jira rejected the comment (HTTP ${response.status}).`);
        results.push({ id: action.id, type: action.type, ok: true, message: `Posted the requested comment on ${action.issueKey}.` });
      } else if (action.type === 'subtask') {
        if (!subtaskTypeId) {
          const project = await requestJira(route`/rest/api/3/project/${action.projectKey}`);
          if (!project.ok) throw new Error(`Could not read project issue types (HTTP ${project.status}).`);
          subtaskTypeId = (await project.json()).issueTypes?.find((item) => item.subtask)?.id || null;
        }
        if (!subtaskTypeId) throw new Error('This project does not expose a subtask issue type.');
        const response = await requestJira(route`/rest/api/3/issue`, {
          method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: { project: { key: action.projectKey }, parent: { key: action.issueKey },
            summary: action.summary, issuetype: { id: subtaskTypeId },
            ...(accountId ? { assignee: { accountId } } : {}),
            description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Track investigation, verification, and resolution of this release blocker.' }] }] },
          } }),
        });
        if (!response.ok) throw new Error(`Jira rejected the subtask (HTTP ${response.status}).`);
        const created = await response.json();
        results.push({ id: action.id, ok: true, message: `Created subtask ${created.key} under ${action.issueKey}.` });
      } else if (action.type === 'confluenceDraft') {
        const response = await requestConfluence(route`/wiki/api/v2/pages`, {
          method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ spaceId: action.spaceId, status: 'draft', title: action.title,
            body: { representation: 'storage', value: '<h1>Rollback and mitigation</h1><p>Owner: complete and verify this draft before release.</p><h2>Rollback trigger</h2><p>[Define a measurable trigger]</p><h2>Recovery steps</h2><ol><li>[Add a validated recovery step]</li></ol><h2>Validation</h2><p>[Add post-rollback checks]</p>' } }),
        });
        if (!response.ok) throw new Error(`Confluence rejected the draft (HTTP ${response.status}).`);
        const created = await response.json();
        results.push({ id: action.id, ok: true, message: `Created rollback draft “${created.title || action.title}”.` });
      } else throw new Error('Unknown remediation action.');
    } catch {
      results.push({ id: action.id, ok: false, message: `Failed: Could not complete ${action.label || 'the approved action'}.` });
    }
  }
  return { total: results.length, succeeded: results.filter((item) => item.ok).length,
    failed: results.filter((item) => !item.ok).length, results };
}

export async function evaluateReleaseReadiness({
  requestJira,
  requestConfluence,
  route,
  siteUrl = '',
  projectKey = '',
  versionName = '',
  versionId = '',
  demoScenario = '',
}) {
  const resolvedSiteUrl = await resolveSiteUrl(requestJira, route, siteUrl);

  if (demoScenario) {
    const demo = buildDemoScenario(demoScenario, resolvedSiteUrl);
    const report = calculateShipScore(
      { issues: demo.issues, confluence: demo.confluence, siteUrl: resolvedSiteUrl },
      { siteUrl: resolvedSiteUrl, now: new Date() }
    );
    const evaluation = {
      mode: 'demo',
      scenario: demo.scenario,
      siteUrl: resolvedSiteUrl,
      projects: [demo.project],
      selectedProject: demo.project,
      versions: [demo.version],
      selectedVersion: demo.version,
      confluence: demo.confluence,
      issues: demo.issues,
      report,
    };
    return {
      ...evaluation,
      remediationPlan: [],
    };
  }

  const jiraData = await fetchJiraReleaseData(requestJira, route, {
    projectKey,
    versionName,
    versionId,
  });

  const confluenceData = await fetchConfluenceReleaseData(requestConfluence, route, {
    siteUrl: resolvedSiteUrl,
    projectKey: jiraData.selectedProject?.key,
    projectName: jiraData.selectedProject?.name,
    versionName: jiraData.selectedVersion?.name,
  });

  const report = calculateShipScore(
    {
      issues: jiraData.issues,
      confluence: confluenceData,
      siteUrl: resolvedSiteUrl,
    },
    { siteUrl: resolvedSiteUrl, now: new Date() }
  );
  const hasUnassigned = jiraData.issues.some((issue) => !issue.assignee);
  let currentUser = null;
  if (hasUnassigned) {
    try {
      const me = await requestJira(route`/rest/api/3/myself`);
      if (me.ok) {
        const user = await me.json();
        if (user?.accountId) currentUser = { accountId: user.accountId, displayName: user.displayName || 'Current Jira user' };
      }
    } catch (_) {
      // Reporter suggestions remain available when the current-user lookup is unavailable.
    }
  }

  const evaluation = {
    mode: jiraData.issues.length > 0 ? 'live' : 'live-empty',
    siteUrl: resolvedSiteUrl,
    projects: jiraData.projects,
    selectedProject: jiraData.selectedProject,
    versions: jiraData.versions,
    selectedVersion: jiraData.selectedVersion,
    scopeMode: jiraData.scopeMode,
    issuesHasMore: jiraData.issuesHasMore,
    confluence: confluenceData,
    issues: jiraData.issues,
    currentUser,
    report,
  };

  return {
    ...evaluation,
    remediationPlan: [],
  };
}

export async function evaluateIssuePanelContext({
  requestJira,
  requestConfluence,
  route,
  issueKey,
  siteUrl = '',
}) {
  const resolvedSiteUrl = await resolveSiteUrl(requestJira, route, siteUrl);
  const issueRes = await requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=summary,status,priority,assignee,reporter,updated,description,labels,fixVersions,project`
  );

  if (!issueRes.ok) {
    throw new Error(`Unable to fetch Jira issue ${issueKey} (status ${issueRes.status})`);
  }

  const rawIssue = await issueRes.json();
  const normalized = normalizeJiraIssue(rawIssue);
  const issueAssessment = analyzeSingleIssueRisk(normalized, resolvedSiteUrl);
  const projectKey = rawIssue.fields?.project?.key || '';
  const issueVersion = normalized.fixVersions[0] || null;

  const releaseEvaluation = await evaluateReleaseReadiness({
    requestJira,
    requestConfluence,
    route,
    siteUrl: resolvedSiteUrl,
    projectKey,
    versionName: issueVersion?.name || '',
    versionId: issueVersion?.id || '',
  });

  const withoutIssue = calculateShipScore({
    issues: releaseEvaluation.issues.filter((item) => item.key !== issueKey),
    confluence: releaseEvaluation.confluence,
    siteUrl: resolvedSiteUrl,
  }, { siteUrl: resolvedSiteUrl, now: new Date(releaseEvaluation.report.evaluatedAt) });
  const issueContribution = {
    issueKey,
    versionName: releaseEvaluation.selectedVersion?.name || issueVersion?.name || '',
    releaseScore: releaseEvaluation.report.score,
    releaseVerdict: releaseEvaluation.report.verdict,
    scoreWithoutIssue: withoutIssue.score,
    scoreImpact: releaseEvaluation.report.score - withoutIssue.score,
    verdictWithoutIssue: withoutIssue.verdict,
  };

  return {
    issue: issueAssessment,
    issueContribution,
    release: releaseEvaluation,
  };
}

export async function postGateReportComment({
  requestJira,
  route,
  issueKey,
  evaluation,
}) {
  const { report, selectedProject, selectedVersion } = evaluation;
  const scopeLabel = [selectedProject?.key, selectedVersion?.name].filter(Boolean).join(' / ') || 'Active Release';

  const lines = [
    `ShipGuard Release Gate Report (${scopeLabel})`,
    `Verdict: ${report.verdictLabel} | Ship Confidence Score: ${report.score}/100`,
    `Scope Progress: ${report.metrics.doneIssues}/${report.metrics.totalIssues} Done | Blockers: ${report.metrics.blockerCount} | High: ${report.metrics.highCount}`,
  ];

  if (report.deductions.length === 0) {
    lines.push('All 9 Jira & Confluence release readiness checks passed.');
  } else {
    lines.push('Top Score Deductions:');
    for (const d of report.deductions.slice(0, 5)) {
      const refs = d.evidence.map((e) => e.label).join(', ');
      lines.push(`• -${d.pointsDeducted} pts — ${d.title} [${refs}] → ${d.remediation}`);
    }
  }

  const res = await requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      body: {
        type: 'doc',
        version: 1,
        content: lines.map((text) => ({
          type: 'paragraph',
          content: [{ type: 'text', text }],
        })),
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Failed to post the ShipGuard report comment (HTTP ${res.status}).`);
  }

  return {
    ok: true,
    issueKey,
    score: report.score,
    verdict: report.verdict,
  };
}
