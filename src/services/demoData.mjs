/**
 * Creates and removes only the Jira and Confluence records owned by ShipGuard's demo flow.
 * All product writes are issued through the acting user's authenticated Forge request.
 */
export const DEMO_LABEL = 'shipguard-demo';
export const DEMO_MARKER = 'SHIPGUARD_DEMO_MANAGED_DATA';
export const DEMO_ISSUE_PREFIX = '[ShipGuard Demo]';
export const DEMO_VERSION_NAME = 'ShipGuard Demo Release';
export const DEMO_PAGE_TITLE = 'ShipGuard Demo Release Plan';

const ISSUE_SEEDS = [
  {
    preferredIssueType: 'Bug',
    suffix: 'Payment retry recovery',
    description: 'Verify that a failed payment can be safely retried without creating a duplicate charge.',
  },
  {
    preferredIssueType: 'Task',
    suffix: 'Session recovery checks',
    description: 'Acceptance Criteria: Given an expired session, when a valid refresh token is used, then the session recovers once.',
  },
  {
    preferredIssueType: 'Story',
    suffix: 'Release rollback verification',
    description: 'Check that the release owner can follow the rollback steps documented for this version.',
  },
];

function jsonHeaders() {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

function safeError(action, response) {
  if (response.status === 401 || response.status === 403) {
    return `Your account cannot ${action}. Check your Jira project or Confluence space permissions.`;
  }
  return `ShipGuard could not ${action} (HTTP ${response.status}).`;
}

async function safeErrorWithDetails(action, response) {
  const message = safeError(action, response);
  try {
    const payload = await response.json();
    const details = typeof payload?.message === 'string'
      ? payload.message
      : typeof payload?.errorMessage === 'string'
        ? payload.errorMessage
        : payload && typeof payload === 'object'
          ? JSON.stringify(payload)
          : String(payload || '');
    return details ? `${message} Details: ${details.slice(0, 350)}` : message;
  } catch (_) {
    return message;
  }
}

function escapeJql(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function parseJson(response) {
  try {
    return await response.json();
  } catch (_) {
    return {};
  }
}

function issueDescriptionText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(issueDescriptionText).join(' ');
  if (typeof value !== 'object') return '';
  return [value.text, ...(Array.isArray(value.content) ? value.content.map(issueDescriptionText) : [])]
    .filter(Boolean)
    .join(' ');
}

export function isManagedDemoIssue(issue = {}) {
  const labels = Array.isArray(issue.fields?.labels) ? issue.fields.labels : [];
  const description = issueDescriptionText(issue.fields?.description);
  const summary = String(issue.fields?.summary || '');
  return labels.includes(DEMO_LABEL) &&
    (description.includes(DEMO_MARKER) || summary.startsWith(DEMO_ISSUE_PREFIX));
}

export function isManagedDemoVersion(version = {}) {
  return version.name === DEMO_VERSION_NAME && String(version.description || '').includes(DEMO_MARKER);
}

export function isManagedDemoPage(page = {}) {
  const body = page.body?.storage?.value || '';
  return String(page.title || '').startsWith(`${DEMO_PAGE_TITLE} — `) && body.includes(DEMO_MARKER);
}

async function getProject(requestJira, route, projectKey) {
  const key = String(projectKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(key)) {
    throw new Error('Choose a Jira project before loading demo data.');
  }

  const response = await requestJira(route`/rest/api/3/project/${key}`);
  if (!response.ok) throw new Error(safeError('read this Jira project', response));
  const project = await parseJson(response);
  if (!project.id || !project.key) throw new Error('ShipGuard could not verify the selected Jira project.');
  return project;
}

async function getDemoVersion(requestJira, route, projectKey, projectId, createIfMissing) {
  const response = await requestJira(route`/rest/api/3/project/${projectKey}/versions`);
  if (!response.ok) throw new Error(safeError('read Jira release versions', response));
  const versions = await parseJson(response);
  const sameName = (Array.isArray(versions) ? versions : []).find((version) => version.name === DEMO_VERSION_NAME);

  if (sameName) {
    if (!isManagedDemoVersion(sameName)) {
      throw new Error(`A version named "${DEMO_VERSION_NAME}" already exists and was not created by ShipGuard. Rename it before loading demo data.`);
    }
    return sameName;
  }
  if (!createIfMissing) return null;

  const createResponse = await requestJira(route`/rest/api/3/version`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      name: DEMO_VERSION_NAME,
      projectId: Number(projectId),
      description: `${DEMO_MARKER}: ShipGuard sample release version. Safe to remove with ShipGuard's Remove demo data action.`,
    }),
  });
  if (!createResponse.ok) throw new Error(safeError('create the demo release version', createResponse));
  return parseJson(createResponse);
}

