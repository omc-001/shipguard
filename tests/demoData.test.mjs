import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEMO_LABEL,
  DEMO_MARKER,
  DEMO_PAGE_TITLE,
  DEMO_VERSION_NAME,
  isManagedDemoIssue,
  isManagedDemoPage,
  isManagedDemoVersion,
  loadDemoData,
  removeDemoData,
} from '../src/services/demoData.mjs';

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function makeDemoApi() {
  const project = {
    id: '100',
    key: 'SG',
    issueTypes: [{ id: '3', name: 'Task', subtask: false }],
  };
  const versions = [];
  const issues = [];
  const pages = [];
  let nextIssue = 1;

  const requestJira = async (path, options = {}) => {
    const method = options.method || 'GET';
    if (path === '/rest/api/3/project/SG' && method === 'GET') return response(200, project);
    if (path === '/rest/api/3/project/SG/versions' && method === 'GET') return response(200, versions);

    if (path === '/rest/api/3/version' && method === 'POST') {
      const version = { ...JSON.parse(options.body), id: String(versions.length + 1) };
      versions.push(version);
      return response(201, version);
    }

    if (path === '/rest/api/3/search/jql' && method === 'POST') {
      const { jql } = JSON.parse(options.body);
      const found = jql.includes('labels =')
        ? issues.filter((issue) => issue.fields.labels.includes(DEMO_LABEL))
        : issues.filter((issue) => issue.fields.fixVersions.some((version) => jql.includes(version.name)));
      return response(200, { issues: found.map((issue) => structuredClone(issue)) });
    }

    if (path === '/rest/api/3/issue' && method === 'POST') {
      const fields = JSON.parse(options.body).fields;
      const created = {
        key: `SG-${nextIssue++}`,
        fields: {
          ...fields,
          fixVersions: fields.fixVersions.map(({ id }) => ({ id, name: versions.find((item) => item.id === id).name })),
        },
      };
      issues.push(created);
      return response(201, { key: created.key });
    }

    const issueKey = path.match(/^\/rest\/api\/3\/issue\/(SG-\d+)$/)?.[1];
    if (issueKey && method === 'DELETE') {
      const index = issues.findIndex((issue) => issue.key === issueKey);
      if (index >= 0) issues.splice(index, 1);
      return response(204, null);
    }
    if (issueKey && method === 'PUT') {
      const issue = issues.find((item) => item.key === issueKey);
      const { fields } = JSON.parse(options.body);
      issue.fields.fixVersions = fields.fixVersions.map(({ id }) => ({ id, name: versions.find((item) => item.id === id).name }));
      return response(204, null);
    }

    const versionId = path.match(/^\/rest\/api\/3\/version\/(\d+)\/removeAndSwap$/)?.[1];
    if (versionId && method === 'POST') {
      const index = versions.findIndex((item) => item.id === versionId);
      if (index >= 0) versions.splice(index, 1);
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
      return response(204, null);
    }
    throw new Error(`Unexpected Confluence mock request: ${method} ${path}`);
  };

  return { requestJira, requestConfluence, versions, issues, pages };
}

function route(strings, ...values) {
  return strings.reduce((result, part, index) => result + part + (values[index] ?? ''), '');
}

describe('ShipGuard demo data', () => {
  it('loads the same managed demo records on repeat clicks instead of duplicating them', async () => {
    const api = makeDemoApi();
    const first = await loadDemoData({ ...api, route, projectKey: 'SG' });
    const second = await loadDemoData({ ...api, route, projectKey: 'SG' });

    assert.equal(first.ok, true);
    assert.equal(first.versionName, DEMO_VERSION_NAME);
    assert.equal(first.issues.filter((issue) => issue.created).length, 3);
    assert.equal(second.issues.filter((issue) => issue.created).length, 0);
    assert.equal(api.versions.length, 1);
    assert.equal(api.issues.length, 3);
    assert.equal(api.pages.length, 1);
    assert.equal(api.pages[0].title, `${DEMO_PAGE_TITLE} — SG`);
  });

  it('recognizes only ShipGuard-tagged demo records and safely removes them', async () => {
    const api = makeDemoApi();
    await loadDemoData({ ...api, route, projectKey: 'SG' });
    assert.ok(api.issues.every(isManagedDemoIssue));
    assert.ok(api.versions.every(isManagedDemoVersion));
    assert.ok(api.pages.every(isManagedDemoPage));
    assert.equal(isManagedDemoIssue({ fields: { labels: [DEMO_LABEL], summary: 'Real ticket', description: 'Human content' } }), false);
    assert.equal(isManagedDemoVersion({ name: DEMO_VERSION_NAME, description: 'Human release version' }), false);
    assert.equal(isManagedDemoPage({ title: DEMO_PAGE_TITLE, body: { storage: { value: '<p>Human page</p>' } } }), false);

    const removed = await removeDemoData({ ...api, route, projectKey: 'SG' });
    const removedAgain = await removeDemoData({ ...api, route, projectKey: 'SG' });
    assert.equal(removed.ok, true);
    assert.equal(removed.removedIssues, 3);
    assert.equal(removed.versionRemoved, true);
    assert.equal(removed.pageRemoved, true);
    assert.equal(removedAgain.ok, true);
    assert.equal(api.versions.length, 0);
    assert.equal(api.issues.length, 0);
    assert.equal(api.pages.length, 0);
  });

  it('keeps the demo version when an unrelated issue still references it', async () => {
    const api = makeDemoApi();
    await loadDemoData({ ...api, route, projectKey: 'SG' });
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

    const removed = await removeDemoData({ ...api, route, projectKey: 'SG' });
    assert.equal(removed.removedIssues, 3);
    assert.equal(removed.versionRemoved, false);
    assert.equal(api.versions.length, 1);
    assert.equal(api.issues.length, 1);
    assert.ok(removed.warnings.some((warning) => warning.includes('still has issues attached')));
  });

  it('shows Confluence validation details when demo page creation is rejected', async () => {
    const api = makeDemoApi();
    const requestConfluence = async (path, options = {}) => {
      if (path.startsWith('/wiki/api/v2/pages?') && options.method === 'POST') {
        return response(400, { message: 'The page body is invalid.' });
      }
      return api.requestConfluence(path, options);
    };

    const result = await loadDemoData({ ...api, requestConfluence, route, projectKey: 'SG' });

    assert.equal(result.ok, false);
    assert.ok(result.warnings.some((warning) => warning.includes('The page body is invalid.')));
  });

  it('shows Confluence error payloads that do not use a message field', async () => {
    const api = makeDemoApi();
    const requestConfluence = async (path, options = {}) => {
      if (path.startsWith('/wiki/api/v2/pages?') && options.method === 'POST') {
        return response(400, { errors: { title: 'A page with this title already exists.' } });
      }
      return api.requestConfluence(path, options);
    };

    const result = await loadDemoData({ ...api, requestConfluence, route, projectKey: 'SG' });

    assert.ok(result.warnings.some((warning) => warning.includes('A page with this title already exists.')));
  });
});
