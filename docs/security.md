# Security architecture and practices

This document describes Scrumboy’s **current** security architecture, controls, scanning, and operational assumptions as implemented in the repository. It is for operators evaluating a deployment, contributors reviewing security-sensitive code, and maintainers tracking defense-in-depth.

Vulnerability **disclosure** (how to report a bug privately) lives in the root `[SECURITY.md](../SECURITY.md)`.


| Field                    | Value                                      |
| ------------------------ | ------------------------------------------ |
| **Historical verification baseline** | Commit `92d3a9a921b72709a854bc93b065bbbefe78d235`, verified 2026-07-21 (documentation audit; preserved as history) |
| **Current branch state**   | Reviewed locally against the working branch; no branch-level CI results were available, so no CI qualification is claimed |


Security depends on correct deployment and configuration (HTTPS, secrets, IdP hardening, host access, backups). **No security document, badge, or clean scan guarantees the absence of vulnerabilities.** Scrumboy does not claim formal certification, an external penetration test, or compliance with a named regulatory framework unless separately evidenced outside this repository.

## Table of contents

- [Security model and boundaries](#security-model-and-boundaries)
  - [Trust boundaries](#trust-boundaries)
  - [What application controls do and do not cover](#what-application-controls-do-and-do-not-cover)
  - [Threat-model summary](#threat-model-summary)
- [Human authentication](#human-authentication)
- [Password handling](#password-handling)
- [Sessions and cookies](#sessions-and-cookies)
- [Two-factor authentication and encryption](#two-factor-authentication-and-encryption)
- [Authorization and permissions](#authorization-and-permissions)
- [OIDC and external identity providers](#oidc-and-external-identity-providers)
- [OAuth for MCP clients](#oauth-for-mcp-clients)
- [API, MCP, and transport protections](#api-mcp-and-transport-protections)
- [Data at rest and persistence](#data-at-rest-and-persistence)
- [Audit trail](#audit-trail)
- [Outbound integrations and external data flow](#outbound-integrations-and-external-data-flow)
  - [Web Push](#web-push)
  - [SMTP](#smtp)
  - [Webhooks](#webhooks)
- [Security scanning and dependency monitoring](#security-scanning-and-dependency-monitoring)
  - [Interpreting scan results](#interpreting-scan-results)
- [Software supply-chain practices](#software-supply-chain-practices)
- [Secure development and review practices](#secure-development-and-review-practices)
- [Deployment responsibilities](#deployment-responsibilities)
- [Known limitations and non-goals](#known-limitations-and-non-goals)
- [Related documents](#related-documents)

---



## Security model and boundaries



### Trust boundaries


| Boundary                                    | Role                                                                                                |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Browser / SPA client                        | Renders UI, holds session cookie and optional Web Push subscription; not an authorization authority |
| Scrumboy HTTP process                       | Enforces authentication, authorization, CSRF/Origin checks, rate limits, crypto                     |
| SQLite + `DATA_DIR`                         | Durable board/auth state and file uploads (for example wallpapers)                                  |
| Reverse proxy / TLS terminator              | Optional; trusted only when `SCRUMBOY_TRUST_PROXY` and forwarded headers are correctly set          |
| Upstream OIDC provider                      | Human SSO; MFA and account lifecycle for ordinary SSO are IdP responsibilities                      |
| Scrumboy OAuth authorization server         | Issues tokens for **MCP clients** on `/mcp/rpc` (not human browser login)                           |
| Browser push services                       | Deliver encrypted Web Push payloads when VAPID is effectively enabled                               |
| SMTP relay                                  | Delivers password-reset mail when configured                                                        |
| Webhook destinations                        | Receive outbound event HTTP from Scrumboy                                                           |
| Host administrator / filesystem / DB access | Full break-glass power (`recover-owner`, raw SQL, file copy)                                        |




### What application controls do and do not cover

**Application-level:** password hashing, hashed session/API/OAuth secrets, AES-GCM for TOTP secrets (when a valid encryption key is configured), store-layer authorization, CSRF custom header on mutating `/api/`*, OAuth/OIDC protocol checks, in-process rate limits, append-only audit triggers for ordinary SQL.

**Host-level (operator):** disk encryption, OS users, firewall, TLS certificates, backup custody, IdP MFA policy, who can read `DATA_DIR` and env secrets.

**Does not defend against** a fully privileged server or database administrator, physical disk access without OS protections, or compromise of the running Scrumboy process (which can mint sessions and read secrets in memory).

### Threat-model summary

**Intended protections:** limit damage from stolen database files (hashed secrets), stolen backups that omit hashes where designed, CSRF from foreign origins against cookie sessions, silent account takeover via email collision on OIDC, reuse of OAuth refresh tokens, and casual tampering with `audit_events` through the application.

**Non-goals:** multi-tenant cloud isolation between hostile co-tenants on one process; cryptographic proof against DBA forgery of audit rows; formal assurance cases or signed every release artifact.

---



## Human authentication

Scrumboy derives account methods from authoritative records: a **usable bcrypt password hash** and/or an OIDC identity for the configured issuer. It does not keep duplicate “has password / has SSO” booleans as the source of truth (`store` auth helpers such as `IsUsablePasswordHash`).


| Method         | Notes                                                                      |
| -------------- | -------------------------------------------------------------------------- |
| Local password | bcrypt verify; may require Scrumboy 2FA when enabled                       |
| OIDC SSO       | Authorization Code + PKCE; session cookie after server-side validation     |
| Dual           | Usable local password **and** linked OIDC identity                         |
| SSO-only       | `password_hash` NULL / unusable; no Scrumboy password reset mail           |
| Bootstrap      | First owner/admin creation on empty instance (see bootstrap docs/diagrams) |
| Owner recovery | Host-side `recover-owner` break-glass (`[docs/recovery.md](recovery.md)`)  |


**Identity ownership:** normal OIDC login binds `(issuer, subject)`. Matching email alone does **not** silently link an identity. Explicit Connect SSO requires verified IdP email equal to canonical `users.email`.

**Verified email:** OIDC login requires `email_verified` true (boolean or string `"true"`).

**Sensitive method changes** (Connect SSO, set first local password, related high-risk flows) use short-lived hashed server-side state, session binding, OIDC state/nonce/PKCE, fresh `auth_time` (`max_age=0` where configured), Scrumboy 2FA when active, rate limits, and transactional updates. Ordinary SSO MFA is controlled by the IdP, not Scrumboy 2FA.

Operator setup detail: `[docs/oidc.md](oidc.md)`. HTTP surfaces: `[docs/authentication-api.md](authentication-api.md)`.

---



## Password handling

- Passwords are **hashed** with **bcrypt** (`bcrypt.DefaultCost`) via `golang.org/x/crypto/bcrypt` (`GenerateFromPassword` / `CompareHashAndPassword` in `internal/store`).
- Only the hash is stored in `users.password_hash`. Plaintext passwords are not persisted or logged by these paths.
- Malformed or unusable hashes fail `IsUsablePasswordHash` (for example via `bcrypt.Cost`); SSO-only accounts may have NULL hash.
- Self-service and admin reset flows issue time-bounded tokens (HMAC over user/timestamp/hash material keyed by the encryption secret); successful reset installs a new bcrypt hash and revokes sessions / pending login 2FA.
- First-password grants after sensitive OIDC step-up are short-lived, hashed, single-use, and session-bound (cookie `scrumboy_first_password_grant`, `SameSite=Strict`).
- Host `recover-owner` can set an owner local password without IdP or user 2FA; see `[docs/recovery.md](recovery.md)`.

Do not describe stored passwords as “encrypted.”

---



## Sessions and cookies


| Topic             | Behavior                                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Generation        | `crypto/rand` (32 bytes), base64url cookie value (`store.CreateSession`)                                                                                                           |
| Database          | Only **SHA-256** hex of the token in `sessions.token_hash`; raw token is not stored                                                                                                |
| Cookie            | Name `scrumboy_session`; `HttpOnly`; `SameSite=Lax`; `Path=/`; `Secure` when the request is treated as HTTPS (`isSecureRequest`: direct TLS or `X-Forwarded-Proto` / `CF-Visitor`) |
| Lifetime          | Typically 30 days from creation                                                                                                                                                    |
| Multiple sessions | Supported; login does not revoke sibling sessions                                                                                                                                  |
| Revocation        | Logout deletes current session; password reset / recover-owner / related flows revoke user sessions                                                                                |


**Bounded claim:** hashing session tokens reduces risk if **only** the database file leaks. It does not help if an attacker already controls the running process or the client cookie jar.

**Operator note:** cookie `Secure` can follow forwarded HTTPS headers even when `SCRUMBOY_TRUST_PROXY` is off. Rate-limit client IP and OAuth/MCP public-origin resolution use TrustProxy more strictly—configure proxy headers carefully.

Mutating `/api/*` with `POST`, `PUT`, `PATCH`, or `DELETE` generally requires header `X-Scrumboy: 1` (custom-header CSRF pattern) except specific token-authenticated or form logout paths (`Server.handleAPI`). Cookie-authenticated legacy `POST /mcp` tool calls require the same deliberate-request header; static Bearer integrations do not.

---



## Two-factor authentication and encryption


| Topic                     | Behavior                                                                                                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mechanism                 | TOTP; recovery codes stored as bcrypt hashes                                                                                                                                                         |
| When Scrumboy 2FA applies | Local password login (pending → `/api/auth/login/2fa`); sensitive method-change finishes when the user has 2FA active                                                                                |
| When it does not          | Ordinary OIDC SSO login (IdP MFA only); `recover-owner` bypasses user 2FA and leaves 2FA configuration intact                                                                                        |
| At-rest protection        | TOTP secrets and ICS calendar URLs encrypted with **AES-256-GCM** (`internal/crypto`, `v1:` framing) under `SCRUMBOY_ENCRYPTION_KEY`                                                                                       |
| Key loss / rotation       | Once encrypted security data exists, startup requires a valid key (`ResolveStartupEncryptionKey`). Rotating or losing the key breaks decrypting TOTP secrets, calendar feed URLs, and password-reset HMAC capability |


Encryption covers configured secrets such as TOTP material, ICS calendar feed URLs, and reset-token HMAC keying, **not** the whole SQLite file, board content, or session hashes.

---



## Authorization and permissions

- **System roles** (instance-wide) and **project roles** (per board) are enforced in the **store / HTTP handlers**, not by hiding UI controls.
- Maintainer+ gates membership and many board mutations; Owner/Admin gate instance user administration; anonymous/temporary boards have distinct rules and expiry.
- Access denials for boards often surface as **404** (avoid leaking existence).
- Static API tokens (`sb_…`) authenticate as the owning user for allowed API/MCP surfaces; they are not OAuth access tokens.

Full matrix: `[docs/roles-and-permissions.md](roles-and-permissions.md)`. Architecture sketch: `[docs/diagrams/scrumboy_auth_permissions.md](diagrams/scrumboy_auth_permissions.md)`.

---



## OIDC and external identity providers

Scrumboy is an OIDC **confidential client** (Authorization Code + **PKCE S256**). Token exchange and ID token validation are **server-side**; the browser receives a normal `scrumboy_session` afterward—not IdP access/ID tokens.

Post-auth, logout, and stored OIDC return destinations are restricted to relative same-origin paths. ASCII C0 controls, DEL, backslashes, and encoded path tabs collapse to `/` before HTTP redirects or mobile JSON emission. The stored-destination check is not a substitute sanitizer for untrusted query, form, or JSON input.

- State, nonce, and PKCE verifiers are short-lived **in-memory**, single-use, hashed—not written to SQLite.
- Sensitive reauthentication validates `auth_time` against state creation (skew bounded in code).
- Public base URL / redirect URI correctness is an operator concern (`SCRUMBOY_PUBLIC_BASE_URL`, proxy settings).
- Provider outage: local password (if usable) or host `recover-owner` for owners; see `[docs/recovery.md](recovery.md)`.
- Dev Keycloak notes: `[docs/keycloak/readme.md](keycloak/readme.md)` (fixture for local testing, not a production IdP endorsement).

**Operator responsibility:** IdP MFA, password policy, and account lifecycle for SSO users remain with the identity provider.

Details: `[docs/oidc.md](oidc.md)`.

---



## OAuth for MCP clients

This is **separate** from human OIDC login. Scrumboy runs an OAuth 2.1 **authorization server** for MCP clients (PKCE, Dynamic Client Registration for public clients).


| Topic              | Behavior                                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Protected resource | Canonical resource URL `<origin>/mcp/rpc` (`publicorigin` validation)                                                 |
| Tokens             | Opaque secrets from `crypto/rand`; **SHA-256** stored; access ~1h; refresh ~30d with **rotation** and reuse detection |
| Auth codes         | Short TTL (~60s), single-use, resource-bound                                                                          |
| Where OAuth works  | Bearer on `/mcp/rpc`, and on the bearer-only image routes `/mcp/assets/*` with the same token (bound to `/mcp/rpc`; not a separate protected resource) |
| Where it does not  | Legacy `/mcp` and Agora accept session cookie or static `sb_…` tokens—not OAuth access tokens                         |
| DCR                | `POST /oauth/register`, rate-limited; HTTPS redirect URIs (loopback HTTP allowed)                                     |
| Token HTTP         | `Cache-Control: no-store` on token responses                                                                          |
| Cleanup            | Hourly expired OAuth artifact deletion                                                                                |


Guides: `[docs/oauth.md](oauth.md)`, `[docs/mcp.md](mcp.md)`, acceptance checklist `[docs/mcp-oauth-acceptance.md](mcp-oauth-acceptance.md)`.

OAuth access tokens are **not** interchangeable with human session cookies or static API tokens.

---



## API, MCP, and transport protections


| Surface                | Auth (summary)                                        |
| ---------------------- | ----------------------------------------------------- |
| Browser SPA / `/api/*` | Session cookie + `X-Scrumboy` on mutations            |
| Legacy `/mcp`          | Cookie + `X-Scrumboy` for POST, or `Authorization: Bearer sb_…` |
| `/mcp/rpc`             | Cookie, `sb_…`, or OAuth Bearer (resource-bound)      |
| `/mcp/assets/*`        | `sb_…` or OAuth Bearer bound to `/mcp/rpc` only; the session cookie is never used; project roles apply as on `/api` |
| Agora                  | Cookie or static token paths as implemented—not OAuth |


Additional controls include Origin checks for browser MCP JSON-RPC and Agora, the deliberate-request header for cookie-authenticated legacy MCP POSTs, JSON content-type expectations on relevant OAuth endpoints, duplicate-parameter rejection where implemented, protocol version negotiation for MCP JSON-RPC, and in-process rate limits (auth, password reset, OAuth DCR/token, sensitive method changes, and anonymous/temporary-board abuse protection).

Anonymous and temporary boards (`expires_at` set) use process-local multi-budget admission for creation, slug-scoped mutations, anonymous imports, and anonymous backup exports. Anonymous Mode closes numeric `/p/{id}`, `/api/projects` and `/api/todos` routes. Full Mode numeric project reads and redirects require authenticated creator or member access for creator-owned expiring boards; creator-less boards require their slug instead. Existing slug-based authorization remains unchanged: ownerless durable projects remain link-accessible in databases without accounts, while durable projects in databases with accounts require authenticated project access. In Full Mode, numeric `/api/todos/{id}` mutations and `PATCH /api/projects/{id}` are closed on expiring boards; paste-style rename and authenticated temporary-board image updates use `PATCH /api/board/{slug}` (creator-owned temporary boards require owner authorization for name and image before mutation admission; creator-less anonymous boards keep unauthenticated slug rename). Import record-count ceilings apply to anonymous/expiring-board operations, including when request throttling is disabled; authenticated durable-library restore is not capped by those ceilings. JSON backup import with `targetSlug` authorizes the existing anonymous board before atomically charging import and per-IP/per-board mutation budgets. REST owner-only routes (image, settings, claim, workflow, priorities, custom fields, sprints) and MCP (and Agora, which invokes the same tools) admit expiring-board mutations only after Prepare/access succeeds, so unauthorized 401/403/404 responses do not consume budget. `recover-owner` does not load `SCRUMBOY_ABUSE_POLICY_FILE`. MCP itself remains unavailable as a product capability in Anonymous Mode. See `SCRUMBOY_ABUSE_POLICY_FILE` in [environment-variables.md](environment-variables.md).

`SCRUMBOY_TRUST_PROXY` and `SCRUMBOY_PUBLIC_BASE_URL` affect client IP for limits and public origin / MCP resource URLs (`internal/publicorigin`). Misconfiguration can break OAuth discovery or weaken IP-based limits.

**Note images** ([inline-images.md](inline-images.md), on by default): uploads are authorized against the story's edit scope before any body bytes are read, and again when the row is inserted. Request bodies are capped with `MaxBytesReader` and parsed as a stream, so no multipart temp files are created. Concurrency is bounded (8 bodies, 2 decodes), uploads are rate-limited per user, and byte budgets cap storage. Only PNG/JPEG/GIF are accepted, identified from their bytes, structurally validated and fully decoded. SVG, polyglots and trailing data are rejected, and EXIF/GPS/XMP/text metadata is stripped losslessly. UUIDs are minted by the server and never taken from clients or archives. Image responses carry `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cross-Origin-Resource-Policy: same-origin`, with `Cache-Control: private, no-cache` on the browser route `/api/assets/{uuid}` and `no-store` on the bearer route `/mcp/assets/{uuid}`. Download denials and unknown assets are always 404. An upload to a project the requester cannot see is 404; on a project they can see, a role or todo that does not allow uploading is 403. The bearer-only `/mcp/assets/*` routes answer a missing or invalid credential with 401. In the browser, images are created only after sanitization, for `/api/assets/{uuid}` destinations; the DOMPurify allowlist is unchanged. `.sbz` archives are read with configuration-aware absolute size, expansion and entry limits, exact entry-name matching and per-resource checksum verification.

**Project attachments** ([project-attachments.md](project-attachments.md)): migrations 101–102 and internal services keep exact accepted bytes in a separate extensionless blob root, with transaction-authoritative story/project authorization, immutable SHA-256, shared uploaded-file budgets, count/concurrency/rate limits, audit events, post-commit deletion and crash-orphan recovery. `SCRUMBOY_ATTACHMENTS_ENABLED` defaults on and gates only browser/API interaction; turning it off makes all interactive routes unavailable without deleting data or disabling backup, restoration, project cleanup, quota accounting or orphan protection. Restricted admission is the default; while the master switch is enabled, the administrator may opt into opaque arbitrary-file admission with `SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES`. Policy selection changes only interactive content identification and never the mandatory controls. Neither policy is antivirus or content sanitization. `.sbz` 1.5 streams all project attachments with exact checksum verification, restores under fresh identities independently of the active interactive admission policy, and performs Markdown-aware canonical relative-link remapping. Browser endpoints reauthorize every operation; downloads remain `application/octet-stream`, forced, no-store and project-member-only even for public boards, including HTML, SVG, scripts and executable formats. Stable human links use fixed same-origin login continuation and both attachment namespaces bypass the service worker. MCP, CLI and native binary-transfer surfaces remain absent.

This section is not a full API reference—see `[API.md](../API.md)` and `[docs/mcp.md](mcp.md)`.

---



## Data at rest and persistence


| State                     | Location                                 | Notes                                                   |
| ------------------------- | ---------------------------------------- | ------------------------------------------------------- |
| Application DB            | `SQLITE_PATH` (default under `DATA_DIR`) | Board, auth, preferences, hashed secrets                |
| WAL/SHM                   | Beside the DB file                       | Copy with the DB when backing up live/quiesced files    |
| Wallpapers                | `DATA_DIR/user-wallpapers/<user-id>.jpg` | Preference JSON in SQLite; files are not in JSON export |
| Note images               | `DATA_DIR/assets/<shard>/<uuid>.<ext>`   | Metadata in SQLite; included in `.sbz` exports          |
| Encryption key            | Environment / secret store               | Required once encrypted TOTP or calendar data exists |
| Optional Mermaid override | `DATA_DIR/mermaid-semantic-edges.json`   | Only if operators deploy an override                    |


SQLite is **not** the sole source of truth for a full restore. JSON project backup/export is scoped and **omits** uploaded wallpapers, general preferences as a disaster-recovery unit, `audit_events`, and calendar feed URLs (Agenda flags only). Prefer whole-`DATA_DIR` backups plus the encryption key when 2FA/reset encryption or calendar feeds are in use.

See persistence matrix: `[docs/diagrams/scrumboy_deployment_ops.md](diagrams/scrumboy_deployment_ops.md#persistence-matrix)`, `[docs/recovery.md](recovery.md)`.

Anyone with filesystem or SQLite admin access can read board content and hashed credentials, delete or alter files outside application triggers, and run `recover-owner`.

---



## Audit trail

- Store-layer instrumentation writes `audit_events` for todo/member/project/link actions (canonical vocabulary in `[docs/audit-trail.md](audit-trail.md)`).
- Actor may be NULL for anonymous actions; metadata can include **full todo titles, project names, and tag names** on some events. Title/body **updates** often store lengths only. There is **no** “no PII” guarantee.
- SQLite triggers reject ordinary `UPDATE`/`DELETE` on `audit_events` (append-oriented). A DBA or file-level edit can still bypass that.
- There is **no** first-class UI or public HTTP read API for the audit log in the current product; inspection is via database access. Audit rows are not part of JSON backup/export.

Assignee history uses a separate `todo_assignee_events` table (also append-oriented at the SQL trigger layer).

---



## Outbound integrations and external data flow



### Web Push

- Active only when Web Push is **effectively enabled** (full mode + validated matching VAPID key pair + valid/default subscriber)—not merely because env strings are non-empty (`prepareWebPushConfiguration`).
- New Web Push subscriptions must use public HTTPS endpoints. Delivery checks stored endpoints again, resolves public addresses through the hardened outbound dialer, and rejects private/link-local destinations, the well-known and local-use NAT64 prefixes (`64:ff9b::/96`, `64:ff9b:1::/48`), redirects, and ambient HTTP proxies. A 10-second overall request limit applies. Operator-specific NAT64 prefixes within ordinary global-unicast IPv6 space cannot be reliably recognized: deployments using such translation must enforce egress firewall restrictions against translated private and metadata destinations.
- Assignment notifications use the Web Push protocol (encrypted to the browser endpoint). Payload fields include assignment type, fixed title text, **todo title as** `body`, `projectSlug`, `todoId`, and `scrumboyPush`. Push network operators can observe metadata consistent with Web Push; encryption is not the same as “content never leaves the instance.”
- Startup `web push: …` logging is presence-oriented; prefer `pushConfigured` / `push.state` on auth status. User permission is per browser/device.
- Details: `[docs/vapid.md](vapid.md)`, `[docs/pwa.md](pwa.md)`.



### SMTP

- Optional self-service password-reset email requires SMTP settings, encryption key, and a valid `SCRUMBOY_PUBLIC_BASE_URL` (among other gates).
- Mail is queued and retried in-process; TLS mode is configurable. Configuration validation does **not** prove the relay will accept or deliver mail.
- The relay operator can read message content (reset links). Generic API responses reduce account enumeration on request.
- Details: `[docs/smtp.md](smtp.md)`.



### Webhooks

- Maintainers configure outbound HTTP URLs (`http`/`https` with a host). They may register for themselves or delegate ownership to an explicit service-account member. System roles do not bypass project Maintainer authority. Optional shared secret produces `X-Scrumboy-Signature` (`sha256=` HMAC of the body).
- Human owners require Maintainer/legacy Owner membership; service owners require an explicit Viewer, Contributor, or Maintainer membership. Best-effort reloads eligibility before enqueue and every send. Durable `todo.created` captures an authorization generation at the synchronous event-consumer snapshot and revalidates it before reserving each HTTP attempt. Missing/deleted/demoted records and authorization-check failures make no outbound request. Registrar permissions and service API-token revocation do not authorize or stop delivery.
- Best-effort uses a small in-memory retry worker. Opt-in durable `todo.created` stores exact payload bytes in the main SQLite database, subject to bounded active/history deadlines, row/byte quotas, and eight reserved HTTP attempts. Payloads can contain sensitive historical project data and remain in file-level backups until those backups are retired. Signing secrets are stored as configured (not hashed like session tokens), are never copied into delivery rows, and are omitted from list API responses.
- Outbound delivery resolves the destination, refuses loopback/private/link-local/special-purpose addresses, and dials a vetted IP directly (the same classification used for Agenda ICS fetches). Redirects are not followed. `HTTP_PROXY`/`HTTPS_PROXY` are ignored for webhook delivery. Create-time URL checks reject literal unsafe hosts; **dial-time enforcement** is what protects already-stored URLs after upgrade.
- Shutdown drains in-flight mail/webhook work as implemented in process lifecycle.

---



## Security scanning and dependency monitoring


| Tool                                 | Coverage                                               | Execution model                                                                                             |
| ------------------------------------ | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| **Snyk**                             | Go, npm, and container advisory scans when run locally | **Manual** / project-monitored badge; **no** public Actions workflow publishing results                     |
| **OSV-Scanner**                      | Advisory scanning via Google’s reusable workflows      | **CI** (`.github/workflows/osv-scanner.yml`; path filters + scheduled full scan with `fail-on-vuln`)        |
| **Trivy**                            | Filesystem scan + SARIF upload                         | **Workflow** on branch `security/trivy` only; `exit-code: 0` (does not gate `main` by default)              |
| **Dependabot**                       | gomod, npm (`internal/httpapi/web`), github-actions    | **GitHub** (`.github/dependabot.yml`; weekly/monthly schedules, cooldowns, grouped PRs)                     |
| **govulncheck**                      | Reachability-aware Go vuln analysis                    | **Manual** (`govulncheck ./...`); not wired in CI                                                           |
| **CodeQL**                           | Source-level query analysis                            | **Not configured** as `codeql-action` init/analyze; some workflows only **upload SARIF** for other tools    |
| **OpenSSF Scorecard**                | Repository / supply-chain heuristics                   | **CI** (`.github/workflows/scorecard.yml`, `publish_results: true`); README badge                           |
| **GitHub dependency graph / alerts** | Native GitHub monitoring                               | Expected when Dependabot ecosystems are enabled; exact alert UI settings are not proven by repo files alone |


Overlapping scanners matter because advisory databases, reachability analysis, transitive vs direct dependencies, test-only scopes, and container OS packages differ. A finding in one tool and a clean result in another is common.

### Interpreting scan results

- “Zero findings” means **that tool reported no applicable known issue in that scan at that time**—not that the application is free of defects.
- Scanners can disagree; triage for reachability, runtime exposure, development-only dependencies, and available fixed versions.
- Badges and point-in-time tables (including historical Snyk/`govulncheck` notes) are **not** continuous proof of security.

---



## Software supply-chain practices

Verified in this repository:

- GitHub Actions **pinned by commit SHA** with version comments (`# vX.Y.Z`).
- Workflow `permissions` generally start restrictive and escalate per job (`contents: read`, `packages: write`, `security-events: write`, `attestations: write` as needed).
- `persist-credentials: false` on Scorecard checkout; **not** set on every workflow’s checkout.
- Dependabot for Go, npm, and Actions (see above).
- Capacitor keeps an npm override of `tar@8.2.3` because `@capacitor/cli` still declares `tar@^7.5.3`; remove the override only when the CLI resolves a currently patched release and template-extraction compatibility has been verified.
- DCO check workflow (`.github/workflows/dco.yml`); contributors sign off via `git commit -s` (`[CONTRIBUTING.md](../CONTRIBUTING.md)`).
- OpenSSF Scorecard workflow + published results.
- Multi-arch container publish to GHCR (`.github/workflows/docker-publish.yml`); Dockerfile base images digest-pinned.
- Windows and macOS release workflows build artifacts, record SHA-256, and use **SLSA-style attestations** (`actions/attest`, `gh attestation verify` documented for consumers). **Authenticode code signing is not implemented.** **Apple Developer signing and notarization are not implemented.** Docker publish does **not** attach the same attestation/provenance flow.
- Concurrency groups on some workflows (`ci`, `scorecard`, `docker-publish`); not on every workflow.

**Not evidenced from repo files alone:** branch-protection required checks/reviews (Scorecard may observe them remotely; `CODEOWNERS` does not prove enforcement).

These controls harden **how software is built and updated**, not the runtime authorization model of a deployed instance.

---



## Secure development and review practices

Verified or documented practices include:

- Automated tests around auth, OAuth, audit metadata, encryption key startup, and related flows under `*_test.go` / web tests.
- Transactional consumption of OAuth refresh tokens and sensitive grants.
- Rate limiting and malformed/unusable password-hash handling.
- Dependency update PRs via Dependabot; OSV CI on configured paths.
- DCO sign-off on contributions.
- Private vulnerability reporting via GitHub Security advisories (`[SECURITY.md](../SECURITY.md)`).

There is **no** repository-enforced rule that every change receives independent human security review.

---



## Deployment responsibilities

Operators should:

1. Terminate **HTTPS** for production; set `SCRUMBOY_PUBLIC_BASE_URL` when required (mail links, OAuth discovery behind proxies).
2. Enable `SCRUMBOY_TRUST_PROXY` **only** behind a correctly configured trusted proxy; spoofed `X-Forwarded-`* otherwise weakens IP limits and origin resolution.
3. Protect `DATA_DIR` (DB, WAL/SHM, `user-wallpapers/`) with OS permissions and backups; include `SCRUMBOY_ENCRYPTION_KEY` in secret/backup planning when 2FA/reset encryption or calendar feeds are used.
4. Treat OIDC, SMTP, VAPID, and webhook secrets as credentials; rotate with an operational plan.
5. Harden the IdP (MFA, client secrets, redirect URIs).
6. Keep images/binaries and dependencies reasonably current; review Dependabot/OSV findings.
7. Restrict who can access the host, SQLite file, and container env.
8. Read startup warnings (SMTP, encryption key, web push presence vs status).
9. Test owner recovery on a **stopped**, backed-up volume before you need it (`[docs/recovery.md](recovery.md)`).

This is not a full environment-variable catalog—see the root `[README.md](../README.md)` config tables and feature docs.

---



## Known limitations and non-goals

- Single-node SQLite: no built-in multi-writer HA; one instance per database file.
- Host/DBA trust: application triggers and hashed tokens do not stop a privileged administrator.
- Audit storage is append-oriented in-app, **not** tamper-proof against filesystem or raw SQL privilege.
- No claim of formal security certification or third-party audit in this repository.
- Scanner coverage is incomplete relative to “every commit on every tool” (Snyk/govulncheck manual; Trivy branch-gated; no CodeQL analyze).
- External trust in IdPs, SMTP relays, browser push services, and webhook receivers.
- Webhook destinations must be publicly routable; loopback, RFC1918, link-local, and related ranges are refused at dial time (LAN/Docker-internal webhook URLs will not be delivered).
- Some push payload / click deep-link contracts rely on manual or browser checks rather than automated field-contract tests (see ops docs).
- Historical point-in-time “0 findings” tables are snapshots, not continuous guarantees.

---



## Related documents

- `[SECURITY.md](../SECURITY.md)` — vulnerability reporting
- `[docs/oidc.md](oidc.md)` — human OIDC SSO
- `[docs/oauth.md](oauth.md)` — MCP OAuth authorization server
- `[docs/recovery.md](recovery.md)` — owner break-glass recovery
- `[docs/audit-trail.md](audit-trail.md)` — audit actions and metadata
- `[docs/roles-and-permissions.md](roles-and-permissions.md)` — role matrix
- `[docs/vapid.md](vapid.md)` / `[docs/pwa.md](pwa.md)` — Web Push
- `[docs/smtp.md](smtp.md)` — password-reset mail
- `[docs/mcp.md](mcp.md)` / `[docs/mcp-oauth-acceptance.md](mcp-oauth-acceptance.md)` — MCP and acceptance
- `[docs/authentication-api.md](authentication-api.md)` — auth HTTP surfaces
- `[docs/diagrams/scrumboy_deployment_ops.md](diagrams/scrumboy_deployment_ops.md)` — persistence / backup
- `[docs/diagrams/scrumboy_auth_permissions.md](diagrams/scrumboy_auth_permissions.md)` — auth architecture diagram
- `[CONTRIBUTING.md](../CONTRIBUTING.md)` — DCO and contribution expectations
- `[API.md](../API.md)` — HTTP/MCP API reference

