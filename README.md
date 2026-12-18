# ShipGuard

ShipGuard evaluates Jira release readiness using fixVersion issues and Confluence release documentation. The Jira global page and issue panel work independently of Rovo.

## OAuth scopes

| Scope | Why ShipGuard needs it |
| --- | --- |
| `read:jira-work` | Read projects, versions, issues, priorities, and issue details for release scoring. |
| `write:jira-work` | Post a report comment, execute user-approved Jira fixes, and create or remove ShipGuard demo issues. |
| `read:jira-user` | Resolve Jira user identity for user-requested assignment actions. |
| `read:confluence-content.all` | Read Confluence page bodies to check release notes, rollback plans, and QA sign-off. |
| `read:confluence-content.summary` | Read Confluence content summaries used during release-page search. |
| `search:confluence` | Search for release documentation by title and CQL. |
| `manage:jira-project` | Create a ShipGuard demo release version and remove that version with Jira's current version-removal operation. Jira still enforces the acting user's project administration permission. |
| `read:space:confluence` | Find an accessible Confluence space for the demo rollback page. |
| `read:page:confluence` | Find an existing demo page by title and verify its ShipGuard marker before reusing or removing it. |
| `write:page:confluence` | Create the ShipGuard demo rollback page. |
| `delete:page:confluence` | Remove only the ShipGuard-managed demo rollback page when the user removes demo data. |
| `storage:app` | Store each proposed Path to GO plan briefly on Forge so approval can execute only the selected actions from that plan. Plans expire after 30 minutes and are isolated by Forge per app installation and product. |

Product requests made from a user action use Forge `asUser` authentication so Jira and Confluence enforce the acting user's own access.
