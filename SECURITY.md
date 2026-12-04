# Security Policy

## Supported Versions

Only the current controlled release is supported for security fixes:

| Version | Supported |
| --- | --- |
| `v0.2.1` | Yes |
| `< v0.2.1` | No (superseded by `v0.2.1`) |

---

## Reporting a Vulnerability

Please report suspected security vulnerabilities **privately** using GitHub Security Advisories:

- **GitHub Security Advisories**: https://github.com/cgupta21/coherence/security/advisories/new

Do **not** open public GitHub issues, pull requests, or discussions for unpatched security vulnerabilities.

When submitting a report, please include:
- A clear description of the issue and affected component or route.
- Steps to reproduce using an isolated local setup or synthetic test accounts.
- Potential security impact (for example: authentication bypass, cross-tenant data access, CSP bypass, or privilege escalation).

No specific response SLA, SLA-backed triage timeline, or bug bounty program is offered at this stage. Reports are reviewed on a best-effort basis by the repository owner.

---

## Responsible Disclosure & Safe Testing Scope

To protect users and hosted infrastructure, security research and testing must follow these boundaries:

- **Use isolated or synthetic environments**: Prefer testing against a local instance (`server/` with embedded PGlite or a local PostgreSQL instance, and `client/`). If testing against a hosted environment, use only synthetic accounts you created yourself.
- **No unauthorized data access**: Never access, modify, or exfiltrate another user's documents, chat messages, media, session cookies, or account metadata.
- **No service disruption**: Do not perform denial-of-service attacks, automated credential stuffing, volumetric rate-limit flooding, or resource exhaustion against hosted deployments.
- **No social engineering or third-party targeting**: Do not target repository maintainers, hosting providers, or third-party OAuth providers.
- **Allow remediation before disclosure**: Give the repository owner reasonable time to investigate and address confirmed vulnerabilities before any public disclosure.

---

## Account Deletion & Data Retention Boundaries

- **Permanent account deletion**: Authenticated users (email/password, Google, and GitHub) can permanently delete their account and owned documents (including shared documents) from **Profile → Danger Zone** by typing `DELETE`. On submit, the client requests a two-minute, single-use, session-bound challenge (`POST /api/me/delete-account/challenge`, expiring in two minutes or on session expiry/backend restart) and sends it with the confirmation (`POST /api/me/delete-account`). Active WebSocket sessions are closed and the initiating browser attempts to clear that account's IndexedDB offline data.
- **Session-only authorization trade-off**: Because account deletion does not require re-entering a password or repeating an OAuth login, anyone with control of an active session (such as an unattended signed-in browser or stolen session cookie) can request a fresh challenge and delete the account. The single-use challenge prevents replay of a prior confirmation and does not provide additional identity verification beyond the active session.
- **Data retention limitations**: Other devices' previously cached offline copies, exported files, hosting/service logs, and database backups follow their own retention or cleanup processes and are not remotely erased. Shared edits entered by other collaborators may remain in their copies. Self-service password reset is not available.
