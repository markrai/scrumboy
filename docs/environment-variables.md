# Scrumboy environment variables

Scrumboy works out of the box without any environment variables.

Use environment variables only when you want to change the default server or storage settings, or enable optional features such as SSO, email, Web Push, TLS, or encrypted calendar and authentication data.

This page is the complete reference for supported Scrumboy environment variables.

> **Note:** Scrumboy does not automatically load `.env` files. Environment variables must be supplied by your shell, service manager, Docker/Compose, or another launcher.

Some Scrumboy helper scripts may set variables for you. For example, the Windows launchers can manage `SCRUMBOY_ENCRYPTION_KEY` through `data/scrumboy.env`.

Values shown below are Scrumboy's built-in defaults unless otherwise noted. Docker, Compose, or launcher scripts may override them for a particular deployment.

Some variables are only required when the feature that uses them is enabled.

---

## Instance configuration inspector

In Full Mode, the system Owner can open **Settings → Instance** from the top-level Dashboard, Projects, or Temporary Boards listing. The tab is read-only and is not available in individual boards or to other system roles. The default filter shows disabled, unconfigured, invalid, and blocked environment settings. Switch to **Active** or **All settings** and search by label or variable name. Expand a setting to inspect its description, default, source, and any dependency or requested/effective-value difference. Sensitive values are never displayed. Changes still belong in the deployment environment and take effect after a restart.

## Instance configuration API

In Full Mode, an authenticated human system Owner can inspect the running instance through the read-only `GET /api/admin/instance/config` endpoint. The response is not cached. It contains an explicit allowlist of server runtime variables, parsed values where safe, environment presence, provenance and configuration states, plus effective service capabilities. Sensitive credentials, paths, internal addresses, unapproved strings and raw environment values are not returned. SQLite mode values are requested startup settings, not live PRAGMA verification. Service readiness is local configuration readiness, not a network connectivity test; direct TLS does not describe external reverse-proxy TLS. Environment provenance is limited to what the process received, not the originating deployment file. Build helpers and separate CLI environment variables are outside this runtime inventory.

The Instance tab shows individual environment settings. Aggregate capabilities are available through the Owner API and are excluded from Settings search and filter counts.

The inspector validates local OIDC issuer and callback URL syntax without contacting the provider. This reporting leaves existing sign-in and local-authentication policy in effect. Storage budgets that overflow the runtime byte conversion are marked invalid alongside the effective value. The existing runtime conversion still applies.

## Quick reference

Defaults below are Scrumboy's built-in defaults unless otherwise noted. Docker/Compose or helper tooling may override some values for a particular environment. Details for each category follow later in this document.

### Server and data


| Variable                  | Default                    | Required? | Purpose                                                                            |
| ------------------------- | -------------------------- | --------- | ---------------------------------------------------------------------------------- |
| `BIND_ADDR`               | `:8080`                    | Optional  | HTTP(S) listen address                                                             |
| `DATA_DIR`                | `./data`                   | Optional  | Instance data directory (SQLite + file-backed uploads) when `SQLITE_PATH` is unset |
| `SQLITE_PATH`             | empty → `$DATA_DIR/app.db` | Optional  | Full path to the SQLite database file                                              |
| `SQLITE_BUSY_TIMEOUT_MS`  | `30000`                    | Optional  | SQLite busy timeout (milliseconds)                                                 |
| `SQLITE_JOURNAL_MODE`     | `WAL`                      | Optional  | SQLite journal mode                                                                |
| `SQLITE_SYNCHRONOUS`      | `FULL`                     | Optional  | SQLite synchronous setting                                                         |
| `MAX_REQUEST_BODY_BYTES`  | `1048576` (1 MiB)          | Optional  | Max request body size for ordinary API requests                                    |
| `MAX_TRELLO_IMPORT_BYTES` | `33554432` (32 MiB)        | Optional  | Max Trello JSON import upload size                                                 |
| `SCRUMBOY_MODE`           | `full`                     | Optional  | `full` (auth-capable) or `anonymous`                                               |
| `SCRUMBOY_PUBLIC_PROJECTS_ENABLED` | off              | Optional  | Operator gate for durable-project publication management and isolated public reads; never publishes by itself |
| `SCRUMBOY_LANDING_PAGE_ENABLED` | off                   | Optional  | Full Mode only: `/` serves the marketing landing and `/_app` is the workspace     |
| `SCRUMBOY_INSTANCE_AUDIT_ENABLED` | off                  | Optional  | Opt in to transactional instance events for service-account and credential lifecycle mutations |
| `SCRUMBOY_INTRANET_IP`    | empty                      | Optional  | LAN IP for optional startup intranet URL / certificate hints (does not bind)       |


### Encryption and TLS


