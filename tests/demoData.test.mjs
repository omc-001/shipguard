import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  DEMO_LABEL,
  DEMO_MARKER,
  DEMO_PAGE_TITLE,
  DEMO_RELEASES,
  DEMO_VERSION_NAME,
  isManagedDemoIssue,
  isManagedDemoPage,
  isManagedDemoVersion,
  loadDemoData,
  removeDemoData,
} from '../src/services/demoData.mjs';
import { analyzeConfluencePage } from '../src/services/confluenceService.mjs';
import { detectAcceptanceCriteria } from '../src/services/jiraService.mjs';
import { calculateShipScore } from '../src/engine/scoreEngine.mjs';

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function makeDemoApi(projectKey = 'SG') {
  const project = {
    id: '100',
    key: projectKey,
    issueTypes: [{ id: '3', name: 'Task', subtask: false }],
  };
  const versions = [];
  const issues = [];
  const pages = [];
  const priorities = [{ id: '1', name: 'Blocker' }, { id: '2', name: 'Highest' }, { id: '3', name: 'High' }, { id: '4', name: 'Medium' }, { id: '5', name: 'Low' }];
  let nextIssue = 1;

  const requestJira = async (path, options = {}) => {
    const method = options.method || 'GET';
    if (path === `/rest/api/3/project/${projectKey}` && method === 'GET') return response(200, project);
    if (path === `/rest/api/3/project/${projectKey}/versions` && method === 'GET') return response(200, versions);
    if (path === '/rest/api/3/priority' && method === 'GET') return response(200, priorities);

    if (path === '/rest/api/3/version' && method === 'POST') {
      const version = { ...JSON.parse(options.body), id: String(versions.length + 1) };
      versions.push(version);
      return response(201, version);
    }

    if (path === '/rest/api/3/search/jql' && method === 'POST') {
      const { jql } = JSON.parse(options.body);
      const requestedVersion = jql.match(/fixVersion = "([^"]+)"/)?.[1];
      const found = jql.includes('labels =')
        ? issues.filter((issue) => issue.fields.labels.includes(DEMO_LABEL))
        : issues.filter((issue) => issue.fields.fixVersions.some((version) => version.name === requestedVersion || version.id === requestedVersion));
      return response(200, { issues: found.map((issue) => structuredClone(issue)) });
    }

    if (path === '/rest/api/3/issue' && method === 'POST') {
      const fields = JSON.parse(options.body).fields;
      const created = {
        id: String(nextIssue),
        key: `${projectKey}-${nextIssue++}`,
        fields: {
          ...fields,
          priority: fields.priority ? priorities.find((priority) => priority.id === fields.priority.id) : null,
          fixVersions: fields.fixVersions.map(({ id }) => ({ id, name: versions.find((item) => item.id === id).name })),
        },
      };
      issues.push(created);
      return response(201, { id: created.id, key: created.key });
    }

    const issueId = path.match(/^\/rest\/api\/3\/issue\/([A-Za-z0-9-]+)$/)?.[1];
    if (issueId && method === 'DELETE') {
      const index = issues.findIndex((issue) => issue.id === issueId || issue.key === issueId);
      if (index >= 0) issues.splice(index, 1);
      else return response(404, {});
      return response(204, null);
    }
    if (issueId && method === 'PUT') {
      const issue = issues.find((item) => item.id === issueId || item.key === issueId);
      const { fields } = JSON.parse(options.body);
      issue.fields.fixVersions = fields.fixVersions.map(({ id }) => ({ id, name: versions.find((item) => item.id === id).name }));
      return response(204, null);
    }

    const versionId = path.match(/^\/rest\/api\/3\/version\/(\d+)$/)?.[1];
    if (versionId && method === 'DELETE') {
      const index = versions.findIndex((item) => item.id === versionId);
      if (index >= 0) versions.splice(index, 1);
      else return response(404, {});
      return response(204, null);
    }

    throw new Error(`Unexpected Jira mock request: ${method} ${path}`);
  };

  const requestConfluence = async (path, options = {}) => {
    const method = options.method || 'GET';
    if (path.startsWith('/wiki/api/v2/spaces?') && method === 'GET') {
      return response(200, { results: [{ id: '55', key: 'SG' }] });
    }
    if (path.startsWith('/wiki/api/v2/pages?') && method === 'GET') {
      return response(200, { results: pages.map((page) => structuredClone(page)) });
    }
    if (path.startsWith('/wiki/api/v2/pages?') && method === 'POST') {
      const body = JSON.parse(options.body);
      const page = {
        id: String(pages.length + 1),
        spaceId: '55',
        title: body.title,
        body: { storage: { value: body.body.value } },
      };
      pages.push(page);
      return response(200, page);
    }
    const pageId = path.match(/^\/wiki\/api\/v2\/pages\/(\d+)$/)?.[1];
    if (pageId && method === 'DELETE') {
      const index = pages.findIndex((page) => page.id === pageId);
      if (index >= 0) pages.splice(index, 1);
      else return response(404, {});
      return response(204, null);
    }
    throw new Error(`Unexpected Confluence mock request: ${method} ${path}`);
  };

  return { requestJira, requestConfluence, versions, issues, pages, priorities };
}

