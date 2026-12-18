import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { randomUUID } from 'node:crypto';
import {
  buildDemoScenario,
  buildPathToGoActions,
  evaluateReleaseReadiness,
  executeApprovedPathToGoActions,
  postGateReportComment,
} from '../services/releaseEvaluator.mjs';
import { calculateShipScore } from '../engine/scoreEngine.mjs';
import { loadDemoData, removeDemoData } from '../services/demoData.mjs';

const resolver = new Resolver();

const PLAN_TTL_MINUTES = 30;

async function attachStoredPlan(evaluation, req) {
  const actions = evaluation.mode === 'demo' ? [] : buildPathToGoActions(evaluation);
  if (!actions.length) return { ...evaluation, planId: null, remediationPlan: [] };
  const planId = randomUUID();
  const now = Date.now();
  await kvs.set(`path-plan:${planId}`, {
    planId,
    accountId: req.context?.accountId || '',
    projectKey: evaluation.selectedProject?.key || '',
    versionName: evaluation.selectedVersion?.name || '',
    siteUrl: req.context?.siteUrl || '',
    createdAt: now,
    expiresAt: now + PLAN_TTL_MINUTES * 60_000,
    actions,
  }, { ttl: { unit: 'MINUTES', value: PLAN_TTL_MINUTES } });
  return { ...evaluation, planId, remediationPlan: actions };
}

resolver.define('getReleaseReadiness', async (req) => {
  const payload = req.payload || {};
  const evaluation = await evaluateReleaseReadiness({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    siteUrl: req.context?.siteUrl || '',
    projectKey: payload.projectKey || '',
    versionName: payload.versionName || '',
    demoScenario: payload.demoScenario || '',
  });
  return attachStoredPlan(evaluation, req);
});

resolver.define('postGateComment', async (req) => {
  const payload = req.payload || {};
  const evaluation = await evaluateReleaseReadiness({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    siteUrl: req.context?.siteUrl || '',
    projectKey: payload.projectKey || '',
    versionName: payload.versionName || '',
    demoScenario: payload.demoScenario || '',
  });

  const targetIssueKey =
    payload.issueKey ||
    evaluation.issues.find((i) => i.status?.toLowerCase() !== 'done')?.key ||
    evaluation.issues[0]?.key;

  if (!targetIssueKey) {
    throw new Error('No Jira issue found to attach the ShipGuard Release Gate comment.');
  }

  return postGateReportComment({
    requestJira: api.asUser().requestJira,
    route,
    issueKey: targetIssueKey,
    evaluation,
  });
});

resolver.define('executePathToGoPlan', async (req) => {
  const payload = req.payload || {};
  const siteUrl = req.context?.siteUrl || '';
  const accountId = req.context?.accountId || '';
  if (payload.approved !== true || !payload.planId || !Array.isArray(payload.actionIds) || payload.actionIds.length === 0) {
    throw new Error('Select one or more proposed actions and explicitly approve them first.');
  }
  const uniqueIds = [...new Set(payload.actionIds)];
  if (uniqueIds.length !== payload.actionIds.length) throw new Error('The selected action list is invalid. Refresh the release plan and try again.');
  const stored = await kvs.get(`path-plan:${payload.planId}`);
  if (!stored || stored.expiresAt <= Date.now()) throw new Error('This release plan expired. Re-evaluate the gate to create a fresh plan.');
  if (!stored.accountId || stored.accountId !== accountId) throw new Error('This release plan belongs to another Atlassian user. Re-evaluate it under your account.');
  if (stored.siteUrl !== siteUrl) throw new Error('This release plan belongs to another Atlassian site. Re-evaluate the gate.');
  if (stored.projectKey !== payload.projectKey || stored.versionName !== payload.versionName) throw new Error('The selected project or release changed. Re-evaluate the gate before approving actions.');
  const selectedActions = uniqueIds.map((id) => stored.actions.find((action) => action.id === id));
  if (selectedActions.some((action) => !action)) throw new Error('One or more selected actions are not part of this stored release plan.');
  const beforeEvaluation = await evaluateReleaseReadiness({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    siteUrl,
    projectKey: payload.projectKey || '',
    versionName: payload.versionName || '',
    demoScenario: '',
  });

  try {
    await kvs.set(`path-plan-execution:${payload.planId}`, { accountId, startedAt: Date.now() }, {
      ttl: { unit: 'MINUTES', value: PLAN_TTL_MINUTES }, keyPolicy: 'FAIL_IF_EXISTS',
    });
  } catch (_) {
    throw new Error('This plan was already submitted or could not be safely locked. No actions were run; re-evaluate the gate.');
  }

  const summary = await executeApprovedPathToGoActions({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    accountId,
    actions: selectedActions,
  });

  const updatedEvaluation = await evaluateReleaseReadiness({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    siteUrl,
    projectKey: payload.projectKey || beforeEvaluation.selectedProject?.key || '',
    versionName: payload.versionName || '',
    demoScenario: '',
  });

  const after = await attachStoredPlan(updatedEvaluation, req);
  return {
    summary,
    beforeScore: beforeEvaluation.report?.score ?? 0,
    afterScore: updatedEvaluation.report?.score ?? 0,
    updatedEvaluation: after,
  };
});

resolver.define('loadShipGuardDemoData', async (req) => {
  return loadDemoData({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    projectKey: req.payload?.projectKey || '',
  });
});

resolver.define('removeShipGuardDemoData', async (req) => {
  return removeDemoData({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    projectKey: req.payload?.projectKey || '',
  });
});

resolver.define('getSampleReleaseHistory', async () => {
  const now = new Date();
  const samples = [
    { name: 'Sample release 1', scenario: 'no-go' },
    { name: 'Sample release 2', scenario: 'caution' },
    { name: 'Sample release 3', scenario: 'go' },
  ];

  return samples.map(({ name, scenario }) => {
    const sample = buildDemoScenario(scenario, '');
    const report = calculateShipScore(
      { issues: sample.issues, confluence: sample.confluence, siteUrl: '' },
      { now }
    );
    return {
      versionName: name,
      scenario,
      score: report.score,
      verdict: report.verdict,
      issueCount: report.metrics.totalIssues,
      evaluatedAt: report.evaluatedAt,
    };
  });
});

export const handler = resolver.getDefinitions();