| Variable                  | Default      | Required?              | Purpose                                                                    |
| ------------------------- | ------------ | ---------------------- | -------------------------------------------------------------------------- |
| `SCRUMBOY_ENCRYPTION_KEY` | empty        | Conditionally required | Base64 32-byte key for 2FA, password-reset tokens, ICS feed URL encryption |
| `SCRUMBOY_TLS_CERT`       | `./cert.pem` | Optional               | TLS certificate path (HTTPS only if cert **and** key files exist)          |
| `SCRUMBOY_TLS_KEY`        | `./key.pem`  | Optional               | TLS private key path                                                       |


### OIDC / SSO


| Variable                            | Default                                       | Required?                     | Purpose                                                                         |
| ----------------------------------- | --------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------- |
| `SCRUMBOY_OIDC_ISSUER`              | empty                                         | Conditionally required (OIDC) | OIDC issuer URL                                                                 |
| `SCRUMBOY_OIDC_CLIENT_ID`           | empty                                         | Conditionally required (OIDC) | OIDC client ID                                                                  |
| `SCRUMBOY_OIDC_CLIENT_SECRET`       | empty                                         | Conditionally required (OIDC) | OIDC client secret                                                              |
| `SCRUMBOY_OIDC_REDIRECT_URL`        | empty                                         | Conditionally required (OIDC) | Absolute OIDC callback URL                                                      |
| `SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED` | empty (local auth stays on when OIDC enabled) | Optional                      | Set to `true` to disable local password login/bootstrap when OIDC is configured |
| `SCRUMBOY_OIDC_ALLOWED_EMAIL_DOMAINS` | empty (new-account signup is unrestricted)  | Optional                      | Comma-separated exact domains allowed to auto-provision new OIDC users          |


### Wall (Sticky Note), Markdown, & Mermaid


| Variable                          | Default          | Required? | Purpose                                                        |
| --------------------------------- | ---------------- | --------- | -------------------------------------------------------------- |
| `SCRUMBOY_WALL_ENABLED`           | on (unset/empty) | Optional  | Sticky-note wall; opt out with `0`/`false`/`off`/`no`          |
| `SCRUMBOY_PUBLIC_PROJECTS_ENABLED` | off              | Optional  | Publication management plus read-only `/api/public/board/{slug}` routes and their content-free event stream in Full Mode |
| `SCRUMBOY_LANDING_PAGE_ENABLED`    | off              | Optional  | Full Mode marketing landing at `/`; workspace at `/_app`; board URLs unchanged    |
| `SCRUMBOY_MARKDOWN_NOTES_ENABLED` | on (unset/empty) | Optional  | Todo notes Markdown preview; opt out with `0`/`false`/`off`/`no` |
| `SCRUMBOY_MERMAID_NOTES_ENABLED`  | on (unset/empty) | Optional  | Mermaid in notes preview; requires Markdown notes enabled      |
| `SCRUMBOY_INLINE_IMAGES_ENABLED`  | on (unset/empty) | Optional  | Images in story notes (paste/drop/upload); requires Markdown notes and Full Mode |
| `SCRUMBOY_DRAWING_ENABLED` | on (unset/empty) | Optional | Handwritten notes and drawing in Full Mode; opt out with `0`/`false`/`off`/`no` |
| `SCRUMBOY_WALL_DRAWING_ENABLED` | on (unset/empty) | Optional | Drawing on the Wall in Full Mode; requires Wall enabled |
| `SCRUMBOY_ASSET_PROJECT_BUDGET_MB` | 1024            | Optional  | Combined inline-image and attachment storage budget per project, MiB (`0` disables the operator storage budget; logical backup ceilings remain separate) |
| `SCRUMBOY_ASSET_INSTANCE_BUDGET_MB` | 10240          | Optional  | Combined inline-image and attachment storage budget per instance, MiB (`0` disables) |
| `SCRUMBOY_ATTACHMENTS_ENABLED` | on (unset/empty) | Optional | Interactive project attachment UI and HTTP routes; opt out with `0`/`false`/`off`/`no` without deleting retained data or disabling backup/recovery |
| `SCRUMBOY_ATTACHMENT_MAX_MB` | 10 | Optional | Per-file interactive attachment upload limit, 1–100 MiB; backup restoration uses its independent archive limits and does not re-run upload admission |
| `SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES` | false | Optional | Opt in with `1`/`true`/`on`/`yes` to accept arbitrary attachment types as opaque bytes; unset, false, or invalid values use the restricted policy; ignored while attachments are disabled |


### GitHub integration (Full Mode, optional)

