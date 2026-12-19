import { SCORE_CONFIG } from './scoreConfig.mjs';

function getVerdict(score) {
  if (score >= SCORE_CONFIG.verdictThresholds.go) return 'GO';
  if (score >= SCORE_CONFIG.verdictThresholds.caution) return 'CAUTION';
  return 'NO-GO';
}

function comparePlans(left, right) {
  if (!right) return -1;
  if (left.length !== right.length) return left.length - right.length;
  const effort = left.reduce((sum, item) => sum + item.effort, 0) -
    right.reduce((sum, item) => sum + item.effort, 0);
  if (effort) return effort;
  const points = right.reduce((sum, item) => sum + item.points, 0) -
    left.reduce((sum, item) => sum + item.points, 0);
  if (points) return points;
  return left.map((item) => item.ruleId).join('|').localeCompare(right.map((item) => item.ruleId).join('|'));
}

/** Keeps score-neutral execution results clear without implying a successful score recovery. */
export function formatExecutionScoreSummary(beforeScore, afterScore, targetScore = SCORE_CONFIG.verdictThresholds.go) {
  if (beforeScore !== afterScore) return null;
  return `Actions completed — score unchanged (${afterScore}/100)${afterScore < targetScore ? '; team fixes still required' : ''}`;
}

/** Returns a compact, safe score comparison for completed remediation actions. */
export function calculateScoreDelta(beforeScore, afterScore) {
  const before = Number(beforeScore) || 0;
  const after = Number(afterScore) || 0;
  return { beforeScore: before, afterScore: after, delta: after - before };
}

/** Exhaustively finds the smallest subset of genuinely score-changing fixes. */
export function calculatePathToGo(deductions = [], totalDeductions = 0, targetScore = SCORE_CONFIG.verdictThresholds.go) {
  const maxScore = SCORE_CONFIG.maxScore;
  const target = Math.max(0, Math.min(maxScore, Number(targetScore) || 0));
  const total = Math.max(0, Number(totalDeductions) || 0);
  const currentScore = Math.max(0, Math.min(maxScore, maxScore - total));
  if (currentScore >= target) {
    return { alreadyGo: true, reachable: true, targetScore: target, currentScore,
      projectedScore: currentScore, projectedVerdict: getVerdict(currentScore),
      bestPossibleScore: currentScore, shipGuardPoints: 0, shipGuardScore: currentScore,
      teamPoints: 0, teamScore: currentScore, teamReachable: true, teamSteps: [],
      pointsNeeded: 0, steps: [] };
  }

  const actionable = deductions.filter((item) => item.actionable === true && Number(item.pointsDeducted) > 0)
    .map((item) => ({ ...item, points: Number(item.pointsDeducted), effort: Math.max(0, Number(item.effort) || 0) }));
  const teamFixes = deductions.filter((item) => item.actionable !== true && item.humanFixable !== false && Number(item.pointsDeducted) > 0);
  let bestPlan = null;
  const selected = [];
  function visit(index, recovered) {
    if (index === actionable.length) {
      if (maxScore - (total - recovered) >= target && comparePlans(selected, bestPlan) < 0) bestPlan = selected.slice();
      return;
    }
    visit(index + 1, recovered);
    selected.push(actionable[index]);
    visit(index + 1, recovered + actionable[index].points);
    selected.pop();
  }
  visit(0, 0);

  const recoverable = actionable.reduce((sum, item) => sum + item.points, 0);
  const bestPossibleScore = Math.max(0, Math.min(maxScore, maxScore - Math.max(0, total - recoverable)));
  const shipGuardScore = bestPossibleScore;
  const shipGuardPoints = shipGuardScore - currentScore;
  let teamScore = shipGuardScore;
  const teamSteps = teamFixes.map((item) => {
    const scoreBeforeFix = teamScore;
    teamScore = Math.min(maxScore, Math.max(0, teamScore + Number(item.pointsDeducted)));
    return {
      ruleId: item.ruleId,
      title: item.title,
      remediation: item.fix || item.remediation,
      pointsRecovered: teamScore - scoreBeforeFix,
      scoreBeforeFix,
      scoreAfterFix: teamScore,
      evidence: item.evidence || [],
    };
  });
  const teamPoints = teamScore - shipGuardScore;
  const reachable = bestPlan !== null;
  const chosen = (bestPlan || actionable.slice()).sort((a, b) =>
    a.effort - b.effort || b.points - a.points || a.ruleId.localeCompare(b.ruleId));
  let remaining = total;
  const steps = chosen.map((item) => {
    const scoreBeforeFix = Math.max(0, Math.min(maxScore, maxScore - remaining));
    remaining = Math.max(0, remaining - item.points);
    const scoreAfterFix = Math.max(0, Math.min(maxScore, maxScore - remaining));
    return { ruleId: item.ruleId, category: item.category, title: item.title,
      remediation: item.fix || item.remediation, fix: item.fix || item.remediation,
      effort: item.effort, pointsRecovered: item.points,
      effectiveScoreGain: scoreAfterFix - scoreBeforeFix, scoreBeforeFix, scoreAfterFix,
      evidence: item.evidence || [] };
  });
  const projectedScore = reachable ? (steps.at(-1)?.scoreAfterFix ?? currentScore) : bestPossibleScore;
  return { alreadyGo: false, reachable, targetScore: target, currentScore, projectedScore,
    projectedVerdict: getVerdict(projectedScore), bestPossibleScore,
    shipGuardPoints, shipGuardScore, teamPoints, teamScore,
    teamReachable: teamScore >= target, teamSteps,
    pointsNeeded: Math.max(0, target - currentScore),
    pointsNeededToEliminate: Math.max(0, total - (maxScore - target)), steps };
}