async function searchJiraIssues(requestJira, route, jql) {
  const found = [];
  let nextPageToken;
  let pages = 0;

  do {
    const body = {
      jql,
      maxResults: 100,
      fields: ['summary', 'labels', 'description', 'fixVersions'],
    };
    if (nextPageToken) body.nextPageToken = nextPageToken;

    const response = await requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(safeError('find the ShipGuard demo issues', response));
    const page = await parseJson(response);
    found.push(...(Array.isArray(page.issues) ? page.issues : []));
    nextPageToken = page.nextPageToken || null;
    pages += 1;
    if (nextPageToken && pages >= 10) {
      throw new Error('There are too many issues with the shipguard-demo label to safely manage. Remove unrelated issues with that label and try again.');
    }
  } while (nextPageToken);

  return found;
}

function adfDescription(text) {
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: `${DEMO_MARKER}: ${text}` }] },
    ],
  };
}

async function createOrReuseDemoIssues({ requestJira, route, project, version }) {
  const matches = await searchJiraIssues(
    requestJira,
    route,
    `project = "${escapeJql(project.key)}" AND labels = "${DEMO_LABEL}"`
  );
  const managed = matches.filter(isManagedDemoIssue);
  const types = Array.isArray(project.issueTypes) ? project.issueTypes : [];
  const fallbackIssueType = types.find((type) => !type.subtask && String(type.name || '').toLowerCase() === 'task') ||
    types.find((type) => !type.subtask);
  if (!fallbackIssueType?.id) {
    throw new Error(`No standard issue type is available in ${project.key} for the demo tickets.`);
  }

  const results = [];
  for (const seed of ISSUE_SEEDS) {
    const issueType = types.find((type) =>
      !type.subtask && String(type.name || '').toLowerCase() === seed.preferredIssueType.toLowerCase()
    ) || fallbackIssueType;
    const summary = `${DEMO_ISSUE_PREFIX} ${seed.suffix}`;
    const existing = managed.find((issue) => issue.fields?.summary === summary);
    if (existing) {
      const currentVersionIds = (existing.fields?.fixVersions || []).map((item) => String(item.id));
      if (!currentVersionIds.includes(String(version.id))) {
        const updateResponse = await requestJira(route`/rest/api/3/issue/${existing.key}`, {
          method: 'PUT',
          headers: jsonHeaders(),
          body: JSON.stringify({ fields: { fixVersions: [{ id: String(version.id) }] } }),
        });
        if (!updateResponse.ok) throw new Error(safeError(`attach demo issue ${existing.key} to the demo version`, updateResponse));
      }
      results.push({ key: existing.key, created: false });
      continue;
    }

    const fields = {
      project: { id: String(project.id) },
      issuetype: { id: String(issueType.id) },
      summary,
      description: adfDescription(seed.description),
      labels: [DEMO_LABEL],
      fixVersions: [{ id: String(version.id) }],
    };
    const response = await requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ fields }),
    });
    if (!response.ok) {
      results.push({ summary, created: false, error: safeError(`create the demo issue "${summary}"`, response) });
      continue;
    }
    const issue = await parseJson(response);
    results.push({ key: issue.key, created: true });
  }
  return results;
}

async function findDemoPage(requestConfluence, route, spaceId, pageTitle) {
  const response = await requestConfluence(
    route`/wiki/api/v2/pages?space-id=${spaceId}&title=${pageTitle}&status=current&body-format=storage&limit=5`
  );
  if (!response.ok) throw new Error(safeError('search for the ShipGuard demo page', response));
  const content = await parseJson(response);
  return (Array.isArray(content.results) ? content.results : []).find((page) => page.title === pageTitle) || null;
}

async function createOrReuseDemoPage(requestConfluence, route, projectKey, versionName) {
  const pageTitle = `${DEMO_PAGE_TITLE} — ${projectKey}`;
  const spacesResponse = await requestConfluence(route`/wiki/api/v2/spaces?limit=100`);
  if (!spacesResponse.ok) throw new Error(safeError('find an accessible Confluence space', spacesResponse));
  const spacesData = await parseJson(spacesResponse);
  const spaces = Array.isArray(spacesData.results) ? spacesData.results : [];
  const space = spaces.find((item) => item.key === projectKey) || spaces[0];
  if (!space?.id || !space.key) {
    return { created: false, warning: 'No accessible Confluence space was found. The Jira demo release and issues were still loaded.' };
  }

  const existing = await findDemoPage(requestConfluence, route, space.id, pageTitle);
  if (existing) {
    if (!isManagedDemoPage(existing)) {
      return { created: false, warning: `A page named "${pageTitle}" already exists in ${space.key} and was not created by ShipGuard, so it was left unchanged.` };
    }
    return { created: false, title: existing.title, id: existing.id, spaceKey: space.key };
  }

  const body = [
    `<p>${DEMO_MARKER}</p>`,
    `<h2>Release Notes</h2><p>Sample readiness notes for ${versionName} in ${projectKey}.</p>`,
    '<h2>Rollback Plan</h2><p>If the release causes elevated errors, pause rollout, restore the previous deployment, and verify the recovery checks.</p>',
    '<h2>QA Sign-off</h2><p>Smoke tests and retry-path checks are recorded as complete for this sample.</p>',
  ].join('');
  const createResponse = await requestConfluence(route`/wiki/api/v2/pages?root-level=true`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      spaceId: String(space.id),
      status: 'current',
      title: pageTitle,
      body: { representation: 'storage', value: body },
    }),
  });
  if (!createResponse.ok) throw new Error(await safeErrorWithDetails('create the demo rollback page', createResponse));
  const page = await parseJson(createResponse);
  return { created: true, title: page.title || pageTitle, id: page.id, spaceKey: space.key };
}

