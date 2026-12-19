export const REMEDIATION_PLAN_TTL_MINUTES = 30;

const ALLOWED_ACTION_TYPES = new Set(['assign', 'comment', 'subtask', 'confluenceDraft']);

function normalizedIdentity(identity = {}) {
  const installationId = String(identity.installationId || '').trim();
  const product = String(identity.product || '').trim().toLowerCase();
  const accountId = String(identity.accountId || '').trim();
  const site = String(identity.site || '').trim();
  const projectKey = String(identity.projectKey || '').trim().toUpperCase();
  const versionName = String(identity.versionName || '').trim();
  const versionId = String(identity.versionId || '').trim();
  if (!installationId || !product || !accountId || !site || !projectKey || (!versionName && !versionId)) {
    throw new Error('A user, installation, product, site, project, and release version are required for a remediation plan.');
  }
  return { installationId, product, accountId, site, projectKey, versionName, versionId };
}

export function remediationPlanStorageKey(identity, planId) {
  const installationId = String(identity?.installationId || '').trim();
  const product = String(identity?.product || '').trim().toLowerCase();
  if (!installationId || !product || !planId) throw new Error('Installation, product, and plan ID are required.');
  return `shipguard:path-plan:${encodeURIComponent(installationId)}:${encodeURIComponent(product)}:${encodeURIComponent(String(planId))}`;
}

function toPublicAction(action, state = {}) {
  return { ...action, executed: Boolean(state.executed), result: state.result || null };
}

/** Store a server-generated action proposal. Caller supplied actions are never accepted by apply. */
export async function storeRemediationPlan({ kvs, identity, actions, planId, now = Date.now() }) {
  const owner = normalizedIdentity(identity);
  if (!Array.isArray(actions) || actions.length === 0) {
    return { planId: null, actions: [] };
  }
  if (actions.some((action) => !action?.id || !(ALLOWED_ACTION_TYPES.has(action.type) || (action.type === 'unavailable' && action.disabled === true)))) {
    throw new Error('The proposed action list contains an unsupported action.');
  }
  if (new Set(actions.map((action) => String(action.id))).size !== actions.length) {
    throw new Error('The proposed action list contains duplicate action IDs.');
  }
  const id = String(planId || '');
  if (!id) throw new Error('A remediation plan ID is required.');
  const expiresAt = now + REMEDIATION_PLAN_TTL_MINUTES * 60_000;
  const key = remediationPlanStorageKey(owner, id);
  const stored = {
    planId: id,
    ...owner,
    createdAt: now,
    expiresAt,
    actions: actions.map((action) => ({ ...action, executed: false, result: null })),
  };
  await kvs.set(key, stored, { ttl: { unit: 'MINUTES', value: REMEDIATION_PLAN_TTL_MINUTES }, keyPolicy: 'FAIL_IF_EXISTS' });
  return { planId: id, expiresAt, actions: stored.actions.map((action) => toPublicAction(action)) };
}

function assertMatchingPlan(stored, owner, expected) {
  if (!stored || stored.expiresAt <= Date.now()) throw new Error('This release plan expired. Re-evaluate it to create a fresh plan.');
  if (stored.accountId !== owner.accountId) throw new Error('This release plan belongs to another Atlassian user.');
  if (stored.installationId !== owner.installationId || stored.product !== owner.product) throw new Error('This release plan belongs to another installation or product.');
  if (stored.site !== owner.site) throw new Error('This release plan belongs to another Atlassian site.');
  if (stored.projectKey !== expected.projectKey || (expected.versionName && stored.versionName !== expected.versionName) || (expected.versionId && stored.versionId !== expected.versionId)) {
    throw new Error('The selected project or release changed. Re-evaluate the release before approving actions.');
  }
}

