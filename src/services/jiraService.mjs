import { SCORE_CONFIG } from '../engine/scoreConfig.mjs';

const DONE_STATUSES = new Set(SCORE_CONFIG.doneStatuses);
const IN_PROGRESS_STATUSES = new Set(SCORE_CONFIG.inProgressStatuses);
const BLOCKER_PRIORITIES = new Set(SCORE_CONFIG.blockerPriorities);
const HIGH_PRIORITIES = new Set(SCORE_CONFIG.highPriorities);
const HOURS_48_MS = SCORE_CONFIG.staleAfterHours * 60 * 60 * 1000;
const MAX_JQL_PAGES = 5; // Up to 500 issues per evaluation (100/page)

function escapeJqlValue(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

/**
 * Recursively extracts plain text from Atlassian Document Format (ADF) or string descriptions.
 */
export function extractTextFromAdf(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    return node.map(extractTextFromAdf).filter(Boolean).join(' ');
  }
  if (typeof node === 'object') {
    const parts = [];
    if (typeof node.text === 'string') {
      parts.push(node.text);
    }
    if (Array.isArray(node.content)) {
      parts.push(extractTextFromAdf(node.content));
    }
    return parts.filter(Boolean).join(' ');
  }
  return '';
}

export function detectAcceptanceCriteria(fields = {}) {
  const labels = Array.isArray(fields.labels)
    ? fields.labels.map((l) => String(l).toLowerCase())
    : [];

  if (labels.includes('ac-verified') || labels.includes('acceptance-criteria')) {
    return true;
  }

  const descText = extractTextFromAdf(fields.description).toLowerCase();
  if (!descText) return false;

  const acPatterns = [
    'acceptance criteria',
    'acceptance criterion',
    'given ',
    'when ',
    'then ',
    'definition of done',
    'expected behavior',
    'verification steps',
  ];

  return acPatterns.some((pattern) => descText.includes(pattern));
}

export function normalizeJiraIssue(rawIssue = {}) {
  const fields = rawIssue.fields || {};
  return {
    key: rawIssue.key || 'UNKNOWN',
    summary: fields.summary || 'Untitled issue',
    status: fields.status?.name || 'To Do',
    priority: fields.priority?.name || 'Medium',
    assignee: fields.assignee?.displayName || null,
    reporter: fields.reporter?.accountId ? {
      accountId: fields.reporter.accountId,
      displayName: fields.reporter.displayName || 'Reporter',
    } : null,
    updatedAt: fields.updated || null,
    fixVersions: Array.isArray(fields.fixVersions)
      ? fields.fixVersions.map((v) => ({
          id: v.id,
          name: v.name,
          released: Boolean(v.released),
        }))
      : [],
    hasAcceptanceCriteria: detectAcceptanceCriteria(fields),
  };
}

export function analyzeSingleIssueRisk(issue, siteUrl = '', nowMs = Date.now()) {
  const risks = [];
  const status = String(issue.status || '').trim().toLowerCase();
  const priority = String(issue.priority || '').trim().toLowerCase();
  const isDone = DONE_STATUSES.has(status);
  const rules = SCORE_CONFIG.rules;

  if (!isDone && BLOCKER_PRIORITIES.has(priority)) {
    risks.push({
      severity: 'critical',
      message: `Unresolved Blocker priority (-${rules.BLOCKER_UNRESOLVED.first} pts on release score)`,
    });
  } else if (!isDone && HIGH_PRIORITIES.has(priority)) {
    risks.push({
      severity: 'major',
      message: `Unresolved High priority (-${rules.HIGH_UNRESOLVED.perItem} pts on release score)`,
    });
  }

  if (!isDone && !issue.assignee) {
    risks.push({
      severity: 'minor',
      message: `No assignee set (-${rules.UNASSIGNED_ISSUE.perItem} pts on release score)`,
    });
  }

  if (!issue.hasAcceptanceCriteria) {
    risks.push({
      severity: 'minor',
      message: `Missing Acceptance Criteria in description (-${rules.MISSING_AC.perItem} pts on release score)`,
    });
  }

  if (!isDone && IN_PROGRESS_STATUSES.has(status) && issue.updatedAt) {
    const updatedMs = new Date(issue.updatedAt).getTime();
    if (!Number.isNaN(updatedMs) && nowMs - updatedMs > HOURS_48_MS) {
      const hours = SCORE_CONFIG.staleAfterHours;
      risks.push({
        severity: 'major',
        message: `Stale In-Progress (>${hours}h without updates, -${rules.STALE_IN_PROGRESS.perItem} pts)`,
      });
    }
  }

  const base = String(siteUrl || '').replace(/\/+$/, '');

  return {
    key: issue.key,
    summary: issue.summary,
    status: issue.status,
    priority: issue.priority,
    assignee: issue.assignee || 'Unassigned',
    hasAcceptanceCriteria: issue.hasAcceptanceCriteria,
    url: base ? `${base}/browse/${issue.key}` : `/browse/${issue.key}`,
    isReady: risks.length === 0,
    risks,
  };
}

