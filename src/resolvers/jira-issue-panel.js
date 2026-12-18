import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import {
  evaluateIssuePanelContext,
  postGateReportComment,
} from '../services/releaseEvaluator.mjs';

const resolver = new Resolver();

resolver.define('getIssueReadiness', async (req) => {
  const issueKey =
    req.payload?.issueKey ||
    req.context?.extension?.issue?.key;

  if (!issueKey) {
    throw new Error('Missing Jira issue key in issue panel context.');
  }

  return evaluateIssuePanelContext({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    issueKey,
    siteUrl: req.context?.siteUrl || '',
  });
});

resolver.define('postIssueGateComment', async (req) => {
  const issueKey =
    req.payload?.issueKey ||
    req.context?.extension?.issue?.key;

  if (!issueKey) {
    throw new Error('Missing Jira issue key.');
  }

  const data = await evaluateIssuePanelContext({
    requestJira: api.asUser().requestJira,
    requestConfluence: api.asUser().requestConfluence,
    route,
    issueKey,
    siteUrl: req.context?.siteUrl || '',
  });

  return postGateReportComment({
    requestJira: api.asUser().requestJira,
    route,
    issueKey,
    evaluation: data.release,
  });
});

export const handler = resolver.getDefinitions();