async function loadWithProvenance(api, projectKey = 'SG') {
  const provenance = { issues: [], versions: [], pages: [] };
  const result = await loadDemoData({ ...api, route, projectKey,
    onRecordCreated: async (type, record) => provenance[type].push(record) });
  return { result, provenance };
}

function route(strings, ...values) {
  return strings.reduce((result, part, index) => result + part + (values[index] ?? ''), '');
}

describe('ShipGuard demo data', () => {
  it('loads the same managed demo records on repeat clicks instead of duplicating them', async () => {
    const api = makeDemoApi();
    const firstRun = await loadWithProvenance(api);
    const secondRun = await loadWithProvenance(api);
    const first = firstRun.result;
    const second = secondRun.result;

    assert.equal(first.ok, true);
    assert.equal(first.versionName, DEMO_VERSION_NAME);
    assert.equal(first.issues.filter((issue) => issue.created).length, 5);
    assert.equal(second.issues.filter((issue) => issue.created).length, 0);
    assert.equal(api.versions.length, 3);
    assert.equal(api.issues.length, 5);
    assert.equal(api.pages.length, 3);
    assert.equal(firstRun.provenance.versions.length, 3);
    assert.equal(firstRun.provenance.issues.length, 5);
    assert.equal(firstRun.provenance.pages.length, 3);
    assert.deepEqual(firstRun.provenance.versions.map((item) => item.id).sort(), api.versions.map((item) => item.id).sort());
    assert.deepEqual(firstRun.provenance.issues.map((item) => item.id).sort(), api.issues.map((item) => item.id).sort());
    assert.deepEqual(firstRun.provenance.pages.map((item) => item.id).sort(), api.pages.map((item) => item.id).sort());
    assert.equal(secondRun.provenance.versions.length + secondRun.provenance.issues.length + secondRun.provenance.pages.length, 0);
    assert.deepEqual(first.releases.map((release) => release.key), ['almost-ready', 'blocked', 'ready-to-go']);
    assert.equal(first.releases[0].issues.length, 3);
    assert.equal(first.releases[1].issues.length, 2);
    assert.equal(first.releases[2].issues.length, 0);
    assert.equal(api.pages[0].title, `${DEMO_PAGE_TITLE} — almost-ready — SG`);
  });

  it('recognizes only ShipGuard-tagged demo records and safely removes them', async () => {
    const api = makeDemoApi();
    const { provenance } = await loadWithProvenance(api);
    assert.ok(api.issues.every(isManagedDemoIssue));
    assert.ok(api.versions.every(isManagedDemoVersion));
    assert.ok(api.pages.every(isManagedDemoPage));
    assert.equal(isManagedDemoIssue({ fields: { labels: [DEMO_LABEL], summary: 'Real ticket', description: 'Human content' } }), false);
    assert.equal(isManagedDemoVersion({ name: DEMO_VERSION_NAME, description: 'Human release version' }), false);
    assert.equal(isManagedDemoPage({ title: DEMO_PAGE_TITLE, body: { storage: { value: '<p>Human page</p>' } } }), false);

    api.issues.push({ id: 'untracked-issue', key: 'SG-900', fields: {
      labels: [DEMO_LABEL], summary: '[ShipGuard Demo] User-owned ticket',
      description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: DEMO_MARKER }] }] },
      fixVersions: [],
    } });
    api.versions.push({ id: '900', name: 'User release with demo marker', description: DEMO_MARKER });
    api.pages.push({ id: '900', title: `${DEMO_PAGE_TITLE} — blocked — SG`, body: { storage: { value: `<p>${DEMO_MARKER}</p>` } } });

    const removed = await removeDemoData({ ...api, route, projectKey: 'SG', recordIds: provenance });
    const removedAgain = await removeDemoData({ ...api, route, projectKey: 'SG', recordIds: provenance });
    assert.equal(removed.ok, true);
    assert.equal(removed.removedIssues, 5);
    assert.equal(removed.versionRemoved, true);
    assert.equal(removed.pageRemoved, true);
    assert.equal(removedAgain.ok, true);
    assert.deepEqual(api.versions.map((item) => item.id), ['900']);
    assert.deepEqual(api.issues.map((item) => item.id), ['untracked-issue']);
    assert.deepEqual(api.pages.map((item) => item.id), ['900']);
  });

  it('keeps the demo version when an unrelated issue still references it', async () => {
    const api = makeDemoApi();
    const { provenance } = await loadWithProvenance(api);
    const version = api.versions[0];
    api.issues.push({
      key: 'SG-900',
      fields: {
        summary: 'Human-owned issue',
        labels: ['customer-work'],
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Not ShipGuard demo data' }] }] },
        fixVersions: [{ id: version.id, name: version.name }],
      },
    });

    const removed = await removeDemoData({ ...api, route, projectKey: 'SG', recordIds: provenance });
    assert.equal(removed.removedIssues, 5);
    assert.equal(removed.versionRemoved, false);
    assert.equal(api.versions.length, 1);
    assert.equal(api.issues.length, 1);
    assert.ok(removed.warnings.some((warning) => warning.includes('still has issues attached')));
  });

  it('does not expose Confluence error payloads when demo page creation is rejected', async () => {
    const api = makeDemoApi();
    const requestConfluence = async (path, options = {}) => {
      if (path.startsWith('/wiki/api/v2/pages?') && options.method === 'POST') {
        return response(400, { message: 'The page body is invalid.' });
      }
      return api.requestConfluence(path, options);
    };

    const result = await loadDemoData({ ...api, requestConfluence, route, projectKey: 'SG' });

    assert.equal(result.ok, false);
    assert.ok(result.warnings.some((warning) => warning.includes('A Confluence demo page could not be created')));
    assert.equal(result.warnings.some((warning) => warning.includes('The page body is invalid.')), false);
  });

  it('does not expose structured Confluence error payloads in warnings', async () => {
    const api = makeDemoApi();
    const requestConfluence = async (path, options = {}) => {
      if (path.startsWith('/wiki/api/v2/pages?') && options.method === 'POST') {
        return response(400, { errors: { title: 'A page with this title already exists.' } });
      }
      return api.requestConfluence(path, options);
    };

    const result = await loadDemoData({ ...api, requestConfluence, route, projectKey: 'SG' });

    assert.ok(result.warnings.some((warning) => warning.includes('A Confluence demo page could not be created')));
    assert.equal(result.warnings.some((warning) => warning.includes('A page with this title already exists.')), false);
  });

  it('escapes dynamic text before placing it in Confluence storage HTML', () => {
    assert.equal(escapeHtml('<img src=x onerror="boom"> & \'x\''), '&lt;img src=x onerror=&quot;boom&quot;&gt; &amp; &#39;x&#39;');
  });

  it('loads demo releases into a non-default selected Jira project', async () => {
    const api = makeDemoApi('JUDGE1');
    const result = await loadDemoData({ ...api, route, projectKey: 'JUDGE1' });
    assert.equal(result.projectKey, 'JUDGE1');
    assert.equal(api.versions.length, DEMO_RELEASES.length);
    assert.ok(api.issues.every((issue) => issue.fields.project.id === '100'));
  });

  it('provides verified Confluence docs for Almost Ready and Ready to Go', async () => {
    const api = makeDemoApi();
    await loadDemoData({ ...api, route, projectKey: 'SG' });
    const almostReady = api.pages.find((page) => page.title.includes('almost-ready'));
    const readyToGo = api.pages.find((page) => page.title.includes('ready-to-go'));
    assert.match(almostReady.body.storage.value, /Rollback Plan/i);
    assert.match(almostReady.body.storage.value, /Release Notes/i);
    assert.match(almostReady.body.storage.value, /QA Sign-off/i);
    assert.match(readyToGo.body.storage.value, /Rollback Plan/i);
    assert.equal(api.versions.find((version) => version.name.includes('Ready to Go')) !== undefined, true);
  });

  it('scores Almost Ready as reachable by assignment, Blocked as a human-fix NO-GO, and Ready to Go as clean GO', async () => {
    const api = makeDemoApi();
    const loaded = await loadDemoData({ ...api, route, projectKey: 'SG' });
    const scoreRelease = (release, assigned = false, confluenceAvailable = true) => {
      const page = release.confluencePage && api.pages.find((item) => item.id === release.confluencePage.id);
      const docs = confluenceAvailable ? analyzeConfluencePage(page) : analyzeConfluencePage(null);
      return calculateShipScore({
        issues: release.issues.map((item) => {
          const storedIssue = api.issues.find((issue) => issue.key === item.key);
          return {
          key: item.key,
          summary: storedIssue.fields.summary,
          priority: storedIssue.fields.priority?.name || 'Medium',
          status: 'To Do',
          assignee: assigned ? 'demo-account' : null,
          hasAcceptanceCriteria: detectAcceptanceCriteria({ description: storedIssue.fields.description }),
        }; }),
        confluence: docs,
      });
    };

    const almostReadyRelease = loaded.releases.find((item) => item.key === 'almost-ready');
    const almostReady = scoreRelease(almostReadyRelease);
    const blocked = scoreRelease(loaded.releases.find((item) => item.key === 'blocked'));
    const readyToGo = scoreRelease(loaded.releases.find((item) => item.key === 'ready-to-go'));
    assert.ok(almostReady.score < 80);
    assert.ok(almostReady.deductions.filter((item) => item.ruleId !== 'UNASSIGNED_ISSUE')
      .reduce((sum, item) => sum + item.pointsDeducted, 0) <= 20);
    assert.equal(almostReady.pathToGo.shipGuardScore, 85);
    assert.equal(almostReady.pathToGo.teamReachable, true);
    const afterAutomaticAssignment = scoreRelease(almostReadyRelease, true);
    assert.equal(afterAutomaticAssignment.score, almostReady.pathToGo.shipGuardScore);
    assert.equal(afterAutomaticAssignment.verdict, 'GO');
    const almostReadyWithoutConfluence = scoreRelease(almostReadyRelease, false, false);
    assert.ok(almostReadyWithoutConfluence.score < 80);
    assert.equal(almostReadyWithoutConfluence.metrics.confluenceVerified, false);
    assert.equal(almostReadyWithoutConfluence.unverifiedChecks.length, 3);
    const afterAssignmentWithoutConfluence = scoreRelease(almostReadyRelease, true, false);
    assert.equal(afterAssignmentWithoutConfluence.score, 85);
    assert.equal(afterAssignmentWithoutConfluence.verdict, 'GO');
    assert.equal(blocked.verdict, 'NO-GO');
    assert.ok(blocked.pathToGo.shipGuardScore < 80);
    assert.ok(blocked.pathToGo.teamSteps.some((step) => step.ruleId === 'BLOCKER_UNRESOLVED'));
    assert.equal(readyToGo.score, 100);
    assert.equal(readyToGo.verdict, 'GO');
  });

  it('reports an actionable project access error without starting writes', async () => {
    const api = makeDemoApi();
    let createCalls = 0;
    const requestJira = async (path, options = {}) => {
      if (path === '/rest/api/3/project/SG') return response(403, {});
      if (options.method === 'POST') createCalls += 1;
      return api.requestJira(path, options);
    };
    await assert.rejects(
      loadDemoData({ ...api, requestJira, route, projectKey: 'SG' }),
      /cannot read this Jira project/
    );
    assert.equal(createCalls, 0);
  });
});