/** Applies only selected IDs from the stored proposal and records attempts before writing. */
export async function executeStoredRemediationPlan({
  kvs,
  identity,
  payload = {},
  executeActions,
  rescore,
  now = Date.now,
}) {
  if (payload.approved !== true || String(payload.confirmation || '').trim().toUpperCase() !== 'CONFIRM') {
    throw new Error('Explicitly confirm the proposed action IDs before applying the stored plan.');
  }
  if (!payload.planId || !Array.isArray(payload.actionIds) || payload.actionIds.length === 0) {
    throw new Error('Provide a stored plan ID and one or more proposed action IDs.');
  }
  const uniqueIds = [...new Set(payload.actionIds.map(String))];
  if (uniqueIds.length !== payload.actionIds.length) throw new Error('The selected action list is invalid.');

  const owner = normalizedIdentity(identity);
  const expected = {
    projectKey: String(payload.projectKey || '').trim().toUpperCase(),
    versionName: String(payload.versionName || '').trim(),
    versionId: String(payload.versionId || '').trim(),
  };
  if (!expected.versionName && !expected.versionId) throw new Error('Provide the project and release version stored in the plan.');
  const key = remediationPlanStorageKey(owner, payload.planId);
  const stored = await kvs.get(key);
  assertMatchingPlan(stored, owner, expected);
  const selected = uniqueIds.map((id) => stored.actions.find((action) => action.id === id));
  if (selected.some((action) => !action)) throw new Error('One or more selected action IDs are not in this stored plan.');
  if (selected.some((action) => !ALLOWED_ACTION_TYPES.has(action.type) || action.disabled === true)) {
    throw new Error('The stored plan contains an action that cannot be executed.');
  }
  const pending = selected.filter((action) => !action.executed && !action.executionStartedAt);
  if (!pending.length) {
    return { alreadyDone: true, message: 'These approved actions are already done; no duplicate actions were created.', results: selected.map((action) => action.result).filter(Boolean) };
  }

  const lockKey = `${key}:apply-lock`;
  try {
    await kvs.set(lockKey, { accountId: owner.accountId, startedAt: now() }, {
      ttl: { unit: 'MINUTES', value: REMEDIATION_PLAN_TTL_MINUTES }, keyPolicy: 'FAIL_IF_EXISTS',
    });
  } catch (_) {
    throw new Error('This plan is already being applied. No duplicate actions were run.');
  }

  try {
    const current = await kvs.get(key);
    assertMatchingPlan(current, owner, expected);
    const currentSelected = uniqueIds.map((id) => current.actions.find((action) => action.id === id));
    const currentPending = currentSelected.filter((action) => !action.executed && !action.executionStartedAt);
    if (!currentPending.length) {
      return { alreadyDone: true, message: 'These approved actions are already done; no duplicate actions were created.', results: currentSelected.map((action) => action.result).filter(Boolean) };
    }

    // Persist an executing marker before any product write so retries cannot repeat an ambiguous request.
    const executingIds = new Set(currentPending.map((action) => action.id));
    current.actions = current.actions.map((action) => executingIds.has(action.id)
      ? { ...action, executionStatus: 'running', executionStartedAt: now() }
      : action);
    await kvs.set(key, current, { ttl: { unit: 'MINUTES', value: REMEDIATION_PLAN_TTL_MINUTES } });

    let summary;
    try {
      summary = await executeActions(currentPending);
    } catch (_) {
      summary = {
        succeeded: 0,
        failed: currentPending.length,
        results: currentPending.map((action) => ({ id: action.id, ok: false, message: 'Failed: Could not complete the approved action.' })),
      };
    }
    const results = Array.isArray(summary?.results) ? summary.results : [];
    current.actions = current.actions.map((action) => {
      if (!executingIds.has(action.id)) return action;
      const actionResults = results.filter((result) => result.id === action.id || String(result.id || '').startsWith(`${action.id}-`));
      const ok = actionResults.length > 0 && !actionResults.some((result) => result.ok === false);
      return { ...action, executed: true, executionStatus: ok ? 'completed' : 'failed', result: { ok, results: actionResults } };
    });
    await kvs.set(key, current, { ttl: { unit: 'MINUTES', value: REMEDIATION_PLAN_TTL_MINUTES } });
    const updated = await rescore();
    return { alreadyDone: false, summary, updated, actions: current.actions.map((action) => toPublicAction(action)) };
  } finally {
    await kvs.delete(lockKey).catch(() => {});
  }
}
