/**
 * The single source of truth for release scoring and Path to GO decisions.
 * Effort is a relative estimate used only to break ties between equally small plans.
 */
export const SCORE_CONFIG = Object.freeze({
  maxScore: 100,
  verdictThresholds: Object.freeze({ go: 80, caution: 55 }),
  staleAfterHours: 48,
  doneStatuses: Object.freeze(['done', 'closed', 'resolved', 'released']),
  inProgressStatuses: Object.freeze(['in progress', 'in review', 'code review', 'qa']),
  blockerPriorities: Object.freeze(['blocker', 'highest']),
  highPriorities: Object.freeze(['high', 'critical']),
  rules: Object.freeze({
    BLOCKER_UNRESOLVED: Object.freeze({ first: 50, additional: 15, cap: 70, effortPerItem: 5 }),
    HIGH_UNRESOLVED: Object.freeze({ perItem: 12, cap: 36, effortPerItem: 4 }),
    OPEN_SCOPE_ISSUES: Object.freeze({ perItem: 5, cap: 20, effortPerItem: 2 }),
    STALE_IN_PROGRESS: Object.freeze({ perItem: 6, cap: 18, effortPerItem: 3 }),
    MISSING_AC: Object.freeze({ perItem: 5, cap: 15, effortPerItem: 2 }),
    UNASSIGNED_ISSUE: Object.freeze({ perItem: 5, cap: 15, effortPerItem: 1 }),
    MISSING_RELEASE_NOTES: Object.freeze({ points: 15, effort: 4 }),
    MISSING_ROLLBACK_PLAN: Object.freeze({ points: 15, effort: 4 }),
    MISSING_QA_SIGNOFF: Object.freeze({ points: 10, effort: 2 }),
  }),
});
