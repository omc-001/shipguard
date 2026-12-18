import api, { route } from '@forge/api';
import {
  evaluateReleaseReadiness,
  postGateReportComment,
} from './services/releaseEvaluator.mjs';

export async function evaluateRelease(payload = {}) {
  const evaluation = await evaluateReleaseReadiness({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    siteUrl: payload.context?.siteUrl || '',
    projectKey: payload.projectKey || '',
    versionName: payload.versionName || '',
    demoScenario: payload.demoScenario || '',
  });

  const { report, selectedProject, selectedVersion, confluence, mode } = evaluation;

  return {
    mode,
    project: selectedProject,
    version: selectedVersion,
    score: report.score,
    maxScore: report.maxScore,
    verdict: report.verdict,
    verdictLabel: report.verdictLabel,
    totalDeductions: report.totalDeductions,
    metrics: report.metrics,
    pathToGo: report.pathToGo,
    confluencePage: {
      title: confluence.pageTitle,
      url: confluence.pageUrl,
      available: confluence.available,
      verified: confluence.verified,
      hasReleaseNotes: confluence.hasReleaseNotes,
      hasRollbackPlan: confluence.hasRollbackPlan,
      hasQaSignoff: confluence.hasQaSignoff,
    },
    deductions: report.deductions,
    passedChecks: report.passedChecks,
    unverifiedChecks: report.unverifiedChecks,
  };
}

export async function postRiskAudit(payload = {}) {
  const issueKey = String(payload.issueKey || '').trim().toUpperCase();
  if (!issueKey) {
    return {
      ok: false,
      error: 'Please provide a valid Jira issue key (for example, CLSD-4 or SG-101).',
    };
  }

  const evaluation = await evaluateReleaseReadiness({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    siteUrl: payload.context?.siteUrl || '',
    projectKey: payload.projectKey || '',
    versionName: payload.versionName || '',
    demoScenario: payload.demoScenario || '',
  });

  const result = await postGateReportComment({
    requestJira: api.asUser().requestJira,
    route,
    issueKey,
    evaluation,
  });

  return {
    ...result,
    message: `Posted ShipGuard risk audit (${result.verdict} — ${result.score}/100) to ${result.issueKey}.`,
  };
}

export async function createBlockerSubtask(payload = {}) {
  const parentIssueKey = String(payload.parentIssueKey || '').trim().toUpperCase();
  const summary = String(payload.summary || '').trim();
  const descriptionText =
    String(payload.description || '').trim() ||
    `Acceptance Criteria: Resolve release readiness blockers for ${parentIssueKey} and verify before shipping.`;

  if (!parentIssueKey || !summary) {
    return {
      ok: false,
      error: 'Both parentIssueKey (e.g., CLSD-4) and summary are required to create a subtask.',
    };
  }

  const requestJira = api.asUser().requestJira;

  const parentRes = await requestJira(
    route`/rest/api/3/issue/${parentIssueKey}?fields=project,summary`
  );
  if (!parentRes.ok) {
    return {
      ok: false,
      error: `Could not find parent Jira issue ${parentIssueKey} (HTTP ${parentRes.status}).`,
    };
  }

  const parentJson = await parentRes.json();
  const projectKey = parentJson.fields?.project?.key;
  if (!projectKey) {
    return {
      ok: false,
      error: `Could not determine project key for ${parentIssueKey}.`,
    };
  }

  const projRes = await requestJira(route`/rest/api/3/project/${projectKey}`);
  const projJson = projRes.ok ? await projRes.json() : {};
  const issueTypes = Array.isArray(projJson.issueTypes) ? projJson.issueTypes : [];
  const subtaskType = issueTypes.find((t) => Boolean(t.subtask));
  const fallbackTaskType =
    issueTypes.find((t) => !t.subtask && String(t.name || '').toLowerCase() === 'task') ||
    issueTypes.find((t) => !t.subtask);

  const useSubtask = Boolean(subtaskType?.id);
  const typeId = subtaskType?.id || fallbackTaskType?.id;

  if (!typeId) {
    return {
      ok: false,
      error: `No creatable issue type found in project ${projectKey}.`,
    };
  }

  const fields = {
    project: { key: projectKey },
    summary,
    issuetype: { id: typeId },
    description: {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: descriptionText }],
        },
      ],
    },
  };

  if (useSubtask) {
    fields.parent = { key: parentIssueKey };
  }

  const createRes = await requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    return {
      ok: false,
      error: `Failed to create subtask under ${parentIssueKey} (HTTP ${createRes.status}): ${errText.slice(0, 160)}`,
    };
  }

  const created = await createRes.json();
  return {
    ok: true,
    createdKey: created.key,
    parentIssueKey,
    summary,
    isSubtask: useSubtask,
    message: useSubtask
      ? `Created subtask ${created.key} under ${parentIssueKey}: "${summary}".`
      : `Created follow-up task ${created.key} in ${projectKey} (subtasks are disabled in this project).`,
  };
}

export async function assignIssue(payload = {}) {
  const issueKey = String(payload.issueKey || '').trim().toUpperCase();
  const assigneeQuery = String(payload.assigneeQuery || '').trim();

  if (!issueKey) {
    return {
      ok: false,
      error: 'Please provide a valid Jira issue key (for example, CLSD-5).',
    };
  }

  const requestJira = api.asUser().requestJira;
  let targetUser = null;

  if (!assigneeQuery || assigneeQuery.toLowerCase() === 'me' || assigneeQuery.toLowerCase() === 'self') {
    const meRes = await requestJira(route`/rest/api/3/myself`);
    if (meRes.ok) {
      targetUser = await meRes.json();
    }
  } else {
    const searchRes = await requestJira(
      route`/rest/api/3/user/search?query=${assigneeQuery}&maxResults=5`
    );
    if (searchRes.ok) {
      const users = await searchRes.json();
      if (Array.isArray(users) && users.length > 0) {
        targetUser = users[0];
      }
    }
  }

  if (!targetUser?.accountId) {
    return {
      ok: false,
      error: assigneeQuery
        ? `Could not find a Jira user matching "${assigneeQuery}".`
        : 'Could not resolve your Jira user profile for assignment.',
    };
  }

  const assignRes = await requestJira(route`/rest/api/3/issue/${issueKey}/assignee`, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ accountId: targetUser.accountId }),
  });

  if (!assignRes.ok) {
    const errText = await assignRes.text();
    return {
      ok: false,
      error: `Failed to assign ${issueKey} (HTTP ${assignRes.status}): ${errText.slice(0, 160)}`,
    };
  }

  return {
    ok: true,
    issueKey,
    assigneeName: targetUser.displayName || assigneeQuery || 'Current User',
    accountId: targetUser.accountId,
    message: `Assigned ${issueKey} to ${targetUser.displayName || 'you'}.`,
  };
}
