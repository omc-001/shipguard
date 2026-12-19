function plainLine(value, maxLength = 180) {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, maxLength);
}

/** Formats a plain-text release update; dynamic Jira content is flattened and length-limited. */
export function formatReleaseSummary(evaluation = {}) {
  const report = evaluation.report || {};
  const path = report.pathToGo || {};
  const lines = [
    `ShipGuard Release Gate — ${plainLine(evaluation.selectedProject?.key || 'Project')}${evaluation.selectedVersion?.name ? ` / ${plainLine(evaluation.selectedVersion.name)}` : ''}`,
    `Verdict: ${plainLine(report.verdict || 'Unknown')} | Score: ${Number(report.score) || 0}/100`,
    'Top risks:',
  ];
  const risks = Array.isArray(report.deductions) ? report.deductions.slice(0, 3) : [];
  lines.push(...(risks.length ? risks.map((item) => `- ${Number(item.pointsDeducted) || 0} pts: ${plainLine(item.title)}`) : ['- None detected']));
  lines.push(`ShipGuard can do now (+${Number(path.shipGuardPoints) || 0} pts):`);
  const automatic = Array.isArray(path.steps) ? path.steps : [];
  lines.push(...(automatic.length ? automatic.map((item) => `- ${plainLine(item.title || item.remediation)}`) : ['- No score-changing automated actions available']));
  lines.push(`Your team must do (+${Number(path.teamPoints) || 0} pts):`);
  const team = Array.isArray(path.teamSteps) ? path.teamSteps : [];
  lines.push(...(team.length ? team.map((item) => `- ${plainLine(item.title || item.remediation)}`) : ['- No remaining team fixes needed for GO']));
  return lines.join('\n');
}
