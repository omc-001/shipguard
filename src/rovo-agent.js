import api, { getAppContext, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  buildPathToGoActions,
  evaluateReleaseReadiness,
  executeApprovedPathToGoActions,
  postGateReportComment,
} from './services/releaseEvaluator.mjs';
import { executeStoredRemediationPlan, storeRemediationPlan } from './services/remediationPlan.mjs';
import { randomUUID } from 'node:crypto';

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

  const publicPathToGo = {
    ...report.pathToGo,
    steps: (report.pathToGo?.steps || []).map(({ evidence, ...step }) => step),
    teamSteps: (report.pathToGo?.teamSteps || []).map(({ evidence, ...step }) => step),
  };

  return {
    mode,
    project: selectedProject ? { key: selectedProject.key } : null,
    version: selectedVersion,
    score: report.score,
    maxScore: report.maxScore,
    verdict: report.verdict,
    verdictLabel: report.verdictLabel,
    totalDeductions: report.totalDeductions,
    metrics: report.metrics,
    pathToGo: publicPathToGo,
    pathToGoSplit: {
      shipGuardCanDoNow: { points: publicPathToGo.shipGuardPoints, actions: publicPathToGo.steps },
      yourTeamMustDo: { points: publicPathToGo.teamPoints, actions: publicPathToGo.teamSteps },
    },
    confluencePage: {
      title: confluence.found ? 'Release readiness documentation' : null,
      url: confluence.pageUrl,
      available: confluence.available,
      verified: confluence.verified,
      hasReleaseNotes: confluence.hasReleaseNotes,
      hasRollbackPlan: confluence.hasRollbackPlan,
      hasQaSignoff: confluence.hasQaSignoff,
    },
    deductions: report.deductions.map(({ evidence, ...deduction }) => deduction),
    passedChecks: report.passedChecks,
    unverifiedChecks: report.unverifiedChecks,
  };
}

function getPlanIdentity(payload, invocationContext, evaluation) {
  const appContext = getAppContext();
  const actionContext = payload?.context || {};
  const site = invocationContext?.cloudId || actionContext.cloudId || invocationContext?.siteUrl || actionContext.siteUrl;
  return {
    installationId: appContext.installationAri?.toString(),
    product: 'jira',
    accountId: invocationContext?.accountId,
    site,
    projectKey: evaluation.selectedProject?.key,
    versionName: evaluation.selectedVersion?.name,
    versionId: evaluation.selectedVersion?.id,
  };
}

function publicEvaluation(evaluation) {
  const report = evaluation.report;
  const path = report.pathToGo;
  const shipGuardActions = (path.steps || []).map(({ evidence, ...step }) => step);
  const teamActions = (path.teamSteps || []).map(({ evidence, ...step }) => step);
  return {
    projectKey: evaluation.selectedProject?.key,
    versionName: evaluation.selectedVersion?.name,
    score: report.score,
    verdict: report.verdict,
    deductions: report.deductions.map(({ ruleId, title, reason, pointsDeducted, remediation }) => ({
      ruleId, title, reason, pointsDeducted, remediation,
    })),
    pathToGo: {
      currentScore: path.currentScore,
      projectedScore: path.projectedScore,
      projectedVerdict: path.projectedVerdict,
      shipGuardPoints: path.shipGuardPoints,
      teamPoints: path.teamPoints,
      teamScore: path.teamScore,
      teamReachable: path.teamReachable,
    },
    pathToGoSplit: {
      shipGuardCanDoNow: { points: path.shipGuardPoints, actions: shipGuardActions },
      yourTeamMustDo: { points: path.teamPoints, actions: teamActions },
    },
    confluenceStatus: evaluation.confluence?.verified ? 'verified' : 'could not verify',
  };
}

function publicPlanError(error) {
  const message = String(error?.message || '');
  const safeMessages = [
    'This release plan expired.',
    'This release plan belongs to another Atlassian user.',
    'This release plan belongs to another installation or product.',
    'This release plan belongs to another Atlassian site.',
    'The selected project or release changed.',
    'One or more selected action IDs are not in this stored plan.',
    'The stored plan contains an action that cannot be executed.',
    'Explicitly confirm the proposed action IDs before applying the stored plan.',
    'Provide a stored plan ID and one or more proposed action IDs.',
    'Provide the project and release version stored in the plan.',
    'The selected action list is invalid.',
  ];
  return safeMessages.find((safe) => message.startsWith(safe)) || 'ShipGuard could not safely apply the stored plan. Re-evaluate and propose a new plan.';
}

