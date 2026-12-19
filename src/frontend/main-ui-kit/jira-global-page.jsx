import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { calculateScoreDelta, formatExecutionScoreSummary } from '../../engine/pathToGo.mjs';
import { formatReleaseSummary } from '../../engine/releaseSummary.mjs';

const ALL_ISSUES_VALUE = '__ALL__';

function verdictAppearance(verdict) {
  if (verdict === 'GO') return 'success';
  if (verdict === 'CAUTION') return 'warning';
  return 'error';
}

function lozengeAppearance(verdict) {
  if (verdict === 'GO') return 'success';
  if (verdict === 'CAUTION') return 'moved';
  return 'removed';
}

const App = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [projectKey, setProjectKey] = useState('');
  const [versionName, setVersionName] = useState('');
  const [demoScenario, setDemoScenario] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [commentBanner, setCommentBanner] = useState('');
  const [executingPlan, setExecutingPlan] = useState(false);
  const [executionResult, setExecutionResult] = useState(null);
  const [selectedActionIds, setSelectedActionIds] = useState([]);
  const [demoBusy, setDemoBusy] = useState('');
  const [demoOutcome, setDemoOutcome] = useState(null);
  const [demoReleases, setDemoReleases] = useState([]);
  const [sampleHistory, setSampleHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [summaryMessage, setSummaryMessage] = useState('');

  const loadGate = async (overrides = {}) => {
    setLoading(true);
    setError('');
    setCommentBanner('');
    if (overrides.clearExecution !== false) {
      setExecutionResult(null);
    }
    const nextProject = overrides.projectKey !== undefined ? overrides.projectKey : projectKey;
    const nextVersion = overrides.versionName !== undefined ? overrides.versionName : versionName;
    const nextDemo = overrides.demoScenario !== undefined ? overrides.demoScenario : demoScenario;

    try {
      const res = await invoke('getReleaseReadiness', {
        projectKey: nextProject,
        versionName: nextVersion,
        demoScenario: nextDemo,
      });
      setData(res);
      setSelectedActionIds([]);
      if (res.selectedProject?.key) {
        setProjectKey(res.selectedProject.key);
      }
      if (nextVersion === ALL_ISSUES_VALUE) {
        setVersionName(ALL_ISSUES_VALUE);
      } else if (res.selectedVersion?.name) {
        setVersionName(res.selectedVersion.name);
      } else {
        setVersionName('');
      }
    } catch (err) {
      setError(err?.message || 'Failed to evaluate release readiness.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadGate();
  }, []);

  const handleModeSwitch = (nextDemo) => {
    setDemoScenario(nextDemo);
    loadGate({
      demoScenario: nextDemo,
      projectKey: nextDemo ? '' : projectKey,
      versionName: nextDemo ? '' : versionName,
    });
  };

  const handlePostComment = async () => {
    setPostingComment(true);
    setCommentBanner('');
    try {
      const res = await invoke('postGateComment', {
        projectKey,
        versionName,
        demoScenario,
      });
      setCommentBanner(
        `Posted ShipGuard Gate Report (${res.verdict} — ${res.score}/100) to ${res.issueKey}.`
      );
    } catch (err) {
      setCommentBanner(err?.message || 'Could not post comment (create at least 1 Jira ticket first).');
    } finally {
      setPostingComment(false);
    }
  };

  const handleApproveAndExecute = async () => {
    setExecutingPlan(true);
    setError('');
    try {
      const res = await invoke('executePathToGoPlan', {
        planId: data?.planId,
        actionIds: selectedActionIds,
        approved: true,
        projectKey: data?.selectedProject?.key || projectKey,
        versionName,
      });
      setExecutionResult(res);
      setSelectedActionIds([]);
      if (res?.updatedEvaluation) {
        setData(res.updatedEvaluation);
      }
    } catch (err) {
      setError(err?.message || 'Failed to execute remediation actions.');
    } finally {
      setExecutingPlan(false);
    }
  };

  const handleLoadDemoData = async () => {
    const selectedKey = data?.selectedProject?.key || projectKey;
    if (!selectedKey) return;
    setDemoBusy('load');
    setDemoOutcome(null);
    try {
      const result = await invoke('loadShipGuardDemoData', { projectKey: selectedKey });
      const createdCount = result.issues.filter((item) => item.created).length;
      const reusedCount = result.issues.filter((item) => item.key && !item.created).length;
      setDemoOutcome({
        appearance: result.warnings.length ? 'warning' : 'success',
        title: result.warnings.length ? 'Demo data loaded with notes' : 'Demo data ready',
        details: [
          `${createdCount} new issue${createdCount === 1 ? '' : 's'} created; ${reusedCount} existing issue${reusedCount === 1 ? '' : 's'} reused.`,
          ...(result.releases || []).map((release) => `${release.key}: ${release.versionName} (${release.issues.length} issue${release.issues.length === 1 ? '' : 's'})`),
          ...result.warnings,
        ],
      });
      setDemoReleases(result.releases || []);
      setDemoScenario('');
      await loadGate({ projectKey: selectedKey, versionName: result.versionName, demoScenario: '' });
    } catch (err) {
      setDemoOutcome({ appearance: 'error', title: 'Could not load demo data', details: [err?.message || 'Check project permissions and try again.'] });
    } finally {
      setDemoBusy('');
    }
  };

  const handleRemoveDemoData = async () => {
    const selectedKey = data?.selectedProject?.key || projectKey;
    if (!selectedKey) return;
    setDemoBusy('remove');
    setDemoOutcome(null);
    try {
      const result = await invoke('removeShipGuardDemoData', { projectKey: selectedKey });
      setDemoOutcome({
        appearance: result.warnings.length ? 'warning' : 'success',
        title: result.warnings.length ? 'Demo data removed with notes' : 'Demo data removed',
        details: [
          `${result.removedIssues} demo issue${result.removedIssues === 1 ? '' : 's'} removed.`,
          result.versionRemoved ? 'Demo release version removed.' : 'Demo release version left in place when no managed version was found or other issues still use it.',
          result.pageRemoved ? 'Demo Confluence page removed.' : 'No managed Confluence demo page needed removal.',
          ...result.warnings,
        ],
      });
      setSampleHistory(null);
      setDemoReleases([]);
      await loadGate({ projectKey: selectedKey, versionName: '', demoScenario: '' });
    } catch (err) {
      setDemoOutcome({ appearance: 'error', title: 'Could not remove demo data', details: [err?.message || 'Check project permissions and try again.'] });
    } finally {
      setDemoBusy('');
    }
  };

  const handleLoadSampleHistory = async () => {
    setHistoryLoading(true);
    try {
      const result = await invoke('getSampleReleaseHistory');
      setSampleHistory(result);
    } catch (err) {
      setDemoOutcome({ appearance: 'error', title: 'Could not load sample history', details: [err?.message || 'Try again.'] });
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleCopySummary = async () => {
    const summary = formatReleaseSummary(data);
    setSummaryMessage(summary);
    try {
      await navigator.clipboard.writeText(summary);
      setSummaryMessage('Release summary copied.');
    } catch (_) {
      setSummaryMessage('Copy is unavailable here; select and copy the summary below.');
    }
  };

  const report = data?.report;
  const pathToGo = report?.pathToGo;
  const remediationPlan = data?.remediationPlan || [];
  const unchangedScore = Boolean(
    executionResult &&
    executionResult.beforeScore === executionResult.afterScore
  );
  const projects = data?.projects || [];
  const versions = data?.versions || [];

  const projectOptions = projects.map((p) => ({
    label: `${p.key} — ${p.name}`,
    value: p.key,
  }));
  const selectedProjectOption =
    projectOptions.find((o) => o.value === (data?.selectedProject?.key || projectKey)) || null;

  const versionOptions = [
    ...versions.map((v) => ({
      label: `${v.name}${v.released ? ' (Released)' : ' (Unreleased)'}`,
      value: v.name,
    })),
    {
      label: 'All Project Issues (No fixVersion filter)',
      value: ALL_ISSUES_VALUE,
    },
  ];
  const selectedVersionOption =
    versionName === ALL_ISSUES_VALUE
      ? versionOptions.find((o) => o.value === ALL_ISSUES_VALUE)
      : versionOptions.find((o) => o.value === (data?.selectedVersion?.name || versionName)) ||
        versionOptions.find((o) => o.value === ALL_ISSUES_VALUE);

  const hasNoProjects = !loading && !demoScenario && data && projects.length === 0;
  const hasNoVersions = !loading && !demoScenario && data?.selectedProject && versions.length === 0;
  const hasNoUnreleasedVersions = !loading && !demoScenario && data?.selectedProject && versions.length > 0 && !versions.some((item) => !item.released);
  const isZeroIssues =
    !loading &&
    !demoScenario &&
    data?.selectedProject &&
    (data?.mode === 'live-empty' || (Array.isArray(data?.issues) && data.issues.length === 0));
  const isDemoReleaseSelected = String(data?.selectedVersion?.name || '').startsWith('ShipGuard Demo — ');
  const isFirstRun = (hasNoVersions || hasNoUnreleasedVersions || isZeroIssues) && !isDemoReleaseSelected;

  return (
    <Box padding="space.300">
      <Stack space="space.250">
        <Inline spread="space-between" alignBlock="center">
          <Stack space="space.050">
            <Heading as="h1">ShipGuard — Release readiness</Heading>
            <Text>
              Check Jira release issues and Confluence release documents before shipping.
            </Text>
          </Stack>
          <Button appearance="primary" onClick={() => loadGate()} isDisabled={loading}>
            Re-Evaluate Gate
          </Button>
        </Inline>

        <Stack space="space.050">
          <Text><Strong>Data Source:</Strong></Text>
          <ButtonGroup>
            <Button
              appearance={!demoScenario ? 'primary' : 'default'}
              onClick={() => handleModeSwitch('')}
            >
              Live Jira + Confluence
            </Button>
            <Button
              appearance={demoScenario === 'no-go' ? 'danger' : 'default'}
              onClick={() => handleModeSwitch('no-go')}
            >
              Demo preset: NO-GO
            </Button>
            <Button
              appearance={demoScenario === 'caution' ? 'warning' : 'default'}
              onClick={() => handleModeSwitch('caution')}
            >
              Demo preset: CAUTION
            </Button>
            <Button
              appearance={demoScenario === 'go' ? 'primary' : 'default'}
              onClick={() => handleModeSwitch('go')}
            >
              Demo preset: GO
            </Button>
          </ButtonGroup>
        </Stack>

        {!demoScenario && projects.length > 0 && (
          <Inline space="space.300" alignBlock="end" shouldWrap>
            <Stack space="space.050">
              <Text><Strong>Jira Project</Strong></Text>
              <Select
                options={projectOptions}
                value={selectedProjectOption}
                placeholder="Select a project..."
                isDisabled={loading}
                onChange={(opt) => {
                  if (!opt?.value) return;
                  setProjectKey(opt.value);
                  setVersionName('');
                  loadGate({ projectKey: opt.value, versionName: '', demoScenario: '' });
                }}
              />
            </Stack>

            <Stack space="space.050">
              <Text><Strong>Release Version (fixVersion)</Strong></Text>
              <Select
                options={versionOptions}
                value={selectedVersionOption}
                placeholder="Select a release version..."
                isDisabled={loading}
                onChange={(opt) => {
                  if (!opt?.value) return;
                  setVersionName(opt.value);
                  loadGate({
                    projectKey: data?.selectedProject?.key || projectKey,
                    versionName: opt.value,
                    demoScenario: '',
                  });
                }}
              />
            </Stack>
          </Inline>
        )}

        {loading && (
          <Inline space="space.150" alignBlock="center">
            <Spinner />
            <Text>Evaluating Jira release issues and Confluence release documentation...</Text>
          </Inline>
        )}

        {!demoScenario && data?.selectedProject && (
          <SectionMessage appearance="information" title={isFirstRun ? 'Get release-ready in 3 steps' : 'Demo tools'}>
            <Stack space="space.150">
              <Text>
                Load sample Jira issues and a release version into {data.selectedProject.key}. ShipGuard marks the records it creates so you can remove them later. Confluence sample content is added when the product and your permissions are available.
              </Text>
              {isFirstRun && (
                <Stack space="space.050">
                  <Text><Strong>1. Load demo data</Strong></Text>
                  <Text>2. Review the score and evidence</Text>
                  <Text>3. Approve Path to GO fixes</Text>
                  <Button appearance="primary" onClick={handleLoadDemoData} isDisabled={loading || Boolean(demoBusy)}>
                    {demoBusy === 'load' ? 'Loading demo data...' : 'Load demo data'}
                  </Button>
                </Stack>
              )}
              <Inline space="space.100" shouldWrap>
                {!isFirstRun && (
                  <Button
                    appearance="primary"
                    onClick={handleLoadDemoData}
                    isDisabled={loading || Boolean(demoBusy)}
                  >
                    {demoBusy === 'load' ? 'Loading demo data...' : 'Load demo data'}
                  </Button>
                )}
                <Button
                  appearance="subtle"
                  onClick={handleRemoveDemoData}
                  isDisabled={loading || Boolean(demoBusy)}
                >
                  {demoBusy === 'remove' ? 'Removing demo data...' : 'Remove demo data'}
                </Button>
                <Button
                  appearance="subtle"
                  onClick={handleLoadSampleHistory}
                  isDisabled={historyLoading}
                >
                  {historyLoading ? 'Loading sample history...' : sampleHistory ? 'Refresh sample history' : 'Load sample release history'}
                </Button>
              </Inline>
              {demoReleases.length > 0 && (
                <Stack space="space.050">
                  <Text><Strong>Compare the three demo releases:</Strong></Text>
                  <ButtonGroup>
                    {demoReleases.map((release) => (
                      <Button key={release.key} appearance="subtle" isDisabled={loading}
                        onClick={() => loadGate({ projectKey: data.selectedProject.key, versionName: release.versionName, demoScenario: '' })}>
                        {release.key === 'almost-ready' ? 'Almost Ready' : release.key === 'blocked' ? 'Blocked' : 'Ready to Go'}
                      </Button>
                    ))}
                  </ButtonGroup>
                </Stack>
              )}
              {demoOutcome && (
                <SectionMessage appearance={demoOutcome.appearance} title={demoOutcome.title}>
                  <Stack space="space.050">
                    {demoOutcome.details.map((detail, index) => <Text key={`demo-outcome-${index}`}>{detail}</Text>)}
                  </Stack>
                </SectionMessage>
              )}
              {sampleHistory && (
                <Box padding="space.150" backgroundColor="color.background.neutral.subtle">
                  <Stack space="space.100">
                    <Text><Strong>Example history: 3 sample releases</Strong></Text>
                    <Text>Example data only, not a prediction. Scores use the same engine as a live release.</Text>
                    {sampleHistory.map((release) => (
                      <Inline key={release.versionName} spread="space-between" alignBlock="center">
                        <Text>{release.versionName} · {release.issueCount} sample issues</Text>
                        <Inline space="space.100" alignBlock="center">
                          <Lozenge appearance={lozengeAppearance(release.verdict)} isBold>{release.verdict}</Lozenge>
                          <Text>{release.score}/100</Text>
                        </Inline>
                      </Inline>
                    ))}
                  </Stack>
                </Box>
              )}
            </Stack>
          </SectionMessage>
        )}

        {error && (
          <SectionMessage appearance="error" title="Evaluation Error">
            <Text>{error}</Text>
          </SectionMessage>
        )}

        {hasNoProjects && (
          <SectionMessage appearance="information" title="No Jira Projects Found">
            <Text>
              ShipGuard could not find any accessible Jira projects on this site. Create a Jira
              project or switch to a Simulate preset above to preview release scoring.
            </Text>
          </SectionMessage>
        )}

        {hasNoVersions && !isZeroIssues && (
          <SectionMessage
            appearance="information"
            title={`No Release Versions (fixVersion) in ${data.selectedProject.key}`}
          >
            <Text>
              Evaluating all issues in {data.selectedProject.key}. To scope readiness to a specific
              release, create a version in Jira (Project Settings → Releases) and assign it to your
              tickets’ fixVersion field.
            </Text>
          </SectionMessage>
        )}

        {isZeroIssues && (
          <SectionMessage
            appearance="information"
            title={
              data?.selectedVersion?.name
                ? `0 Issues Found in Release "${data.selectedVersion.name}"`
                : `0 Issues Found in Project ${data.selectedProject.key}`
            }
          >
            <Stack space="space.150">
              <Text>
                {data?.selectedVersion?.name
                  ? `No Jira tickets are assigned to fixVersion "${data.selectedVersion.name}" in ${data.selectedProject.key} yet.`
                  : `No Jira tickets exist in ${data.selectedProject.key} yet. Create a ticket or use a Simulate preset above to preview scoring.`}
              </Text>
              {data?.selectedVersion?.name && (
                <Inline>
                  <Button
                    appearance="primary"
                    onClick={() => {
                      setVersionName(ALL_ISSUES_VALUE);
                      loadGate({
                        projectKey: data.selectedProject.key,
                        versionName: ALL_ISSUES_VALUE,
                        demoScenario: '',
                      });
                    }}
                  >
                    Evaluate All Issues in {data.selectedProject.key}
                  </Button>
                </Inline>
              )}
            </Stack>
          </SectionMessage>
        )}

        {!loading && data?.issuesHasMore && (
          <SectionMessage appearance="warning" title="Large Release Scope (500+ Issues)">
            <Text>
              Showing readiness based on the first 500 matching Jira issues (sorted by highest
              priority first).
            </Text>
          </SectionMessage>
        )}

        {!loading && report && !isZeroIssues && (
          <Stack space="space.250">
            <SectionMessage
              appearance={verdictAppearance(report.verdict)}
              title={`${report.verdictLabel} — Ship Confidence Score: ${report.score} / 100`}
            >
              <Stack space="space.150">
                <Inline space="space.200" alignBlock="center" shouldWrap>
                  <Lozenge appearance={lozengeAppearance(report.verdict)} isBold>
                    {report.verdict} ({report.score}/100)
                  </Lozenge>
                  <Text>
                    <Strong>Scope:</Strong> {data.selectedProject?.key || 'Project'}{' '}
                    {data.selectedVersion?.name
                      ? `• ${data.selectedVersion.name}`
                      : '• All Project Issues'}
                  </Text>
                  <Text>
                    <Strong>Issues Done:</Strong> {report.metrics.doneIssues}/{report.metrics.totalIssues}
                  </Text>
                  <Text>
                    <Strong>Blocker-priority issues:</Strong> {report.metrics.blockerCount}
                  </Text>
                  <Text>
                    <Strong>High Priority:</Strong> {report.metrics.highCount}
                  </Text>
                </Inline>

                <Inline space="space.200" alignBlock="center">
                  <Lozenge appearance={!report.metrics.confluenceVerified ? 'inprogress' : report.metrics.hasReleaseNotes ? 'success' : 'removed'}>
                    {!report.metrics.confluenceVerified ? 'Release Notes: Could not verify' : report.metrics.hasReleaseNotes ? 'Release Notes: OK' : 'Release Notes: Missing'}
                  </Lozenge>
                  <Lozenge appearance={!report.metrics.confluenceVerified ? 'inprogress' : report.metrics.hasRollbackPlan ? 'success' : 'removed'}>
                    {!report.metrics.confluenceVerified ? 'Rollback Plan: Could not verify' : report.metrics.hasRollbackPlan ? 'Rollback Plan: OK' : 'Rollback Plan: Missing'}
                  </Lozenge>
                  <Lozenge appearance={!report.metrics.confluenceVerified ? 'inprogress' : report.metrics.hasQaSignoff ? 'success' : 'removed'}>
                    {!report.metrics.confluenceVerified ? 'QA Sign-off: Could not verify' : report.metrics.hasQaSignoff ? 'QA Sign-off: OK' : 'QA Sign-off: Pending'}
                  </Lozenge>
                  {!demoScenario && data.issues?.length > 0 && (
                    <Button
                      appearance="subtle"
                      onClick={handlePostComment}
                      isDisabled={postingComment}
                    >
                      {postingComment ? 'Posting...' : 'Post Gate Report to Jira'}
                    </Button>
                  )}
                </Inline>

                {commentBanner && <Text><Strong>{commentBanner}</Strong></Text>}
                <Button appearance="subtle" onClick={handleCopySummary}>Copy summary</Button>
                {summaryMessage && (
                  <Box padding="space.100" backgroundColor="color.background.neutral.subtle">
                    <Stack space="space.050">
                      <Text>{summaryMessage === 'Release summary copied.' ? 'Release summary copied.' : summaryMessage.startsWith('Copy is unavailable') ? summaryMessage : ''}</Text>
                      {formatReleaseSummary(data).split('\n').map((line, index) => <Text key={`summary-line-${index}`}>{line}</Text>)}
                    </Stack>
                  </Box>
                )}
              </Stack>
            </SectionMessage>

            {pathToGo && (
              <Stack space="space.150">
                <Heading as="h2">Path to GO (Target: ≥ {pathToGo.targetScore}/100)</Heading>

                {pathToGo.alreadyGo ? (
                  <SectionMessage appearance="success" title="Already at GO — Ready to Ship">
                    <Text>
                      Current score ({pathToGo.currentScore}/100) meets the GO threshold (≥{' '}
                      {pathToGo.targetScore}). No blocking fixes are required.
                    </Text>
                  </SectionMessage>
                ) : (
                  <SectionMessage
                    appearance={pathToGo.teamReachable ? 'information' : 'warning'}
                    title={
                      pathToGo.teamReachable
                        ? `ShipGuard can add +${pathToGo.shipGuardPoints} now; your team can add +${pathToGo.teamPoints} more to reach ${pathToGo.teamScore} (GO).`
                        : `GO is not reachable even after the listed team fixes — best possible score: ${pathToGo.teamScore}/100`
                    }
                  >
                    <Stack space="space.150">
                      <Text>
                        {pathToGo.teamReachable
                          ? `Current score: ${pathToGo.currentScore}/100. The first amount reflects actions ShipGuard can execute; the second reflects team fixes scored by the same engine.`
                          : `Current score: ${pathToGo.currentScore}/100. Even completing every listed human fix would leave the score below the GO target of ${pathToGo.targetScore}.`}
                      </Text>

                      <Heading as="h3">ShipGuard can do now (+{pathToGo.shipGuardPoints} points)</Heading>

                      {pathToGo.steps.map((step, index) => (
                        <Box
                          key={step.ruleId}
                          padding="space.150"
                          backgroundColor="color.background.neutral.subtle"
                        >
                          <Stack space="space.075">
                            <Inline spread="space-between" alignBlock="center">
                              <Inline space="space.100" alignBlock="center">
                                <Lozenge appearance="success" isBold>
                                  +{step.pointsRecovered} pts
                                </Lozenge>
                                <Text>
                                  <Strong>
                                    {index + 1}. {step.title}
                                  </Strong>
                                </Text>
                              </Inline>
                              <Lozenge appearance={step.scoreAfterFix >= pathToGo.targetScore ? 'success' : 'moved'}>
                                Score after: {step.scoreAfterFix}/100
                              </Lozenge>
                            </Inline>
                            <Text><Strong>Action:</Strong> {step.remediation}</Text>
                          </Stack>
                        </Box>
                      ))}

                      {!demoScenario && (
                        <Box padding="space.150" backgroundColor="color.background.neutral">
                          <Stack space="space.100">
                            <Text>
                              <Strong>
                                Review and select automatable actions ({remediationPlan.length} available):
                              </Strong>
                            </Text>
                            {remediationPlan.length === 0 && <Text>There are no automatic actions available for this release right now.</Text>}
                            {remediationPlan.map((act) => (
                              <Stack key={act.id} space="space.050">
                                <Checkbox
                                  label={`${act.label}${act.scoreChanging ? ` (+${act.pointsRecovered} score points if successful)` : ' (no immediate score change)'}`}
                                  isChecked={selectedActionIds.includes(act.id)}
                                  isDisabled={executingPlan || !data?.planId || act.disabled === true}
                                  onChange={(event) => {
                                    const checked = Boolean(event?.target?.checked);
                                    setSelectedActionIds((current) => checked
                                      ? [...new Set([...current, act.id])]
                                      : current.filter((id) => id !== act.id));
                                  }}
                                />
                                <Text><Strong>{act.type.toUpperCase()}:</Strong> {act.detail}</Text>
                              </Stack>
                            ))}
                            <Inline space="space.150" alignBlock="center">
                              <Button
                                appearance="primary"
                                onClick={handleApproveAndExecute}
                                isDisabled={executingPlan || !data?.planId || selectedActionIds.length === 0}
                              >
                                {executingPlan
                                  ? 'Executing Approved Actions...'
                                  : `Approve & Execute Selected (${selectedActionIds.length})`}
                              </Button>
                              {executingPlan && <Spinner size="small" />}
                            </Inline>
                          </Stack>
                        </Box>
                      )}

                      <Heading as="h3">Your team must do (+{pathToGo.teamPoints} points)</Heading>
                      {pathToGo.teamSteps.length > 0 ? (
                        pathToGo.teamSteps.map((step) => (
                          <Box key={step.ruleId} padding="space.150" backgroundColor="color.background.neutral.subtle">
                            <Stack space="space.075">
                              <Inline spread="space-between" alignBlock="center">
                                <Text><Strong>{step.title}</Strong></Text>
                                <Lozenge appearance="moved" isBold>+{step.pointsRecovered} pts</Lozenge>
                              </Inline>
                              <Text><Strong>Team action:</Strong> {step.remediation}</Text>
                              {step.evidence.length > 0 && (
                                <Inline space="space.100" shouldWrap>
                                  {step.evidence.map((ev, index) => ev.url ? (
                                    <Link key={`${step.ruleId}-team-${index}`} href={ev.url} openNewTab>
                                      {ev.label} ({ev.detail})
                                    </Link>
                                  ) : (
                                    <Text key={`${step.ruleId}-team-${index}`}>{ev.label} ({ev.detail})</Text>
                                  ))}
                                </Inline>
                              )}
                            </Stack>
                          </Box>
                        ))
                      ) : (
                        <Text>No additional team fixes are needed to reach GO.</Text>
                      )}
                    </Stack>
                  </SectionMessage>
                )}

                {executionResult?.summary && (
                  <SectionMessage
                    appearance={unchangedScore ? 'information' : executionResult.summary.failed === 0 ? 'success' : 'warning'}
                    title={unchangedScore
                      ? formatExecutionScoreSummary(executionResult.beforeScore, executionResult.afterScore, pathToGo.targetScore)
                      : `Actions complete: ${executionResult.summary.succeeded}/${executionResult.summary.total} succeeded (Score: ${executionResult.beforeScore} → ${executionResult.afterScore}/100)`}
                  >
                    <Stack space="space.075">
                      {(() => {
                        const delta = calculateScoreDelta(executionResult.beforeScore, executionResult.afterScore);
                        return <Text><Strong>Before → After:</Strong> {delta.beforeScore} ({executionResult.beforeVerdict}) → {delta.afterScore} ({executionResult.afterVerdict}), {delta.delta >= 0 ? '+' : ''}{delta.delta} pts</Text>;
                      })()}
                      <Text><Strong>Actions executed:</Strong> {executionResult.summary.succeeded}/{executionResult.summary.total}</Text>
                      {executionResult.summary.results.map((r) => (
                        <Text key={r.id}>
                          {r.ok ? '✓' : '✗'} {r.message}
                        </Text>
                      ))}
                      {(executionResult.updatedEvaluation?.report?.pathToGo?.teamSteps || []).length > 0 && (
                        <Text><Strong>Remaining team work:</Strong> {executionResult.updatedEvaluation.report.pathToGo.teamSteps.map((step) => step.title).join('; ')}</Text>
                      )}
                    </Stack>
                  </SectionMessage>
                )}
              </Stack>
            )}

            <Heading as="h2">
              Why This Score? ({report.deductions.length} Active Risk Deduction{report.deductions.length === 1 ? '' : 's'})
            </Heading>

            {report.deductions.length === 0 ? (
              <SectionMessage appearance="success" title="Zero Score Deductions">
                <Text>
                  Every Jira scope check and Confluence release governance requirement is satisfied.
                </Text>
              </SectionMessage>
            ) : (
              <Stack space="space.150">
                {report.deductions.map((item) => (
                  <Box
                    key={item.ruleId}
                    padding="space.200"
                    backgroundColor="color.background.neutral.subtle"
                  >
                    <Stack space="space.100">
                      <Inline spread="space-between" alignBlock="center">
                        <Inline space="space.100" alignBlock="center">
                          <Lozenge appearance="removed" isBold>
                            -{item.pointsDeducted} pts
                          </Lozenge>
                          <Text><Strong>{item.title}</Strong></Text>
                        </Inline>
                        <Badge appearance="important">{item.category.toUpperCase()}</Badge>
                      </Inline>

                      <Text>{item.reason}</Text>
                      <Text><Strong>Fix:</Strong> {item.remediation}</Text>

                      <Stack space="space.050">
                        <Text><Strong>Evidence:</Strong></Text>
                        <Inline space="space.150" shouldWrap>
                          {item.evidence.map((ev, idx) =>
                            ev.url ? (
                              <Link key={`${item.ruleId}-${idx}`} href={ev.url} openNewTab>
                                {ev.label} ({ev.detail})
                              </Link>
                            ) : (
                              <Text key={`${item.ruleId}-${idx}`}>
                                {ev.label} ({ev.detail})
                              </Text>
                            )
                          )}
                        </Inline>
                      </Stack>
                    </Stack>
                  </Box>
                ))}
              </Stack>
            )}

            {report.unverifiedChecks?.length > 0 && (
              <SectionMessage appearance="information" title="Confluence checks could not be verified">
                <Text>These checks were not included in the score because Confluence is unavailable or verification failed.</Text>
              </SectionMessage>
            )}

            <Heading as="h2">Passed Readiness Checks ({report.passedChecks.length})</Heading>
            <Inline space="space.100" shouldWrap>
              {report.passedChecks.map((check) => (
                <Lozenge key={check.ruleId} appearance="success">
                  ✓ {check.label}
                </Lozenge>
              ))}
            </Inline>
          </Stack>
        )}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
