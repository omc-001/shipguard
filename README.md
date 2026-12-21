# ShipGuard — Release Gate

[Install ShipGuard on Jira & Confluence](https://developer.atlassian.com/console/install/8655452a-b5df-425d-90ef-c3db3889bad3?signature=AYABeANs%2Bjy7xACTMzkmj3hyg10AAAADAAdhd3Mta21zAEthcm46YXdzOmttczpwcy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBwBpMqjdQTprSv9czNf7RmgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDMYHcQq6IgJGd3x4qAIBEIA7An5hhNsV0Vml1kQJ09g1Boyn96K9FUNGLUrXcKkvyPHE1MsEa2AkIP5feovwa3kqHI0ovuIpqmKS1AQAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEz2tgnViaNQ9p77KBk%2BsBNAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMDe90hy48Wa5dvYqtAgEQgDsp5nooMJBu8zPRUXi09swL7jBvZdEhR%2Bz0iSOKEmSjsM9bPRJ3vkMv1kmslP%2BT%2BvAEW%2FrICsBKB7TASAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQxnCkdwfR8EwTdGPy62vyYAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzGE3YxQqznv%2BjTdl8CARCAO4Df3RChdg8KEIsR4aOKmlXAE5DQa44%2FTI1inXgiw4fnFe52lXUvVuzIqoHYXdNMr3g60Yk3Y9Qidv9NAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKkOgR6diTYOYdFDv8LOE2D%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKlopiOoXr6ko4IxegWHEeGRQ8dR3PYhpu8M7wkJMiCr1dKcUidDIqDwXRUAiiPPRb8HMNw3lSvd%2BdyYkfvKqRRyKM%3D&product=confluence&product=jira)

## What ShipGuard does

ShipGuard is a Jira release-readiness gate. It evaluates issues assigned to a Jira `fixVersion` and checks matching Confluence release documentation. A deterministic scoring engine produces a score from 0 to 100, a **GO**, **CAUTION**, or **NO-GO** verdict, and deductions with linked issue or documentation evidence and suggested remediation.

The default verdict thresholds are GO at 80 or above, CAUTION from 55 through 79, and NO-GO below 55. Open unassigned issues can be assigned through a proposed Path to GO plan. Other issues that require product, engineering, or QA judgment remain in **Your team must do**. ShipGuard’s comments and follow-up subtasks do not themselves recover score.

When Confluence is unavailable, not permitted, or cannot be verified, the Confluence checks are shown as **could not verify** and add zero penalty. A genuinely missing document is scored only after a successful Confluence check.

## Five-minute judge quickstart

Have the app installed and the Forge MCP connection configured before starting the five-minute walkthrough.

1. Install ShipGuard using the link above. Open **ShipGuard Release Gate** from Jira’s Apps navigation. If prompted, choose a Jira project you can access.
2. Click **Load demo data** once. ShipGuard creates or reuses its three demo release fixtures in the selected project. If a demo result includes warnings, review them before continuing.
3. Click **Almost Ready**, **Blocked**, and **Ready to Go** to inspect each release score and its evidence. On a freshly created fixture, **Almost Ready** starts below GO and re-scores at **85 (GO)** after owner assignment. If the loader reuses existing demo issues, the live score reflects their current Jira fields.
4. In **Almost Ready**, review **ShipGuard can do now** and **Your team must do**. Select the offered owner-assignment checkbox, click **Approve & Execute Selected**, and review the result and **Before → After** score card. Only selected actions from the stored plan are executed.
5. Open a Jira issue in the release and inspect the **ShipGuard Readiness** Issue Panel. It evaluates the issue’s own `fixVersion` when present and shows the release score and the issue’s net score impact. **Open Full Gate** returns to the Release Gate.
6. In **Ask Rovo**, open **ShipGuard Release Gatekeeper**. Ask it to evaluate the project and release. Then ask it to propose a Path to GO plan, review the plan ID and action IDs, explicitly confirm the action IDs, and let it apply that stored plan. The app requires the stored plan, current user/site/project/version identity, selected action IDs, `approved=true`, and `CONFIRM`; plans expire after 30 minutes.
7. In VS Code, select the preconfigured ShipGuard Forge MCP connection and call `path-to-go-preview` with the selected Jira project key and `ShipGuard Demo — Almost Ready` as `versionName`. Also try the read-only `check-release-readiness` and `my-release-blockers` tools. MCP tools do not execute remediation actions. See [skill.md](skill.md) at the repository root for third-party AI agent instructions.
8. Optionally click **Remove demo data**. Removal uses only exact IDs recorded by ShipGuard when it created records. Reused or older records that were never recorded are not automatically adopted for deletion. A Jira demo version is left in place while issues still reference it.

## Architecture

- **Jira global page and Issue Panel:** Forge UI Kit screens call Forge resolvers. The Release Gate selects a project/release, shows score evidence, proposes actions, gathers checkbox approval, and re-scores after execution. The Issue Panel scopes its evaluation to the selected issue’s own `fixVersion` when available.
- **Jira and Confluence services:** Product REST requests use the invoking user’s Forge authorization. Jira issues and version data drive the score. Confluence content is searched and inspected for release notes, rollback, and QA sign-off indicators.
- **Scoring and Path to GO:** A pure score engine applies configured deductions and the 80/55 verdict thresholds. The path preview separates score-changing automation from human fixes and predicts score with the same scoring rules.
- **Forge Key-Value Storage:** `@forge/kvs` stores 30-minute remediation plans and installation/site/project-scoped demo provenance. A removal request deletes only recorded demo IDs; records skipped or reused during loading are not automatically tracked as newly created.
- **Rovo Agent:** The agent evaluates, proposes a stored plan, then applies only explicitly confirmed action IDs from that plan. It uses `asUser` product requests and rejects expired, mismatched, repeated, or unknown actions.
- **Forge MCP module:** `rovo:mcp` exposes `check-release-readiness`, `my-release-blockers`, and `path-to-go-preview`. These are read-only; Jira searches paginate with `nextPageToken` and a safe upper bound.

**Confirmation boundary:** Confirmation is a stored-plan protocol enforced by the app: apply requires the stored plan ID, selected action IDs, and explicit confirmation fields. It is not a human-identity check and does not independently prove who supplied those confirmation values.

## OAuth scopes

This table mirrors `permissions.scopes` in `manifest.yml`.

| Scope | Used for |
| --- | --- |
| `read:jira-work` | Read Jira projects, versions, priorities, issues, and issue details for evaluation and evidence. |
| `write:jira-work` | User-approved Jira assignment, comments, and follow-up issues; create and remove managed demo issues. |
| `read:jira-user` | Read Jira user profiles for current-user and reporter-based assignment suggestions. |
| `read:confluence-content.all` | Read matching Confluence page bodies to check documentation indicators. |
| `read:confluence-content.summary` | Read content summaries returned while searching for release documentation. |
| `search:confluence` | Search Confluence for release documentation. |
| `manage:jira-project` | Create demo release versions; Jira still enforces the acting user’s project administration permission. |
| `read:space:confluence` | Find accessible Confluence spaces for demo content. |
| `read:page:confluence` | Search, inspect, and verify managed Confluence pages. |
| `write:page:confluence` | Create demo documentation and an editable rollback draft. |
| `delete:page:confluence` | Remove a Confluence demo page only when its stored ID is supplied by the removal flow. |
| `storage:app` | Store temporary remediation plans and created-record provenance in Forge storage. |

## Local verification

Run `node --test` for the unit suite. Run `forge lint` from the app root to validate Forge manifest and module wiring.