/** Creates the reviewable, installation-scoped plan. This action performs no Jira or Confluence writes. */
export async function proposePathToGoPlan(payload = {}, invocationContext = {}) {
  const projectKey = String(payload.projectKey || payload.context?.jira?.projectKey || '').trim();
  if (!projectKey) return { ok: false, error: 'Provide a Jira project key before proposing remediation actions.' };
  try {
    const evaluation = await evaluateReleaseReadiness({
      requestJira: api.asUser().requestJira,
      requestConfluence: api.asUser().requestConfluence,
      route,
      siteUrl: invocationContext.siteUrl || payload.context?.siteUrl || '',
      projectKey,
      versionName: String(payload.versionName || '').trim(),
      versionId: String(payload.versionId || '').trim(),
    });
    if (!evaluation.selectedProject || !evaluation.selectedVersion) {
      return { ok: false, error: evaluation.scopeMode === 'no-versions'
        ? 'This project has no release versions to plan against.'
        : 'ShipGuard could not find the requested release version.' };
    }
    const actions = buildPathToGoActions(evaluation);
    const stored = await storeRemediationPlan({
      kvs,
      identity: getPlanIdentity(payload, invocationContext, evaluation),
      planId: randomUUID(),
      actions,
    });
    return {
      ok: true,
      planId: stored.planId,
      expiresAt: stored.expiresAt,
      evaluation: publicEvaluation(evaluation),
      actions: stored.actions,
      actionIds: stored.actions.map((action) => action.id),
      message: 'Review these stored actions. Ask the user which action IDs to approve before applying anything.',
    };
  } catch {
    return { ok: false, error: 'ShipGuard could not create a remediation plan with your current permissions.' };
  }
}

/** Applies only confirmed action IDs from the caller's own, unexpired stored plan. */
export async function applyConfirmedPathToGoPlan(payload = {}, invocationContext = {}) {
  const projectKey = String(payload.projectKey || '').trim();
  const versionName = String(payload.versionName || '').trim();
  const versionId = String(payload.versionId || '').trim();
  try {
    const applied = await executeStoredRemediationPlan({
      kvs,
      identity: {
        installationId: getAppContext().installationAri?.toString(),
        product: 'jira',
        accountId: invocationContext.accountId,
        site: invocationContext.cloudId || payload.context?.cloudId || invocationContext.siteUrl || payload.context?.siteUrl,
        projectKey,
        versionName,
        versionId,
      },
      payload: {
        ...payload,
        actionIds: Array.isArray(payload.actionIds)
          ? payload.actionIds
          : String(payload.actionIds || '').split(',').map((id) => id.trim()).filter(Boolean),
      },
      executeActions: (actions) => executeApprovedPathToGoActions({
        requestJira: api.asUser().requestJira,
        requestConfluence: api.asUser().requestConfluence,
        route,
        accountId: invocationContext.accountId,
        actions,
      }),
      rescore: () => evaluateReleaseReadiness({
        requestJira: api.asUser().requestJira,
        requestConfluence: api.asUser().requestConfluence,
        route,
        siteUrl: invocationContext.siteUrl || payload.context?.siteUrl || '',
        projectKey,
        versionName,
        versionId,
      }),
    });
    if (applied.alreadyDone) return { ok: true, alreadyDone: true, message: applied.message, previousResults: applied.results };
    return {
      ok: true,
      planId: payload.planId,
      summary: applied.summary,
      actions: applied.actions,
      score: applied.updated.report.score,
      verdict: applied.updated.report.verdict,
      message: `Approved actions processed: ${applied.summary.succeeded} succeeded, ${applied.summary.failed} failed. New score ${applied.updated.report.score}/100 (${applied.updated.report.verdict}).`,
    };
  } catch (error) {
    return { ok: false, error: publicPlanError(error) };
  }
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