/**
 * Fetches all pages of issues from Jira's current /rest/api/3/search/jql endpoint
 * using nextPageToken pagination (capped at MAX_JQL_PAGES to stay well within Forge limits).
 */
async function searchIssuesPaginated(requestJira, route, jql) {
  const allIssues = [];
  let nextPageToken = null;
  let pageCount = 0;
  let hasMore = false;

  while (pageCount < MAX_JQL_PAGES) {
    const body = {
      jql,
      maxResults: 100,
      fields: [
        'summary',
        'status',
        'priority',
        'assignee',
        'reporter',
        'updated',
        'description',
        'labels',
        'fixVersions',
      ],
    };

    if (nextPageToken) {
      body.nextPageToken = nextPageToken;
    }

    const searchRes = await requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!searchRes.ok) {
      break;
    }

    const searchJson = await searchRes.json();
    const pageIssues = Array.isArray(searchJson.issues) ? searchJson.issues : [];
    allIssues.push(...pageIssues.map(normalizeJiraIssue));
    pageCount += 1;

    if (searchJson.nextPageToken && !searchJson.isLast) {
      nextPageToken = searchJson.nextPageToken;
      if (pageCount >= MAX_JQL_PAGES) {
        hasMore = true;
      }
    } else {
      break;
    }
  }

  return {
    issues: allIssues,
    pagesFetched: pageCount,
    hasMore,
  };
}

/**
 * Fetches projects, release versions, and release-scoped issues via Jira REST API v3.
 */
export async function fetchJiraReleaseData(requestJira, route, options = {}) {
  const projectsRes = await requestJira(
    route`/rest/api/3/project/search?maxResults=50`
  );
  const projectsJson = projectsRes.ok
    ? await projectsRes.json()
    : { values: [] };

  const projects = (projectsJson.values || []).map((p) => ({
    id: p.id,
    key: p.key,
    name: p.name,
  }));

  const selectedProject =
    projects.find(
      (p) =>
        p.key.toUpperCase() ===
        String(options.projectKey || '').toUpperCase()
    ) ||
    projects[0] ||
    null;

  if (!selectedProject) {
    return {
      projects: [],
      selectedProject: null,
      versions: [],
      selectedVersion: null,
      scopeMode: 'no-projects',
      issues: [],
      issuesHasMore: false,
    };
  }

  const versionsRes = await requestJira(
    route`/rest/api/3/project/${selectedProject.key}/versions`
  );

  const rawVersions = versionsRes.ok ? await versionsRes.json() : [];

  // Sort unreleased versions first, then most recent releaseDate first
  const versions = Array.isArray(rawVersions)
    ? rawVersions
        .map((v) => ({
          id: v.id,
          name: v.name,
          released: Boolean(v.released),
          archived: Boolean(v.archived),
          releaseDate: v.releaseDate || null,
        }))
        .filter((v) => !v.archived)
        .sort((a, b) => {
          if (a.released !== b.released) return a.released ? 1 : -1;
          return String(b.releaseDate || '').localeCompare(String(a.releaseDate || ''));
        })
    : [];

  const requestedVersion = String(options.versionName || '').trim();
  const requestedVersionId = String(options.versionId || '').trim();
  const isExplicitAll = requestedVersion === '__ALL__';
  const unreleased = versions.filter((v) => !v.released);

  const selectedVersion = isExplicitAll
    ? null
    : requestedVersionId
      ? versions.find((v) => String(v.id) === requestedVersionId) || null
      : versions.find(
          (v) => v.name.toLowerCase() === requestedVersion.toLowerCase()
        ) ||
        (requestedVersion ? null : unreleased[0] || versions[0] || null);
  const requestedVersionMissing = Boolean(!isExplicitAll && (requestedVersion || requestedVersionId) && !selectedVersion);

  const safeProjectKey = escapeJqlValue(selectedProject.key);
  const jql = requestedVersionMissing
    ? null
    : selectedVersion
    ? `project = "${safeProjectKey}" AND fixVersion = "${escapeJqlValue(selectedVersion.name)}" ORDER BY priority DESC, updated DESC`
    : `project = "${safeProjectKey}" ORDER BY priority DESC, updated DESC`;

  const { issues, hasMore } = jql
    ? await searchIssuesPaginated(requestJira, route, jql)
    : { issues: [], hasMore: false };

  let scopeMode = 'version';
  if (isExplicitAll) {
    scopeMode = 'all-issues';
  } else if (versions.length === 0) {
    scopeMode = 'no-versions';
  } else if (requestedVersionMissing) {
    scopeMode = 'version-not-found';
  }

  return {
    projects,
    selectedProject,
    versions,
    selectedVersion,
    scopeMode,
    issues,
    issuesHasMore: hasMore,
  };
}