| Variable | Default | Required? | Purpose |
| --- | --- | --- | --- |
| `SCRUMBOY_GITHUB_APP_ID` | empty | Manual setup only | Numeric instance-owned GitHub App ID |
| `SCRUMBOY_GITHUB_APP_PRIVATE_KEY_FILE` | empty | Manual setup only | Path to the App's RSA private-key PEM |
| `SCRUMBOY_GITHUB_APP_SLUG` | empty | Optional | App slug for the installation URL |
| `SCRUMBOY_GITHUB_WEBHOOK_SECRET` | empty | Either this or the file path for inbound webhooks | HMAC-SHA256 shared secret supplied via an environment variable |
| `SCRUMBOY_GITHUB_WEBHOOK_SECRET_FILE` | empty | Either this or the inline secret for inbound webhooks | HMAC shared-secret file path, preferred for production secret mounts |

Guided App Manifest setup (Full Mode with a canonical HTTPS `SCRUMBOY_PUBLIC_BASE_URL`) requires **none** of the GitHub App ID, PEM or webhook-secret environment variables. It stores an instance-owned App bundle under `DATA_DIR/.scrumboy-github-app/credentials.json`. POSIX permissions are validated as private; on Windows, Scrumboy applies and validates a protected DACL granting full access only to the current user, SYSTEM and Administrators. Keep host-level backups of the protected bundle and restrict backup access; board exports do not include these credentials. Explicit manual App ID/PEM settings override an existing guided bundle without modifying it.

Use exactly **one** webhook secret source (minimum 32 bytes). Setting both fails startup without printing either secret. When neither is configured, the webhook receiver is disabled (404), but repository browsing still works. Environment values can appear in container inspection; protect operator access. See [GitHub webhook setup](github-m4-webhooks.md).

### Web Push (VAPID)


| Variable                     | Default                                      | Required?                         | Purpose                             |
| ---------------------------- | -------------------------------------------- | --------------------------------- | ----------------------------------- |
| `SCRUMBOY_VAPID_PUBLIC_KEY`  | empty                                        | Conditionally required (Web Push) | VAPID public key (URL-safe base64)  |
| `SCRUMBOY_VAPID_PRIVATE_KEY` | empty                                        | Conditionally required (Web Push) | VAPID private key (URL-safe base64) |
| `SCRUMBOY_VAPID_SUBSCRIBER`  | empty → runtime default `scrumboy@localhost` | Optional                          | VAPID JWT `sub` contact             |
| `SCRUMBOY_DEBUG_PUSH`        | off                                          | Optional                          | Set to `1` to log push send/prune   |


### SMTP


| Variable                 | Default          | Required?                     | Purpose                                         |
| ------------------------ | ---------------- | ----------------------------- | ----------------------------------------------- |
| `SCRUMBOY_SMTP_HOST`     | empty            | Conditionally required (SMTP) | SMTP relay hostname                             |
| `SCRUMBOY_SMTP_PORT`     | `587` when unset | Optional                      | SMTP port; explicit invalid values disable SMTP |
| `SCRUMBOY_SMTP_USERNAME` | empty            | Optional                      | SMTP auth username                              |
| `SCRUMBOY_SMTP_PASSWORD` | empty            | Optional                      | SMTP auth password (never logged)               |
| `SCRUMBOY_SMTP_FROM`     | empty            | Conditionally required (SMTP) | Envelope/header From address                    |
| `SCRUMBOY_SMTP_TLS_MODE` | `starttls`       | Optional                      | `starttls`, `implicit`, or `none`               |
| `SCRUMBOY_SMTP_DEBUG`    | off              | Optional                      | Set to `1` to log SMTP send attempts            |


### Public URL and reverse proxy


| Variable                   | Default | Required?              | Purpose                                                                      |
| -------------------------- | ------- | ---------------------- | ---------------------------------------------------------------------------- |
| `SCRUMBOY_PUBLIC_BASE_URL` | empty   | Conditionally required | Canonical public origin for reset links, email notify links, OAuth discovery |
| `SCRUMBOY_TRUST_PROXY`     | off     | Optional               | Honor trusted forwarded headers for rate-limit IP / OAuth discovery          |
| `SCRUMBOY_ABUSE_POLICY_FILE` | empty | Optional               | Optional JSON abuse-protection file; empty uses built-in defaults            |


### Development / build helpers


| Variable           | Default                          | Required? | Purpose                                                                        |
| ------------------ | -------------------------------- | --------- | ------------------------------------------------------------------------------ |
| `SCRUMBOY_WEB_DIR` | unset → script-relative web tree | Optional  | Override web asset root for frontend build/verify scripts (not server runtime) |


---

## Server / networking

### `BIND_ADDR`

- **Default:** `:8080`
- **Component:** `cmd/scrumboy` via `config.FromEnv`
- **Purpose:** Address passed to the HTTP server listener.
- **Docker / Compose:** image and stock Compose set `BIND_ADDR=:8080` (same as the application default).

### `SCRUMBOY_INTRANET_IP`

