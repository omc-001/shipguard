function stripHtml(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function analyzeConfluencePage(page, siteUrl = '') {
  if (!page) {
    return {
      found: false,
      hasReleaseNotes: false,
      hasRollbackPlan: false,
      hasQaSignoff: false,
      pageTitle: 'No Linked Release Page',
      pageUrl: '',
      spaceId: '',
      available: false,
      verified: false,
    };
  }

  const rawStorage = page.body?.storage?.value || '';
  const plainText = stripHtml(rawStorage).toLowerCase();
  const title = page.title || 'Release Readiness Page';
  const webui = page._links?.webui || '';
  const base = String(siteUrl || '').replace(/\/+$/, '');
  const pageUrl = webui ? `${base}/wiki${webui}` : '';

  const hasReleaseNotes =
    plainText.length >= 80 &&
    (plainText.includes('release notes') ||
      plainText.includes('summary') ||
      plainText.includes('changes') ||
      plainText.includes('features') ||
      plainText.includes('overview'));

  const hasRollbackPlan =
    plainText.includes('rollback') ||
    plainText.includes('mitigation') ||
    plainText.includes('revert') ||
    plainText.includes('recovery plan') ||
    plainText.includes('backout');

  const hasQaSignoff =
    plainText.includes('qa sign-off') ||
    plainText.includes('qa signoff') ||
    plainText.includes('approved by qa') ||
    plainText.includes('qa approved') ||
    plainText.includes('smoke test passed') ||
    (rawStorage.includes('<ac:task-status>complete</ac:task-status>') && plainText.includes('qa'));

  return {
    found: true,
    hasReleaseNotes,
    hasRollbackPlan,
    hasQaSignoff,
    pageTitle: title,
    pageUrl,
    spaceId: String(page.space?.id || page.spaceId || ''),
    available: true,
    verified: true,
  };
}

/**
 * Searches Confluence for a matching Release Readiness / Release Notes page.
 */
export async function fetchConfluenceReleaseData(requestConfluence, route, options = {}) {
  const terms = [options.versionName, options.projectName, options.projectKey, 'Release']
    .filter(Boolean)
    .map((t) => String(t).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' '));

  const titleClauses = terms.map((t) => `title ~ "${t}"`).join(' OR ');
  const cql = `type = "page" AND (${titleClauses}) ORDER BY lastmodified DESC`;

  let res;
  let data;
  try {
    res = await requestConfluence(
      route`/wiki/rest/api/content/search?cql=${cql}&limit=5&expand=space,body.storage,version`
    );
    if (res.ok) data = await res.json();
  } catch (_) {
    return analyzeConfluencePage(null, options.siteUrl);
  }

  if (!res.ok) {
    return analyzeConfluencePage(null, options.siteUrl);
  }

  const pages = Array.isArray(data.results) ? data.results : [];

  const preferred =
    pages.find((p) => {
      const t = String(p.title || '').toLowerCase();
      return (
        (options.versionName && t.includes(String(options.versionName).toLowerCase())) ||
        t.includes('release')
      );
    }) ||
    pages[0] ||
    null;

  return preferred
    ? analyzeConfluencePage(preferred, options.siteUrl)
    : { ...analyzeConfluencePage(null, options.siteUrl), available: true, verified: true };
}
