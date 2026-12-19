import api, { getAppContext, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  buildPathToGoActions,
  evaluateReleaseReadiness,
  executeApprovedPathToGoActions,
} from './services/releaseEvaluator.mjs';
import { executeStoredRemediationPlan, storeRemediationPlan } from './services/remediationPlan.mjs';
import { randomUUID } from 'node:crypto';

/** Resolve Rovo's acting Jira account when Forge omits it from invocation context. */
export async function resolveRovoAccountId(accountId, requestJira = api.asUser().requestJira, routeFn = route) {
  if (accountId) return accountId;
  const response = await requestJira(routeFn`/rest/api/3/myself`);
  if (!response.ok) throw new Error('Could not identify the current Jira user.');
  const currentUser = await response.json();
  if (!currentUser?.accountId) throw new Error('Could not identify the current Jira user.');
  return currentUser.accountId;
}

export async function evaluateRelease(payload = {}) {
  let evaluation;
  try {
    evaluation = await evaluateReleaseReadiness({
      requestJira: api.asUser().requestJira,
      requestConfluence: api.asUser().requestConfluence,
      route,
      siteUrl: payload.context?.siteUrl || '',
      projectKey: payload.projectKey || '',
      versionName: payload.versionName || '',
      demoScenario: payload.demoScenario || '',
    });
  } catch {
    return { ok: false, error: 'ShipGuard could not evaluate this release with your current permissions.' };
  }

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
    const accountId = await resolveRovoAccountId(invocationContext.accountId);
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
    const actions = buildPathToGoActions({
      ...evaluation,
      currentUser: evaluation.currentUser || { accountId, displayName: 'Current Jira user' },
    });
    const stored = await storeRemediationPlan({
      kvs,
      identity: getPlanIdentity(payload, { ...invocationContext, accountId }, evaluation),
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
    const accountId = await resolveRovoAccountId(invocationContext.accountId);
    const applied = await executeStoredRemediationPlan({
      kvs,
      identity: {
        installationId: getAppContext().installationAri?.toString(),
        product: 'jira',
        accountId,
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