- **Default:** empty (unset)
- **Required?** Optional
- **Purpose:** Operator/developer convenience only. When set, startup logs may include an intranet URL and HTTP-mode mkcert subject hints that include this value. It does **not** control `BIND_ADDR` or otherwise change how the server listens.
- **When to set:** Set it explicitly to the machine’s LAN IP when LAN access guidance is useful. Leave it unset if you do not need those hints.

### `SCRUMBOY_TLS_CERT` / `SCRUMBOY_TLS_KEY`

- **Defaults:** `./cert.pem` / `./key.pem`
- **Behavior:** HTTPS is enabled only when **both** paths are non-empty **and both files exist** on disk. Otherwise the server listens in HTTP mode and logs how to enable HTTPS.
- **Security:** Prefer terminating TLS at a reverse proxy in production; app-level TLS is optional.

### `SCRUMBOY_PUBLIC_BASE_URL`

- **Default:** empty (invalid or empty → treated as unset)
- **Normalization:** absolute `http` or `https` origin with a hostname; optional port `1..65535`; no userinfo; path only empty or `/`; no query or fragment. Scheme is lowercased. See `config.NormalizeBaseURL`.
- **Conditionally required for:**
  - Self-service password-reset **email** delivery (with SMTP + encryption key + local auth)
  - Email notification board links (with SMTP)
  - Preferred OAuth discovery issuer origin when set