export async function loadDemoData({ requestJira, requestConfluence, route, projectKey }) {
  const project = await getProject(requestJira, route, projectKey);
  const version = await getDemoVersion(requestJira, route, project.key, project.id, true);
  if (!version?.id) throw new Error('Jira did not return the ShipGuard demo version ID.');

  const issues = await createOrReuseDemoIssues({ requestJira, route, project, version });
  const warnings = issues.filter((item) => item.error).map((item) => item.error);
  let confluencePage = null;
  try {
    confluencePage = await createOrReuseDemoPage(requestConfluence, route, project.key, version.name);
    if (confluencePage.warning) warnings.push(confluencePage.warning);
  } catch (error) {
    warnings.push(error?.message || 'The Confluence demo page could not be created. Jira demo data was loaded.');
  }

  return {
    ok: warnings.length === 0,
    projectKey: project.key,
    versionName: version.name,
    issues,
    confluencePage,
    warnings,
  };
}

async function removeDemoIssues(requestJira, route, projectKey) {
  const matches = await searchJiraIssues(
    requestJira,
    route,
    `project = "${escapeJql(projectKey)}" AND labels = "${DEMO_LABEL}"`
  );
  const managed = matches.filter(isManagedDemoIssue);
  const results = [];
  for (const issue of managed) {
    const response = await requestJira(route`/rest/api/3/issue/${issue.key}`, { method: 'DELETE' });
    results.push({
      key: issue.key,
      removed: response.ok,
      warning: response.ok ? undefined : safeError(`remove demo issue ${issue.key}`, response),
    });
  }
  return results;
}

async function removeDemoVersion(requestJira, route, projectKey, projectId) {
  const version = await getDemoVersion(requestJira, route, projectKey, projectId, false);
  if (!version?.id) return { removed: false, warning: 'No ShipGuard demo version was found.' };

  const remaining = await searchJiraIssues(
    requestJira,
    route,
    `project = "${escapeJql(projectKey)}" AND fixVersion = "${escapeJql(version.name)}"`
  );
  if (remaining.length) {
    return { removed: false, warning: 'The demo version still has issues attached, so ShipGuard left it in place to protect those issues.' };
  }

  const response = await requestJira(route`/rest/api/3/version/${version.id}/removeAndSwap`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({}),
  });
  if (!response.ok) return { removed: false, warning: safeError('remove the demo release version', response) };
  return { removed: true, name: version.name };
}

async function removeDemoPage(requestConfluence, route, projectKey) {
  const pageTitle = `${DEMO_PAGE_TITLE} — ${projectKey}`;
  const spacesResponse = await requestConfluence(route`/wiki/api/v2/spaces?limit=100`);
  if (!spacesResponse.ok) throw new Error(safeError('find the Confluence demo page', spacesResponse));
  const spacesData = await parseJson(spacesResponse);
  const spaces = Array.isArray(spacesData.results) ? spacesData.results : [];
  let managedPage = null;
  for (const space of spaces) {
    const page = await findDemoPage(requestConfluence, route, space.id, pageTitle);
    if (page && isManagedDemoPage(page)) {
      managedPage = page;
      break;
    }
  }
  if (!managedPage) return { removed: false, warning: 'No ShipGuard-managed Confluence demo page was found.' };

  const response = await requestConfluence(route`/wiki/api/v2/pages/${managedPage.id}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(safeError('remove the Confluence demo page', response));
  return { removed: true, title: managedPage.title };
}

export async function removeDemoData({ requestJira, requestConfluence, route, projectKey }) {
  const project = await getProject(requestJira, route, projectKey);
  const warnings = [];
  let issues = [];
  let version = { removed: false };
  try {
    issues = await removeDemoIssues(requestJira, route, project.key);
    warnings.push(...issues.filter((item) => item.warning).map((item) => item.warning));
    version = await removeDemoVersion(requestJira, route, project.key, project.id);
    if (version.warning && version.warning !== 'No ShipGuard demo version was found.') warnings.push(version.warning);
  } catch (error) {
    warnings.push(error?.message || 'Some Jira demo data could not be removed.');
  }

  let page = { removed: false };
  try {
    page = await removeDemoPage(requestConfluence, route, project.key);
    if (page.warning && page.warning !== 'No ShipGuard-managed Confluence demo page was found.') warnings.push(page.warning);
  } catch (error) {
    warnings.push(error?.message || 'The Confluence demo page could not be removed.');
  }

  const removedIssues = issues.filter((item) => item.removed).length;
  return {
    ok: warnings.length === 0,
    projectKey: project.key,
    removedIssues,
    versionRemoved: Boolean(version.removed),
    pageRemoved: Boolean(page.removed),
    warnings,
  };
}
