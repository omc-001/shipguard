# ShipGuard — Codegeist 2026 Submission Draft

> Draft for team review. Add the verified Forge sharing link, final screenshots/video, and any team-specific acknowledgements before submission. No contest results or user outcomes are claimed here.

## Inspiration

Release readiness is spread across issue trackers, release notes, rollback plans, and QA sign-off. A release dashboard can tell a team that risk exists, but it is more useful when it shows the evidence and separates safe automation from work that requires human judgment. ShipGuard was built around that gap: make the release decision explainable, then make the next safe step clear.

## What it does

ShipGuard evaluates Jira issues in a selected `fixVersion` and searches Confluence for release documentation. Its deterministic score runs from 0 to 100 and returns **GO**, **CAUTION**, or **NO-GO** with deductions and evidence. The default thresholds are GO at 80+, CAUTION from 55 to 79, and NO-GO below 55.

Path to GO splits remediation into **ShipGuard can do now** and **Your team must do**. The proposed owner-assignment action can address an unassigned-issue deduction; comments and follow-up subtasks do not promise score points. After explicitly approved actions run, ShipGuard re-scores and shows the before/after result. The Jira Issue Panel evaluates the ticket’s `fixVersion` when present and shows its net contribution to that release score. The Release Gate can also format a copyable summary.

Confluence is optional for scoring. If its checks cannot be verified, ShipGuard reports **could not verify** and applies no Confluence penalty. A verified search that finds no required content can result in a missing-document deduction.

The project includes three loadable demo releases: **Almost Ready**, **Blocked**, and **Ready to Go**. Demo loading is repeatable. Removal uses the exact Jira issue, version, and Confluence page IDs recorded when ShipGuard created them; reused records are not adopted for deletion. A version with attached issues is left in place.

## How we built it

The app is a Forge project using UI Kit for the Jira global page and issue panel. Backend resolvers call Jira and Confluence through Forge’s user-authorized product APIs. The score engine is a deterministic JavaScript module shared by the dashboard, issue panel, Rovo actions, and MCP preview.

The dashboard and Rovo agent share the remediation-plan storage and execution service. A plan is stored in `@forge/kvs` for 30 minutes and scoped to the Forge installation, product, account, site, project, and release version. The apply step accepts only selected action IDs from that stored proposal and checks explicit confirmation before executing them.

Created demo-record IDs are stored through Forge storage with site and project provenance. The removal path uses those IDs rather than searching for editable labels or titles and deleting matches.

The manifest exposes a Rovo agent and a `rovo:mcp` module. The MCP tools—`check-release-readiness`, `my-release-blockers`, and `path-to-go-preview`—are read-only. Jira JQL searches paginate with `nextPageToken` and stop at a safe page limit.

## Challenges we ran into

- **Keeping the score and the actions aligned.** A proposed assignment should recover only the points allowed by the score engine, while comments and follow-up tasks must not imply that the underlying risk has been resolved.
- **Making approval specific.** The Rovo and dashboard flows need to bind a user’s approval to the exact plan, release, and action IDs, then avoid duplicate writes if the same action is submitted again.
- **Handling partial product availability.** Confluence may not be installed or accessible to the current user. Treating a failed search as a missing page would misstate readiness, so unverified checks are excluded from scoring.
- **Cleaning up demo data safely.** A label or title can be edited or copied. Provenance recorded at creation time gives the removal flow a concrete set of IDs and avoids broad text-based deletion.

## Accomplishments we're proud of

- A visible path from a release score to linked evidence and a human-readable remediation split.
- A stored-plan confirmation flow that restricts execution to proposed action IDs and the same user and release context.
- A Jira-only fallback that preserves useful scoring when Confluence checks cannot be verified.
- Repeatable demo releases that can be removed by recorded creation IDs, while reused or still-referenced records are protected.
- A read-only MCP surface that exposes the release evaluation and Path to GO preview outside the Jira page.

## What we learned

We learned to treat scoring, action approval, and product writes as separate concerns. A clear score is not enough if the next action changes the score unpredictably; a useful automation flow must explain what it can change, require approval for writes, and evaluate the release again afterward. We also learned that an unavailable integration is different evidence from a verified missing document.

## What's next

Potential next steps include improving Confluence document-section matching, adding judge-facing installation and MCP client setup instructions after verifying the distribution flow, and gathering feedback on the score rules from release teams. These are future ideas; they are not included as current app features in this submission draft.

## Codegeist bonus categories used

- **Best Agents — Rovo/Assignable agents:** ShipGuard declares a Forge `rovo:agent` with evaluate, propose, and confirmed-apply actions. It turns release findings into a stored plan, then applies only the action IDs explicitly approved from that plan.
- **Best app with Atlassian MCP:** ShipGuard declares `rovo:mcp` with three read-only tools for release readiness, personally actionable blockers, and a Path to GO preview. They let an MCP client inspect the same Jira release context without performing writes.

Other release tools diagnose; ShipGuard proposes and applies approved fixes.

## Built With

`Atlassian Forge` · `Jira Cloud` · `Confluence Cloud` · `Forge UI Kit` · `Forge Resolvers` · `@forge/api` · `@forge/kvs` · `Rovo Agent` · `Rovo MCP` · `JavaScript` · `Node.js`
