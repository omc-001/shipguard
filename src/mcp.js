import api, { route } from '@forge/api';
import { evaluateRelease } from './rovo-agent';

export async function checkReleaseReadiness(payload, context) {
  const result = await evaluateRelease(payload || {}, context);

  return {
    tool: 'check_release_readiness',
    projectKey: payload?.projectKey || result?.projectKey || 'SG',
    versionName: payload?.versionName || result?.versionName || null,
    evaluatedAt: new Date().toISOString(),
    report: result,
  };
}

export async function myReleaseBlockers(payload) {
  const projectKey = payload?.projectKey || 'SG';
  const versionName = payload?.versionName;

  // 1. Identify the current invoking user
  const meRes = await api.asUser().requestJira(route`/rest/api/3/myself`);
  if (!meRes.ok) {
    return { error: `Failed to fetch current user (${meRes.status})` };
  }
  const me = await meRes.json();

  // 2. Query open issues in the project (and optional fixVersion)
  let jql = `project = "${projectKey}" AND statusCategory != Done`;
  if (versionName) {
    jql += ` AND fixVersion = "${versionName}"`;
  }
  jql += ' ORDER BY priority DESC';

  const searchRes = await api.asUser().requestJira(
    route`/rest/api/3/search/jql?jql=${jql}&maxResults=50&fields=summary,priority,status,assignee,description,fixVersions`
  );
  if (!searchRes.ok) {
    return { error: `Failed to search Jira issues (${searchRes.status})` };
  }
  const { issues = [] } = await searchRes.json();

  // 3. Filter to issues assigned to the user OR unassigned (personally actionable)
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
      if (['Highest', 'Critical', 'High'].includes(priority)) {
        reasons.push(`Open ${priority}-priority blocker`);
      }
      if (!hasDescription) {
        reasons.push('Missing Acceptance Criteria / description');
      }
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
    totalPersonallyFixable: personallyFixable.length,
    blockers: personallyFixable,
  };
}