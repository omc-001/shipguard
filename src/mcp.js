import api, { route } from '@forge/api';
import { evaluateRelease } from './rovo-agent.js';
import { evaluateReleaseReadiness } from './services/releaseEvaluator.mjs';
import { SCORE_CONFIG } from './engine/scoreConfig.mjs';

const MAX_JQL_PAGES = 5;

/** Converts an evaluation into a compact, data-only Path to GO preview. */
export function buildPathToGoPreview(evaluation) {
  const report = evaluation?.report;
  const path = report?.pathToGo;
  if (!report || !path) return { ok: false, error: 'ShipGuard could not evaluate this release.' };
  if (!evaluation.selectedProject) return { ok: false, error: 'No Jira project is available to evaluate.' };
  if (!evaluation.selectedVersion) {
    return { ok: false, error: evaluation.scopeMode === 'no-versions'
      ? 'This Jira project has no versions to evaluate.'
      : 'The requested Jira release version was not found.' };
  }

  const projectedVerdict = path.projectedVerdict || report.verdict;
  const summary = path.teamReachable === false
    ? `ShipGuard can add +${path.shipGuardPoints} now; even with +${path.teamPoints} team points, GO is not reachable (best possible ${path.teamScore}/100).`
    : `ShipGuard can add +${path.shipGuardPoints} now; your team can add +${path.teamPoints} more to reach ${path.teamScore} (${path.teamScore >= SCORE_CONFIG.verdictThresholds.go ? 'GO' : projectedVerdict}).`;

  return {
    ok: true,
    projectKey: evaluation.selectedProject.key,
    versionName: evaluation.selectedVersion.name,
    versionId: evaluation.selectedVersion.id || null,
    current: { score: report.score, verdict: report.verdict },
    shipGuardCanDoNow: {
      points: path.shipGuardPoints,
      actions: (path.steps || []).map((step) => ({
        ruleId: step.ruleId,
        title: step.title,
        action: step.remediation,
        points: step.pointsRecovered,
      })),
    },
    teamMustDo: {
      points: path.teamPoints,
      actions: (path.teamSteps || []).map((step) => ({
        ruleId: step.ruleId,
        title: step.title,
        action: step.remediation,
        points: step.pointsRecovered,
      })),
    },
    projected: { score: path.projectedScore, verdict: projectedVerdict },
    teamBestPossible: { score: path.teamScore, canReachGo: path.teamReachable },
    summary,
    confluence: evaluation.confluence?.verified
      ? { status: 'verified' }
      : { status: 'could not verify', penalty: 0 },
    issuesHasMore: Boolean(evaluation.issuesHasMore),
  };
}

/** Read-only MCP preview; Jira and Confluence access always uses the invoking user's permissions. */
export async function pathToGoPreview(payload = {}) {
  const projectKey = String(payload.projectKey || '').trim();
  const versionName = String(payload.versionName || '').trim();
  const versionId = String(payload.versionId || '').trim();
  if (!projectKey) return { ok: false, error: 'Provide a Jira project key.' };
  if (!versionName && !versionId) return { ok: false, error: 'Provide a release version name or ID.' };

  try {
    const evaluation = await evaluateReleaseReadiness({
      requestJira: api.asUser().requestJira,
      requestConfluence: api.asUser().requestConfluence,
      route,
      projectKey,
      versionName,
      versionId,
    });
    return buildPathToGoPreview(evaluation);
  } catch {
    return { ok: false, error: 'ShipGuard could not read this release with your current permissions.' };
  }
}

function escapeJql(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export async function checkReleaseReadiness(payload, context) {
  const result = await evaluateRelease(payload || {}, context);

  return {
    tool: 'check_release_readiness',
    projectKey: payload?.projectKey || result?.projectKey || null,
    versionName: payload?.versionName || result?.versionName || null,
    evaluatedAt: new Date().toISOString(),
    report: result,
  };
}

export async function searchMyReleaseBlockers({ requestJira, routeFn, projectKey, versionName }) {
  if (!projectKey) return { error: 'Provide a Jira project key to search release blockers.' };

  const meRes = await requestJira(routeFn`/rest/api/3/myself`);
  if (!meRes.ok) return { error: `Failed to fetch current user (${meRes.status})` };
  const me = await meRes.json();

  let jql = `project = "${escapeJql(projectKey)}" AND statusCategory != Done`;
  if (versionName) jql += ` AND fixVersion = "${escapeJql(versionName)}"`;
  jql += ' ORDER BY priority DESC';

  const issues = [];
  let nextPageToken;
  let pagesFetched = 0;
  let hasMore = false;
  while (pagesFetched < MAX_JQL_PAGES) {
    const body = {
      jql,
      maxResults: 100,
      fields: ['summary', 'priority', 'status', 'assignee', 'description', 'fixVersions'],
    };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    const searchRes = await requestJira(routeFn`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!searchRes.ok) return { error: `Failed to search Jira issues (${searchRes.status})` };
    const page = await searchRes.json();
    issues.push(...(Array.isArray(page.issues) ? page.issues : []));
    pagesFetched += 1;
    nextPageToken = page.nextPageToken || null;
    if (!nextPageToken || page.isLast) break;
    if (pagesFetched >= MAX_JQL_PAGES) hasMore = true;
  }

  const personallyFixable = issues
    .filter((issue) => {
      const assigneeId = issue.fields?.assignee?.accountId;
      return !assigneeId || assigneeId === me.accountId;
    })
    .map((issue) => {
      const priority = issue.fields?.priority?.name || 'Medium';
      const hasDescription = Boolean(issue.fields?.description);
      const isAssignedToMe = issue.fields?.assignee?.accountId === me.accountId;
      const reasons = [];
      if (['Highest', 'Critical', 'High', 'Blocker'].includes(priority)) reasons.push(`Open ${priority}-priority blocker`);
      if (!hasDescription) reasons.push('Missing Acceptance Criteria / description');
      reasons.push(isAssignedToMe ? 'Assigned to you' : 'Unassigned — you can claim and fix it');
      return {
        key: issue.key,
        summary: issue.fields?.summary,
        priority,
        status: issue.fields?.status?.name,
        ownership: isAssignedToMe ? 'assigned_to_me' : 'unassigned',
        whyBlocking: reasons,
      };
    });

  return {
    tool: 'my_release_blockers',
    user: me.displayName,
    projectKey,
    versionName: versionName || 'All open issues',
    pagesFetched,
    hasMore,
    totalPersonallyFixable: personallyFixable.length,
    blockers: personallyFixable,
  };
}

export async function myReleaseBlockers(payload) {
  return searchMyReleaseBlockers({
    requestJira: api.asUser().requestJira,
    routeFn: route,
    projectKey: payload?.projectKey,
    versionName: payload?.versionName,
  });
}
