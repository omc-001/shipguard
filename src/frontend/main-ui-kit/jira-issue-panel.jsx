import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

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

const IssuePanelApp = () => {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key;

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [posting, setPosting] = useState(false);
  const [postedMsg, setPostedMsg] = useState('');

  const loadData = async () => {
    if (!issueKey) return;
    setLoading(true);
    setError('');
    try {
      const res = await invoke('getIssueReadiness', { issueKey });
      setData(res);
    } catch {
      setError('Unable to load issue readiness. Check Jira access and try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [issueKey]);

  const handlePostComment = async () => {
    if (!issueKey) return;
    setPosting(true);
    setPostedMsg('');
    try {
      const res = await invoke('postIssueGateComment', { issueKey });
      setPostedMsg(`Posted Gate Report (${res.verdict} — ${res.score}/100) to ${issueKey}.`);
    } catch {
      setPostedMsg('Could not post the report. Check Jira access and try again.');
    } finally {
      setPosting(false);
    }
  };

  if (!issueKey) {
    return (
      <SectionMessage appearance="information" title="Open a Jira issue">
        <Text>ShipGuard readiness appears when an issue is selected.</Text>
      </SectionMessage>
    );
  }

  if (loading) {
    return (
      <Box padding="space.150">
        <Inline space="space.100" alignBlock="center">
          <Spinner />
          <Text>Checking ShipGuard release readiness...</Text>
        </Inline>
      </Box>
    );
  }

  if (error) {
    return (
      <SectionMessage appearance="error" title="ShipGuard Error">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }

  const { issue, issueContribution, release } = data;
  const report = release.report;

  return (
    <Box padding="space.150">
      <Stack space="space.150">
        <SectionMessage
          appearance={verdictAppearance(report.verdict)}
          title={`Release Gate: ${report.verdict} (${report.score}/100)`}
        >
          <Stack space="space.100">
            <Inline space="space.100" alignBlock="center">
              <Lozenge appearance={lozengeAppearance(report.verdict)} isBold>
                {report.verdictLabel}
              </Lozenge>
              <Text>
                <Strong>Scope:</Strong> {release.selectedProject?.key}{' '}
                {release.selectedVersion?.name ? `(${release.selectedVersion.name})` : ''}
              </Text>
            </Inline>

            {report.deductions.slice(0, 3).map((d) => (
              <Text key={d.ruleId}>
                • <Strong>-{d.pointsDeducted} pts:</Strong> {d.title}
              </Text>
            ))}
          </Stack>
        </SectionMessage>

        <SectionMessage appearance="information" title={`Release score contribution — ${issueContribution.versionName || 'selected release'}`}>
          <Stack space="space.050">
            <Text>{issueContribution.versionName
              ? `This ticket's fixVersion (${issueContribution.versionName}) is evaluated as its release scope.`
              : 'This ticket has no fixVersion; the selected project release scope is shown below.'}</Text>
            <Text>
              <Strong>Release:</Strong> {issueContribution.releaseScore}/100 ({issueContribution.releaseVerdict}); without {issue.key}, {issueContribution.scoreWithoutIssue}/100 ({issueContribution.verdictWithoutIssue}).
            </Text>
            <Text>
              <Strong>Net score impact:</Strong> {issueContribution.scoreImpact > 0 ? '+' : ''}{issueContribution.scoreImpact} points.
            </Text>
            <Text>Review the full release score and Path to GO in the Release Gate.</Text>
          </Stack>
        </SectionMessage>

        <Heading as="h4">Ticket Readiness ({issue.key})</Heading>
        {issue.isReady ? (
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance="success" isBold>READY FOR RELEASE</Lozenge>
            <Text>Zero ticket-level release risks detected.</Text>
          </Inline>
        ) : (
          <Stack space="space.075">
            {issue.risks.map((r, idx) => (
              <Inline key={idx} space="space.100" alignBlock="center">
                <Lozenge appearance={r.severity === 'critical' ? 'removed' : 'moved'}>
                  {r.severity.toUpperCase()}
                </Lozenge>
                <Text>{r.message}</Text>
              </Inline>
            ))}
          </Stack>
        )}

        <Inline space="space.150" alignBlock="center">
          <Button appearance="primary" onClick={handlePostComment} isDisabled={posting}>
            {posting ? 'Posting...' : 'Post Gate Report Comment'}
          </Button>
          <Button appearance="subtle" onClick={loadData}>
            Refresh
          </Button>
          {release.siteUrl && (
            <Link href={`${release.siteUrl}/jira/apps`} openNewTab>
              Open Full Gate
            </Link>
          )}
        </Inline>

        {postedMsg && <Text><Strong>{postedMsg}</Strong></Text>}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanelApp />
  </React.StrictMode>
);