- **OAuth note:** non-loopback OAuth issuers must be **HTTPS**; plain `http` is accepted for OAuth only for loopback (`localhost` / `127.0.0.0/8` / `::1`). Password-reset link construction may still accept non-loopback `http` via the same variable. Details: [oauth.md](oauth.md#issuer--discovery-origin), [smtp.md](smtp.md#reset-link-url).

### `SCRUMBOY_TRUST_PROXY`

- **Default:** off
- **Truthy values:** `1`, `true`, `on`, `yes` (trimmed, case-insensitive)
- **When true:** auth/OAuth rate-limit IP keys may honor `X-Forwarded-For` (first hop); OAuth issuer discovery may use trusted `X-Forwarded-Proto` / `X-Forwarded-Host` / `CF-Visitor` when `SCRUMBOY_PUBLIC_BASE_URL` is unset.
- **Security:** enable only when a reverse proxy is the sole client path and **overwrites or strips** client-supplied values for those headers. Without a valid public base URL, discovery requires forwarded HTTPS plus an explicit forwarded host; weak/multi-value forwarded fields fail closed (`503`). See [oauth.md](oauth.md).

**Docker / Compose:** stock `docker-compose.yml` may pass through `SCRUMBOY_PUBLIC_BASE_URL`, `SCRUMBOY_TRUST_PROXY`, and `SCRUMBOY_ABUSE_POLICY_FILE` from the host environment (empty if unset).

### `SCRUMBOY_ABUSE_POLICY_FILE`

- **Default:** empty (built-in defaults; the process does not auto-discover a file)
- **Purpose:** Optional JSON policy for anonymous/temporary-board abuse protection. A missing env var uses defaults. A missing or invalid file **fails HTTP startup**. `recover-owner` does not load or validate this file.
- **`rateLimits.enabled`:** default on. `false` disables request throttling only. CSRF, authorization, payload size limits, import record-count ceilings, in-flight anonymous export slots, and anonymous-board SSE caps stay enforced.
- **Built-in request budgets (single-instance self-host):** anonymous board creation 5/hour and 10/day per IP, 20/hour and 50/day instance-wide; expiring-board mutations 120/minute per IP, 40/10s burst, 240/minute per board; anonymous imports and backup exports 10/hour per IP. Workshop operators raise the creation windows in the JSON file.
- **Always-on safety ceilings:** 2000 stories and 20 projects per anonymous/expiring-board import (not applied to authenticated durable-library restore), 1 in-flight anonymous backup export, 500/10/50 SSE connections (global / per IP / per expiring board).
- **IP keys:** same trusted-client-IP rules as other limiters (`RemoteAddr`, or first `X-Forwarded-For` hop only when `SCRUMBOY_TRUST_PROXY` is on).
- **Example:** [`configs/scrumboy-abuse-policy.example.json`](../configs/scrumboy-abuse-policy.example.json)
- **Docker / Compose:** pass the env var and mount the file at that path inside the container.

---

## Data / SQLite

### `DATA_DIR` / `SQLITE_PATH`

Resolved by `config.ResolveDataDir` (called from `FromEnv` with no override):


| Situation           | Data directory              | Database path      |
| ------------------- | --------------------------- | ------------------ |
| Neither set         | `./data`                    | `./data/app.db`    |
| Only `DATA_DIR` set | that directory              | `$DATA_DIR/app.db` |
| `SQLITE_PATH` set   | `filepath.Dir(SQLITE_PATH)` | `SQLITE_PATH`      |


When `SQLITE_PATH` is set, `DATA_DIR` **is not read** for this resolution; the data directory becomes the parent of the SQLite file. That directory must be creatable and writable (startup creates it and probes write access).

`DATA_DIR` holds SQLite **and** file-backed uploads such as `user-wallpapers/`. Back up the whole directory (including WAL/SHM sidecars when present). See [diagrams/scrumboy_deployment_ops.md](diagrams/scrumboy_deployment_ops.md).

**Docker image defaults** (`Dockerfile` `ENV`, not bare-process defaults):


| Variable                 | Docker image value |
| ------------------------ | ------------------ |
| `DATA_DIR`               | `/data`            |
| `SQLITE_PATH`            | `/data/app.db`     |
| `SQLITE_BUSY_TIMEOUT_MS` | `5000`             |
| `SQLITE_JOURNAL_MODE`    | `WAL`              |
| `SQLITE_SYNCHRONOUS`     | `FULL`             |
| `BIND_ADDR`              | `:8080`            |


Stock `docker-compose.yml` repeats those SQLite/data settings and also sets `MAX_REQUEST_BODY_BYTES=1048576`. It forwards the notes feature variables (`SCRUMBOY_MARKDOWN_NOTES_ENABLED`, `SCRUMBOY_MERMAID_NOTES_ENABLED`, `SCRUMBOY_INLINE_IMAGES_ENABLED`) from the host environment; unset there means empty in the container, which keeps the default (on).

### `SQLITE_BUSY_TIMEOUT_MS`

- **Application default:** `30000`
- **Docker / Compose override:** `5000`
- Invalid or empty integer parsing falls back to the application default via `getenvInt`.

### `SQLITE_JOURNAL_MODE` / `SQLITE_SYNCHRONOUS`

- **Defaults:** `WAL` / `FULL`
- Passed through to SQLite open options. Empty env values fall back to those defaults.

### `MAX_REQUEST_BODY_BYTES` / `MAX_TRELLO_IMPORT_BYTES`

- **Defaults:** `1048576` / `33554432`
- Invalid integer strings fall back to the defaults.

---

## Application mode

### `SCRUMBOY_MODE`

- **Default:** `full`
- **Accepted:** `full` or `anonymous`. Any other non-empty value is coerced to `full`.
- `full`**:** authentication, OIDC, OAuth, Web Push, and related operator features may be enabled.
- `anonymous`**:** no auth; OIDC/OAuth/push stay unavailable. See [mcp.md](mcp.md) for mode-specific MCP behavior.
- **Windows helpers:** `win_run_full.bat` sets `SCRUMBOY_MODE=full`; `win_run_anonymous.bat` sets `SCRUMBOY_MODE=anonymous`.

---

## Encryption / security

### `SCRUMBOY_ENCRYPTION_KEY`

- **Default:** empty
- **Format:** standard Base64 encoding of **32 bytes** (e.g. `openssl rand -base64 32`). Leading/trailing whitespace is trimmed on load.
- **Used for:** TOTP secret encryption (2FA), password-reset token material, encrypted ICS calendar feed URLs (Agenda).
- **Not required** for basic startup on a database with no encrypted security/calendar data.
- **Conditionally required at startup** when the database already contains encrypted auth/security or calendar data: missing or invalid key → process exits. On a fresh DB with no such data, an invalid key is ignored with a warning; 2FA setup, password-reset encryption, and calendar URL encryption stay off until a valid key is configured.
- **Persistence:** treat the key as part of the same backup unit as `DATA_DIR` / `app.db`. Do not rotate casually after encrypted data exists.
- **Windows launcher precedence** (`scripts/resolve_scrumboy_encryption_key.ps1`, used by `win_run_*.bat`):
  1. Existing process environment `SCRUMBOY_ENCRYPTION_KEY`
  2. `data/scrumboy.env` (canonical line: `SCRUMBOY_ENCRYPTION_KEY=<base64…>`)
  3. Legacy repo-root `scrumboy.env` (assignment form or legacy raw single-line key)
  4. Otherwise generate and write `data/scrumboy.env`
- The server binary itself still only reads the process environment; the helpers inject the value before start.
- Related: [calendar.md](calendar.md), [smtp.md](smtp.md), FAQ encryption-key section.

---

## Authentication / OIDC / SSO

OIDC is enabled only when **all four** of these are non-empty after trim (issuer also normalized by stripping a trailing `/`):

- `SCRUMBOY_OIDC_ISSUER`
- `SCRUMBOY_OIDC_CLIENT_ID`
- `SCRUMBOY_OIDC_CLIENT_SECRET`
- `SCRUMBOY_OIDC_REDIRECT_URL` (absolute callback URL registered at the IdP)

See [oidc.md](oidc.md).

### `SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED`

- **Default:** empty / not `true` → local password login and bootstrap remain available when OIDC is enabled.
- **Enable disablement:** value must equal `true` after trim + lowercasing. Unlike feature flags, `1` / `yes` / `on` are **not** accepted.
- When true **and** OIDC is configured, local password login/bootstrap and related local-only reset surfaces stay unavailable.

### `SCRUMBOY_OIDC_ALLOWED_EMAIL_DOMAINS`

- **Default:** empty / unset → automatic creation of new users through OIDC is unrestricted, preserving existing behavior.
- **Format:** comma-separated exact domains; entries are trimmed and lowercased, a leading `@` is optional, and empty entries are ignored. Subdomains are not implicitly included.
- **Scope:** applies only when an unlinked OIDC identity would create a new Scrumboy user. Existing linked identities and explicit Connect SSO flows are not re-checked.
- **Bootstrap:** the first user on an empty instance is exempt and retains the existing owner-assignment behavior. Later disallowed signups receive `domain_not_allowed`.
- See [oidc.md](oidc.md#restricting-auto-provisioned-signup-by-email-domain) for setup and behavior details.

---

## Feature flags

Boolean parsing differs by flag. Values are trimmed and compared case-insensitively unless noted.


| Variable                          | Default | How to change                                                                                                                                                  |
| --------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCRUMBOY_WALL_ENABLED`           | **on**  | Disable with `0`, `false`, `off`, or `no`. Unset/empty/other → enabled. Durable projects only; anonymous/temp boards never expose the wall. [wall.md](wall.md) |
| `SCRUMBOY_PUBLIC_PROJECTS_ENABLED` | **off** | Enable with `1`, `true`, `on`, or `yes`. In Full Mode this gates publication management and the isolated read-only `/api/public/board/{slug}` API. It never publishes a project automatically. Within the public-read rate budget, disabling it makes public-board reads and streams return the generic not-found response while retaining stored per-project preferences. Public reads are limited to 120 requests/minute/IP. |
| `SCRUMBOY_LANDING_PAGE_ENABLED`    | **off** | Enable with the same truthy values. Independent of the public-projects flag. In Full Mode, `/` serves the existing English marketing landing (with an "Open app" link) and `/_app` becomes the workspace entry; `/{slug}` and `/{slug}/t/{localId}` are unchanged. Localized landing paths remain Anonymous Mode only. Anonymous Mode ignores this flag. |
| `SCRUMBOY_MARKDOWN_NOTES_ENABLED` | **on**  | Disable with `0`, `false`, `off`, or `no`. Unset/empty, `1`, `true`, `on` or `yes` → enabled. Any other value → disabled, with a startup warning. Disabling Markdown also disables Mermaid and inline images. [markdown-and-mermaid.md](markdown-and-mermaid.md) |
| `SCRUMBOY_MERMAID_NOTES_ENABLED`  | **on**  | Same values as Markdown; **effective only while** Markdown notes are enabled.                                                                                  |
| `SCRUMBOY_INLINE_IMAGES_ENABLED`  | **on**  | Same values as Markdown; restart after changing. Effective only in Full Mode with Markdown notes enabled. Files are stored under `DATA_DIR/assets/` (include it in instance backups). [inline-images.md](inline-images.md) |
| `SCRUMBOY_ASSET_PROJECT_BUDGET_MB` / `SCRUMBOY_ASSET_INSTANCE_BUDGET_MB` | **1024** / **10240** | Shared byte budgets (MiB) for stored inline images and project attachments; image drafts count. New allocations and archive imports beyond a budget fail. `0` disables that operator storage budget (not recommended; logged as a warning). Existing data is not deleted when a budget is lowered. The separate 10 GiB logical-backup ceiling can require full-instance recovery but never becomes an implicit storage quota. See [project-attachments.md](project-attachments.md#capacity-calculation). |
| `SCRUMBOY_ATTACHMENTS_ENABLED` | **on** | Disable with `0`, `false`, `off`, or `no`; unset/empty and `1`, `true`, `on`, or `yes` enable it. Invalid values disable it with a startup warning. In Full Mode, disabling removes the browser controls and makes every interactive list, upload, rename, delete and download route, including stable human links, unavailable. It does not delete data or disable archive/full-instance backup, restore, project deletion cleanup, crash recovery, quota accounting or orphan protection. Re-enable and restart to restore interactive access. [project-attachments.md](project-attachments.md#interactive-master-switch) |
| `SCRUMBOY_ATTACHMENT_MAX_MB` | **10** | Maximum accepted interactive project attachment size per file, 1–100 MiB. Invalid values fall back to 10 with a warning. Authorized `.sbz` restoration is policy-independent and may restore opaque files up to archive limits. |
| `SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES` | **false** | Restricted admission accepts PNG/JPG/JPEG/GIF, TXT/MD/CSV, DOCX/XLSX/PPTX, PDF and ZIP. Enable with `1`, `true`, `on`, or `yes` to accept arbitrary non-empty files as opaque bytes. `0`, `false`, `off`, `no`, unset, or empty keep restricted mode; invalid values also keep restricted mode and log a startup warning. The setting cannot enable a service disabled by `SCRUMBOY_ATTACHMENTS_ENABLED`. Neither policy scans for malware. Restart after changing. [project-attachments.md](project-attachments.md#admission-policy-versus-mandatory-controls) |

The public-read limiter runs before mode and per-project eligibility checks. Once an IP exhausts that namespace-level budget, every `/api/public/*` path returns the same generic `429` response before project lookup, including paths naming private or missing projects. This preserves resource protection without making rate-limit status an existence oracle.

Root routing matrix: Full Mode with the landing flag off keeps `/` as the workspace (regardless of the public-projects flag); Full Mode with the landing flag on serves the marketing landing at `/` and the workspace at `/_app`; Anonymous Mode behaves the same regardless of either flag.

Publication is managed by project Maintainers in **Settings → Sharing** (backed by `GET`/`PATCH /api/board/{slug}/publication`, which requires an authenticated exact Maintainer of a durable project and the `X-Scrumboy` header for `PATCH`). Unpublishing immediately disconnects that project's public streams in the serving process. The endpoint returns the generic not-found response when the public-projects flag is off or in Anonymous Mode.

Full operator and user guide: [public-boards.md](public-boards.md). Docker activation: [docker.md](docker.md#public-boards).

`GET /api/public/board/{slug}/events` is the public realtime stream for an eligible published project. It is separate from authenticated realtime and carries only `data: {"type":"refresh_needed"}`, a terminal `data: {"type":"access_revoked"}`, and `: heartbeat` comments every 15 seconds; clients refetch content through the public read routes. Stream admission consumes the shared 120/minute public budget and a separate 20 stream attempts/minute/IP budget, both evaluated before project lookup, then repeats the full eligibility check. Concurrent public streams are capped at 500 per server process, 5 per client IP, and 100 per project, independently of authenticated streams; over-cap admission returns `429` with `Retry-After: 60`. Unpublishing or deleting a project closes its public streams in this process immediately. Each stream also re-checks eligibility before every delivery and every 15 seconds, which bounds how long a stream survives an eligibility change made by another server instance or by direct database edits. The per-IP limits use the same client-IP rule as other rate limits: with `SCRUMBOY_TRUST_PROXY` enabled the first `X-Forwarded-For` address is trusted, so enable it only behind a proxy that overwrites that header.


---

## Web Push / VAPID

Both public and private keys must be set (and form a matching, valid P-256 pair) for Web Push to become effectively enabled, and only in `SCRUMBOY_MODE=full`. Details and status reasons: [vapid.md](vapid.md), [pwa.md](pwa.md).


| Variable                     | Notes                                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCRUMBOY_VAPID_PUBLIC_KEY`  | URL-safe base64; 65-byte uncompressed P-256 public key when decoded                                                                                                                                                                                                                                                     |
| `SCRUMBOY_VAPID_PRIVATE_KEY` | URL-safe base64; 32-byte private scalar; **secret**                                                                                                                                                                                                                                                                     |
| `SCRUMBOY_VAPID_SUBSCRIBER`  | Optional contact for VAPID JWT `sub`. Plain email may be prefixed with `mailto:` at config load; preparation accepts plain mailbox, `mailto:…`, or unambiguous absolute `https://…`. If unset/empty, preparation uses built-in default `scrumboy@localhost`. Invalid subscriber → push `invalid` / `invalid_subscriber` |
| `SCRUMBOY_DEBUG_PUSH`        | Exactly `1` (after trim) enables server push send/prune debug logging                                                                                                                                                                                                                                                   |


**Docker / Compose:** stock Compose forwards VAPID vars and `SCRUMBOY_DEBUG_PUSH` from the host (optional).

Removed historically (not supported): `SCRUMBOY_PUSH_BY_DEFAULT_IF_VAPID` — VAPID presence is the operator signal for auto-subscribe eligibility.

---

## SMTP / email

SMTP enables outbound mail used by:

1. Self-service password-reset email (also needs `SCRUMBOY_ENCRYPTION_KEY`, valid `SCRUMBOY_PUBLIC_BASE_URL`, and local auth enabled)
2. Opt-in email notifications (needs SMTP + valid `SCRUMBOY_PUBLIC_BASE_URL`; **does not** need the encryption key)

Normative setup: [smtp.md](smtp.md), [notifications.md](notifications.md).


| Variable                                            | Default / rules                                                                                                                                                            |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCRUMBOY_SMTP_HOST`                                | Required (with From) for SMTP to be considered configured                                                                                                                  |
| `SCRUMBOY_SMTP_FROM`                                | Required (with Host); parseable RFC 5322 address, no CR/LF                                                                                                                 |
| `SCRUMBOY_SMTP_PORT`                                | **Unset** → `587`, `SMTPPortExplicit=false`. **Set** (including empty/invalid) → `SMTPPortExplicit=true`; invalid or out-of-range (`1..65535`) → port `0` (SMTP stays off) |
| `SCRUMBOY_SMTP_USERNAME` / `SCRUMBOY_SMTP_PASSWORD` | Optional; many hosted relays need them                                                                                                                                     |
| `SCRUMBOY_SMTP_TLS_MODE`                            | Unrecognized/empty → `starttls`. Accepted: `starttls`, `implicit`, `none` (mode is never inferred from port)                                                               |
| `SCRUMBOY_SMTP_DEBUG`                               | Exactly `1` (after trim) logs send attempts (never credentials/body)                                                                                                       |


**Compose note:** `docker-compose.yml` passes `SCRUMBOY_SMTP_PORT` as a bare key (no `${…:-}` default) so unset vs explicitly empty is preserved for the parser above.

---

## Instance service-account auditing

`SCRUMBOY_INSTANCE_AUDIT_ENABLED` is disabled when unset or empty. Set it to `1`, `true`, `on`, or `yes` (trimmed and case-insensitive) to record successful service-account creation/deletion, service-token issuance/revocation, and service-account auto-join policy/backfill operations in the dedicated append-only `instance_audit_events` stream.

Each enabled event is written in the same transaction as its state mutation. If the event cannot be stored, the account or credential mutation rolls back. When disabled, those mutations work normally and write no instance event. The setting never changes authorization, and it does not change the existing always-on project-scoped `audit_events` table.

Instance events retain actor and target IDs, stable public IDs, token IDs where applicable, timestamps and allowlisted operation metadata. Auto-join events include previous/new role, actual membership-grant count and operation type. They do not contain plaintext credentials, token hashes, passwords, session or OAuth secrets, signing keys, recovery material, or 2FA secrets. No general audit viewer, retention engine, or analytics interface is enabled by this setting.

**Docker / Compose:** stock Compose forwards `SCRUMBOY_INSTANCE_AUDIT_ENABLED` from the host (optional).

---

## Development / build helpers

### `SCRUMBOY_WEB_DIR`

- **Consumers:** frontend packaging scripts under `internal/httpapi/web/scripts/` (`generate-landing.mjs`, `sync-vendor.mjs`, `verify-vendor.mjs`, `verify-i18n-locales.mjs`, `copy-i18n-locales.mjs`, and related tests).
- **Default:** when unset, scripts resolve the web tree relative to the script location.
- **Not read** by `config.FromEnv` or the `scrumboy` server process.

---

## Compatibility / launcher notes


| Mechanism                                 | Behavior                                                                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Process `.env` auto-load                  | **Not** implemented by Scrumboy                                                                                                                |
| `data/scrumboy.env` / root `scrumboy.env` | Used by Windows `win_run_*.bat` + `resolve_scrumboy_encryption_key.ps1` for `SCRUMBOY_ENCRYPTION_KEY` **only**                                 |
| Legacy raw single-line key file           | Still accepted by the Windows resolver for backward compatibility                                                                              |
| `scrumboy.env.example`                    | Example values for operators; not loaded by the server                                                                                         |
| Docker `ENV` / Compose `environment:`     | Supply process env inside the container; may differ from bare-binary defaults (especially `DATA_DIR`, `SQLITE_PATH`, `SQLITE_BUSY_TIMEOUT_MS`) |


---

## Related docs


| Topic                 | Doc                                                                        |
| --------------------- | -------------------------------------------------------------------------- |
| SMTP / password reset | [smtp.md](smtp.md)                                                         |
| Email notifications   | [notifications.md](notifications.md)                                       |
| VAPID / Web Push      | [vapid.md](vapid.md), [pwa.md](pwa.md)                                     |
| OIDC                  | [oidc.md](oidc.md)                                                         |
| OAuth / MCP discovery | [oauth.md](oauth.md)                                                       |
| Markdown / Mermaid    | [markdown-and-mermaid.md](markdown-and-mermaid.md)                         |
| Wall                  | [wall.md](wall.md)                                                         |
| Calendar / Agenda     | [calendar.md](calendar.md)                                                 |
| Public boards         | [public-boards.md](public-boards.md)                                       |
| Persistence / backup  | [diagrams/scrumboy_deployment_ops.md](diagrams/scrumboy_deployment_ops.md) |
