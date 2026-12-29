# Changelog

> **Upgrades:** No breaking changes for **3.7.0 ≤ v ≤ 3.42.x** unless noted below. Notable upgrade impact: **3.22.0** (MCP/OAuth), **3.24.0** (MCP tool names), **3.26.0** (MCP project tags), **3.29.0** (MCP JSON-RPC error/`board_get` identity), **3.30.0** (reversible per-project sprint capability), **3.31.0** (per-project priority tiers), **3.33.0** (Agenda ICS feeds need `SCRUMBOY_ENCRYPTION_KEY`), **3.33.12** (webhook destinations must be publicly routable), **3.35.0** (backup format 1.2; Trello closed-card titles), **3.41.0** (`.sbz` archive format 1.4; older versions cannot import new archives) - see those releases.

## [3.50.2] - 2026-12-29

### Security

- **Capacitor development dependency** - Update the transitive `tar` override from 8.1.3 to 8.2.3 (GHSA-2h56-6pjq-xv8m, GHSA-5vw7-xqq4-x9hg, GHSA-q6pp-gp3x-fc7h).

## [3.50.1] - 2026-12-29

### Security

- **Shareable board access** - Enforce link-based authorization across legacy routes in both deployment modes. Preserve established slug access and authorized Full Mode numeric project access. Special thanks to Tyler Graves (@NotACop38) for reporting this vulnerability.

## [3.50.0] - 2026-12-27

### Added

- **Instance configuration inspector** - Full Mode system Owners can inspect 52 runtime environment settings in Settings → Instance, with search, active/inactive filters, effective values, defaults, configuration states and provenance. The read-only Owner API also reports aggregate service capabilities. Credentials, restricted strings and raw environment values are not exposed. Invalid settings and local readiness are reported without changing runtime configuration or contacting external providers.

## [3.49.4] - 2026-12-25

### Security

- **User avatars** - Harden avatar rendering and validate uploaded avatar data URLs. Preserve existing avatar display and support clearing the profile image. Special thanks to Ugur Celik (@ucsurf) for discovering this vulnerability.

## [3.49.3] - 2026-12-23

### Added

- **Agenda story deadlines (PR #414)** - Show open stories due today alongside ICS events, using the project's timezone and existing due dates. Deadline cards open the existing Story dialog, support overlapping events, and contribute to desktop and mobile Agenda counts. Completed and archived stories are excluded; deadlines remain independent of board filters and pagination. Agenda works without configured calendar feeds or an encryption key. Overdue styling updates live, and the board refreshes at local midnight.

### Improved

- **December UX closeout (PR #414)** - Use the same Search placeholder on desktop and mobile boards. Simplify public boards by removing the redundant view-only pill and empty-lane placeholders while retaining sign-in, read-only access and search feedback.
- **Wall drawing parity** - Share Notes' pen, highlighter and eraser icons and tool-specific cursors; brush-size previews reflect the selected ink color.
- **Design decisions** - Record the intentional activity-based Omni tag ordering in `docs/DECISIONS.md`.

### Fixed

- **Board drag-and-drop** - Remove orphaned drag fallback ghosts and serialize pending card moves across desktop and mobile drop surfaces.
- **Wall navigation** - Prevent story-card drags from simultaneously panning the canvas in Pan mode, and preserve wheel pan and zoom after selecting a drawing tool.

## [3.49.2] - 2026-12-22

### Changed

- **Authenticated startup** - Retrieve initial user preferences in one bounded, authenticated request instead of sequential single-key reads. Existing single-key reads and writes remain compatible, and older servers fall back to individual reads.

## [3.49.1] - 2026-12-22

### Security

- **npm dependency remediation** - Pin Mermaid's transitive `es-toolkit` dependency to `1.53.1` (GHSA-mc5p-3gj7-h877), the frontend test dependency `parse5` to `8.1.1` (GHSA-wp8c-jm64-5g84), and the Capacitor development-tool dependency `plist` to `5.1.2` (GHSA-rwwr-mcmf-whxp and CVE-2026-148718). The Capacitor workspace now declares the documented Android build Node.js requirement (`^22.13.0 || >=24.0.0`) to support CommonJS consumers of the ESM plist package.

## [3.49.0] - 2026-12-21

### Added

- **Live Story Notes (PR #411)** - Replace the separate Markdown and Preview modes with a persistent Live | Draw editor. Headings, lists, tasks, links, code, tables, inline media and eligible Mermaid diagrams render directly in Notes; unannotated Live content reveals its editable source contextually. Draw shares the settled layout, with handwriting visible in both modes. Markdown-disabled instances retain Text | Draw when drawing is enabled; instances without drawing omit the mode selector.
- **Responsive handwriting** - Layout-bound Notes ink retains its association with eligible unchanged prose lines and character ranges during verified edits. New handwriting can store measured responsive geometry to preserve alignment across compatible viewport changes and reopenings without saving a resize. Ambiguous edits, wrapped annotated lines, unsupported rich-content reflows and unmeasured geometry retain the original strokes rather than guessing their new positions.
- **Handwriting recovery and concurrency protection** - Preserve legacy ink and keep Draw available on measured layouts even when alignment cannot be verified. Existing handwriting remains visible at its original coordinates until an intentional edit adopts the current layout. Clear is available in the normal drawing toolbar; saved ink is conditionally replaced or cleared using its loaded identity. Text-only saves do not discard retained handwriting; stale ink mutations cannot overwrite a newer document.

### Improved

- **Notes editing and drawing performance** - Incremental Markdown decorations, lazy layout measurement, bounded rendering, immutable stroke history and incremental SVG updates reduce unnecessary work. Drawing controls use Lucide tool cursors, selected-color brush previews and stable Live/Draw transitions. On mobile, the Notes drawing toolbar fits into two independently sized rows: tools and brush sizes above, colors and history/clear actions below; desktop controls retain their existing arrangement.
- **Mermaid rendering lifecycle** - Reuse the existing strict renderer, shared per-note limits, lazy loading and theme configuration. Cancel obsolete queued renders, reject diagram configuration frontmatter and defer drawing activation until eligible diagrams have settled.
- **Compatibility and release checks** - Retain Notes ink through supported backup/archive operations, normalize cached editor controls, and qualify drawing, responsive recovery and mobile web artifacts alongside existing regression tests.

### Upgrade notes

- **Legacy Notes handwriting:** The old v1 handwriting format introduced in 3.41.0 no longer forces the Notes editor into Text mode. Live Markdown and inline images follow the server's feature configuration for all stories. Existing strokes remain visible at their original coordinates; alignment may differ when text reflows. Opening a story or saving text alone does not convert its handwriting. Adding or partially erasing handwriting adopts the current measured v2 layout without discarding surviving strokes, using a conditional replacement of the loaded document. A change between plain-text and Live Markdown presentation uses the same adoption behavior. If text is edited after an intentional drawing edit and precise alignment cannot be verified, Save retains the displayed stroke coordinates against the current measured layout rather than requiring the user to discard handwriting. Responsive anchoring remains conservative for unsupported rich-content or multi-line reflow.
- Newly saved layout-bound Notes ink uses document version 2, with optional responsive geometry. Older servers and clients may not understand this data, including ink in otherwise supported backup archives. Keep a complete pre-upgrade backup and use a compatible release to restore newer archives. The database schema and backup manifest format versions are unchanged.

## [3.48.2] - 2026-12-17

### Security

- **Development dependency updates** - Upgrade Vite to `6.4.6` to fix remote code execution in network-exposed development servers (GHSA-p4f5-76q4-ffq7). Update the Capacitor CLI's transitive `semver` lockfile resolution to `7.8.6` to fix denial of service in version-range parsing (GHSA-rfgr-cjwv-66j6).

## [3.48.1] - 2026-12-16

### Security

- **Anonymous Mode backup export (PR #408)** - Fix a deadlock that could make an instance unresponsive during a backup export. Exports now require a `projectSlug` and include only the requested, unexpired anonymous board. Settings sends the current board's slug automatically. Reported by Adam Palmer (CWA Security, GitHub `adam-palmer1`).

## [3.48.0] - 2026-12-08

### Added

- **Opt-in service-account auto-join (PR #405)** - Owners can configure a service identity to join future durable projects as Viewer, Contributor, or Maintainer through Settings, authenticated REST, MCP, or the CLI. The policy is off by default, preserves explicit project memberships and existing roles, covers ordinary creation, Trello import, backup copies, merge destinations, and final Replace/SBZ promotion, and never grants temporary or unpromoted projects. Imported identity resolution completes before any grant. A separate confirmed backfill operation reconciles missing existing-project memberships without enabling or changing future policy; ordinary policy edits and disabling never restore or revoke memberships. Audit records identify policy, explicit backfill and manual grants, include role transitions and actual inserted counts, and REST publishes membership events only after commit. Migration 104 enforces service-identity eligibility in SQLite, with nondestructive migration 105 remediation for databases that had already applied an earlier migration 104.

### Changed

- **Service-account administration and CLI qualification** - The Settings service-account table exposes accessible Owner-only auto-join controls with a Viewer default and Maintainer/non-revocation warnings. The CLI validates roles locally, confirms broad backfills, and reports actual operation results. REST/MCP schemas, all locale catalogs, architecture/API/CLI/audit documentation, and generated web assets describe the same future-policy and explicit-backfill semantics.

## [3.47.0] - 2026-12-07

### Added

- **Optional MCP member images (issue #401, PR #402)** - `members_list`, `members_add`, and `members_updateRole` accept optional boolean `includeImages`. Omitting it or setting it to `true` preserves backward-compatible member-image responses; setting it to `false` omits the `image` property entirely from serialized legacy MCP and JSON-RPC member results while preserving all other member fields, authorization, and mutation behavior. This reduces serialized response size but does not avoid database image retrieval. Contributed by GitHub `jordanfelle`.

## [3.46.2] - 2026-12-06

### Fixed

- **Windows GitHub App credential storage** - Resolve intermittent credential publication failures caused by transient filesystem access errors during directory rename. Preserve protected ACLs, existing credential bundles, and fail-closed behavior while improving diagnostic error reporting.

### Security

- **Open redirect in post-auth and logout return destinations (GHSA-2x9j-wpgv-c82c)** - Return-to sanitizers now reject ASCII C0 controls, DEL, and backslashes in the literal input before trimming and in the percent-decoded path, so encoded TAB and similar values cannot become off-origin navigation. Reported by Zachariah Mithani (AploSec, GitHub `zachariah-mithani`).

## [3.46.1] - 2026-12-06

### Fixed

- **Outlook and Microsoft 365 calendar time zones (PR #393)** - Agenda feeds now resolve Windows `TZID` names through Unicode CLDR territory `001` defaults while retaining IANA, UTC, floating-time and all-day behavior. Malformed or multiple `TZID` values are rejected consistently instead of falling back to the board timezone.

### Security

- **Dependency advisory remediation (PR #393)** - Upgrade production `dompurify` to `3.5.1` (GHSA-hrxw-jjj6-2g2j, GHSA-qm7q-q8h9-jg8q) and regenerate vendored `/vendor/purify.min.js`. Pin patched transitives with npm overrides: web `ws@8.23.1` (GHSA-37g9-w4hg-h9qr via happy-dom); Capacitor CLI `tar@8.1.3`, `cross-spawn@7.1.2`, `glob@14.0.7`, and `minimatch@11.0.10`. The tar pin is required because `@capacitor/cli` still declares `tar@^7.5.3`; remove it when `@capacitor/cli` depends on `tar >= 8.0.2` (or otherwise pulls a patched 8.x). No scanner exclusions were added.

## [3.46.0] - 2026-12-04

### Added

- **Project attachments (issue #390, PR #392)** - A project-owned attachment repository in the story Details | Attachments | References tabs, with Notes directly in Details. Upload, download, copy links, insert Markdown links in Notes, rename and delete using existing project roles. Files are shared by all stories in the project and retained independently of story deletion. Maintainers manage files; eligible assigned Contributors can upload. Authenticated project members can download.
- **Two attachment admission policies** - Restricted mode accepts PNG, JPEG, GIF, TXT, Markdown, CSV, DOCX, XLSX, PPTX, PDF and ZIP. Set `SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES=true` to accept arbitrary non-empty files within the existing safety and resource limits. Neither policy scans for malware. Set `SCRUMBOY_ATTACHMENTS_ENABLED=false` to disable interactive attachment access without deleting retained data or disabling backup recovery.
- **Compact attachment browser** - Fetch only when the Attachments tab opens; reuse bounded dialog-scoped metadata and query caches for local complete-repository filtering/sorting and immediate cached candidates during authoritative Unicode search. Query-specific pagination, stale-response protection and mutation invalidation remain enforced. Rows start collapsed and expand one inline action toolbar beneath the selected row. Dates expose full local 12-hour timestamps; right-click or the row menu copies file details. Narrow screens use stacked controls and compact rows.
- **Project-scoped uniqueness** - Duplicate exact bytes (SHA-256) and Unicode-normalized, case-folded filenames are rejected, including concurrent uploads and conflicting renames. Identical files may belong to different projects. Localized conflict messages identify the existing filename; no files are silently overwritten.
- **Attachment-aware backup archives** - `.sbz` format 1.5 includes every project attachment, even unreferenced files. Logical imports verify metadata and exact bytes, mint fresh UUIDs and remap canonical relative Markdown attachment links. Versions 1.3 and 1.4 remain readable; compatible plain JSON exports stay at format 1.2.

### Security and upgrade notes

- Attachments are stored under extensionless UUID paths and served only as authenticated forced downloads with restrictive headers. Project ownership, size limits, shared storage quotas, integrity checks and bounded admission remain mandatory in both file-type policies.
- Older releases cannot import 1.5 archives. Full-instance disaster recovery must preserve the database, assets and attachment blob roots together.
- Unreleased development databases containing duplicate attachments must be cleaned up before migration 103. The migration rejects conflicts atomically rather than deleting or merging files. No previously released migration is changed.

## [3.45.0] - 2026-11-27

### Added

- **Service-account administration in Settings (PR #388)** - Owners and Admins manage non-interactive identities from Settings → Users in a dedicated Service accounts section. Create and list accounts (Owner or Admin); mint tokens (Owner only); list and revoke tokens (Owner or Admin); delete accounts (Owner only). Minted credentials return plaintext once with `Cache-Control: no-store`. REST routes wrap the same store authorization matrix as the MCP `admin_*Service*` tools.
- **Service-account admin REST** - `GET`/`POST` `/api/admin/service-accounts`, `DELETE` `/api/admin/service-accounts/{id}`, `GET`/`POST` `/api/admin/service-accounts/{id}/tokens`, and `DELETE` `/api/admin/service-tokens/{tokenId}` with cursor pagination (`limit`, `nextCursor`).

### Improved

- **User Management table lists humans only** - Service accounts remain on `/api/admin/users` (with `isService`) for identity pickers and membership UIs, but the Settings human table filters them client-side now that they have their own section.
- **Service-token mint dialog resilience** - Matches personal API-token patterns: duplicate-submit prevention, successful mint separated from failed refresh, best-effort revoke when a 2xx mint lacks usable plaintext, teardown that cannot reopen stale dialogs or expose secrets to another session, and one-time plaintext display with clipboard fallback.

### Security

- **Service-account REST transport redacts unexpected internals** - Typed validation, conflict, authorization, not-found and storage-budget failures stay client-visible; unexpected errors return `INTERNAL` without classifying by message text. Server logs retain `formatErrorWithCause` diagnostics. Fault-injection and containment tests cover human-token isolation, Admin revoke, CSRF on mutations, and credential stop after revoke or account deletion.

## [3.44.3] - 2026-11-26

### Fixed

- **Validation errors explain the rule that was broken (PR #387)** - Rejected input now says what to fix instead of "Please check the request and try again." Covered: todo title, body and tag count, due-date range, estimation points, project, sprint and workflow-column names and the 12-column limit, slugs and colours, custom-field definitions and values (with the 25-field limit), calendar and agenda settings, tag-filter limit, reserved publication slugs, Wall note, note-length and connection limits, due-reminder lead time, and project-name-without-a-slug. Conflicts that used to read only "Conflict" now say why (email already in use, already a member, sole maintainer, owns projects, custom-field key exists). The API gains `error.details.reason` for these cases and structured parameters such as `error.details.max` (for example `too_many_tag_filters` and custom-field number range). MCP also forwards safe `max` details for number-range failures.
- **Character limits count Unicode code points** - Backend limits use `utf8.RuneCountInString`. The SPA uses a shared code-point limiter (with localized feedback) instead of HTML `maxlength` on affected inputs, validates at mutation boundaries, and keeps over-limit text until corrected. Notes image/drawing reservations account in code points. The PWA install cache includes `unicode-limits.js`.
- **Custom-field numbers state both bounds** - Values must be finite and have an absolute value strictly less than 2^53; the localized message interpolates `{max}` from API details.
- **Backup/import validation names the rejected record** - Preview and import failures return stable `import_*` reason codes with structured parameters. Machine `rule` codes are localized through `errors.importRules.*`. Hostile names stay plain text; unexpected internals are redacted (`import_internal_redacted`) at store and transport boundaries.
- **Validation-reason locale ratchet uses Go AST** - Emitted reasons are discovered with `go/ast` (including multiline `writeValidationError`, `PAYLOAD_TOO_LARGE` `writeError` patterns, and store `Reason*` constants). Dual-category emissions require both locale keys. The exemption list is not expanded.
- **Validation message catalogs completed** - New and revised validation/conflict/import strings (including `invalid_created_by_user_id` and import rule registry keys) are present across all 24 locale catalogs with placeholder parity.

## [3.44.2] - 2026-11-26

### Added

- **Editable story creator attribution (PR #381)** - Project Maintainers can correct an existing story's creator using the pencil beside its creation timestamp in the Edit Todo dialog, the REST API, MCP `todos_update`, or `scrumboy-cli todo update --creator <id|me>`. Existing users can be selected without adding them to the project. Corrections are audited, do not grant membership or edit permissions, and do not independently trigger creator-specific notifications. Pending creator notifications are checked against current attribution and project access before delivery.

## [3.44.1] - 2026-11-25

### Fixed

- **Trello label import (PR #385)** - Fixed board imports failing on labels containing unsupported characters, excessive length, or duplicate names. Label names are adjusted when necessary while preserving distinct labels, colors and card associations. Import previews now warn when label names require adjustment.

## [3.44.0] - 2026-11-25

### Added

- **CLI inline-image commands (PR #380)** - `scrumboy-cli asset get|put|copy` download, upload and copy inline images between projects (for example to move a todo to another board). They use new bearer-only `GET /mcp/assets/{uuid}` and `POST /mcp/assets/{projectSlug}` routes that reuse the existing image access rules, limits and rate limits; the OAuth token stays bound to the `/mcp/rpc` resource and the session cookie is not accepted on them. Downloads are sent with `Cache-Control: no-store`. `--todo N` authorizes a Contributor's upload against a todo they may edit; uploads never change a todo body, and an image no body embeds is removed after about seven days.

### Security

- **OAuth grants now cover inline images** - OAuth access tokens carry no scopes, so an MCP client already authorized for `/mcp/rpc` can also download and upload images on `/mcp/assets/*` for every project the user can access. Revoke a client's grant to remove that access.

## [3.43.1] - 2026-11-24

### Fixed

- **Actionable invalid-tag messages (PR #378)** - Rejected tag names now explain the rule instead of only "Please enter a valid tag": "Tags: max 32 chars; letters/numbers, spaces, hyphens." This applies to both `invalid_tag` and `invalid_tag_name` and matches the server's canonicalization, where spaces become hyphens and punctuation such as `_` is rejected.
- **Toasts visible above open dialogs** - Toasts raised while a modal dialog is open, such as a rejected tag when saving a todo, now appear above the dialog instead of dimmed behind its backdrop. Browsers without the Popover API keep the ordinary fixed-position toast.
- **Toast lifetime and wrapping** - A new toast replaces the current one and gets its own full display time instead of being dismissed early by the previous toast's timer. Long messages now wrap on narrow screens instead of being cut off with an ellipsis.

## [3.43.0] - 2026-11-24

### Added

- **Instance-owned GitHub App integration** - Full Mode instance administrators can connect a GitHub App they own, discover the repositories granted to that installation, and associate selected repositories with individual Scrumboy projects. The architecture has no shared Scrumboy.com relay or centrally managed GitHub App.
- **GitHub issue and pull-request references** - New and existing stories have a dedicated References tab that can browse open/closed issues and pull requests from project-linked repositories, filter results by title, and attach read-only references. Project, repository and role boundaries are enforced server-side; Viewer access remains read-only.
- **Signed GitHub webhook reconciliation** - Optional GitHub webhooks verify the raw-body HMAC signature before parsing, deduplicate delivery IDs, use a bounded durable inbox with leases/retries/dead-letter recovery, and reconcile repository metadata without silently deleting project or card references when GitHub access disappears.
- **GitHub notification automations** - Project Maintainers can create disabled-by-default rules for supported issue and pull-request events, preview them safely, enable future verified-event execution, and inspect recent matches, notification history and transition audits. Rules create in-app notification records only; they do not modify GitHub, cards or public-board visibility.
- **Self-hosted GitHub App onboarding foundation** - Owner-only GitHub App Manifest enrollment, protected credential persistence, restart recovery and no-restart runtime activation are included alongside the existing manual App ID/PEM/secret configuration. A clean-instance live wizard smoke test remains tracked separately in issue #371 and is not required for the manually configured runtime.
- **Guest system role** - Owners can assign a Guest role for people who need Viewer access to assigned regular boards while retaining temporary-board collaboration. Guests cannot create regular boards.

### Security

- **Managed GitHub credentials** - Guided App private keys and webhook secrets stay outside SQLite. Managed bundles use restrictive POSIX permissions and, on Windows, a protected DACL granting access only to the current user, SYSTEM and Administrators; insecure/corrupt bundles fail closed. Dedicated Windows CI and protected backup/restore tests cover this path.
- **Automation and tenant boundaries** - Webhook admission, repository ownership, project association, rule version/activation time, repository availability and installation state are rechecked before execution. Replayed deliveries, stale leases, disabled/edited rules and revoked repository access cannot create duplicate or stale notifications.

## [3.42.6] - 2026-11-23

### Improved

- **Agenda daylight-saving guidance (issue #367)** - Board timezone settings now explain that regional timezones automatically follow daylight saving transitions and offer a one-click way to set the board timezone from the current device. This remains a shared board setting, with no manual DST toggle or schema change.
- **Cross-transition calendar coverage** - Added a regression test confirming that weekly ICS meetings retain their local wall-clock time while their UTC offset changes across spring-forward.

## [3.42.5] - 2026-11-23

### Fixed

- **Web Push endpoint and outbound delivery controls** - New subscriptions must use valid public HTTPS endpoints; existing endpoints are screened again before delivery. Push requests use a dedicated bounded HTTP client with safe address resolution, direct public-IP dialing, and no redirects or ambient outbound proxies. Well-known and local-use NAT64 translation ranges are excluded.
- **Subscription lifecycle resilience** - Delivery failures, DNS or TLS errors, blocked destinations, and nonterminal HTTP responses retain the subscription. Only push-service `404` and `410` responses remove expired subscriptions; endpoint-bearing errors are excluded from logs. Existing subscriptions remain removable through the unsubscribe API.
- **Browser subscription recovery** - Existing browser subscriptions are re-registered at sign-in to heal missing server records, and failed new registrations clean up locally created subscriptions.

## [3.42.4] - 2026-11-22

### Fixed

- **Temporary-board tag deletion scope** - ID-based tag deletion now validates the target against the resolved project before removing tag rows or associated todo-tag relationships. Tag IDs outside the requested board return `404 Not Found` without modifying data. Association checks and deletion run in one transaction, preserving existing anonymous-board and personal-tag ownership rules.
- **Tag deletion regression coverage** - Added store and HTTP tests for cross-project ID handling, successful same-board deletion, association preservation, transaction rollback, and refresh-event behavior.

## [3.42.3] - 2026-11-17

### Fixed

- **Card footer layout on narrow cards** - The desktop footer is a
  two-column grid again (`1fr auto` with a `fit-content(65%)` badge cap),
  so badges wrap instead of squeezing tags into one-character columns or
  overflowing the card. On mobile (≤767px) tags and badges use separate
  full-width rows, and empty tag/badge containers are hidden with `:has()`
  (the template leaves whitespace that defeats `:empty`). Part of #360.
- **Mobile-only Select control** - The board's text Select button is now a
  Lucide `copy-check` floating action button, pinned to the viewport
  bottom-right on viewports ≤620px and hidden on desktop. It keeps the
  existing `aria-pressed` selection highlight, exits select mode when
  crossing to desktop widths, and stays clear of the bulk-selection
  toolbar. Part of #360.
- **Responsive regression coverage** - New Playwright suites:
  `board-select-icon` (select icon, FAB anchoring and toolbar
  coexistence, viewport crossing, desktop modifier clicks),
  `card-footer-tags-badges` (12 width/audience footer geometry cases)
  and `wall-story-pin-footer` (Wall pin footers at fixed 280px width).
  Part of #360.

## [3.42.2] - 2026-11-16

### Added

- **`todos_listArchived` MCP tool and `scrumboy-cli todo archived`** - list a
  project's archived stories, newest archived first, in cursor-paginated pages
  (`--limit`, `--cursor`, `--all`), matching `GET /api/board/{slug}/archive`.
  Part of #357.

## [3.42.1] - 2026-11-16

### Fixed

- **Tag pill text contrast** - Tag pills drew their text in the tag's own
  colour on a 12.5% tint of the same colour, so light colours (yellow, pale
  pink) were unreadable in the light theme and very dark colours in the
  dark theme. Tag text now keeps the tag hue but steps it toward the theme
  text colour until it reaches WCAG AA (4.5:1) on the pill background
  (`readableTagTextColor()`), with border and tint unchanged. Applies to
  member tag pills, omni-bar pills, archive rows, dashboard status pills,
  the todo tag editor and bulk edit. Fixes #361.

## [3.42.0] - 2026-11-13

### Added

- **`scrumboy-cli` command-line client** - `cmd/scrumboy-cli`: list, get,
  create, update, move, link, archive and delete todos, view boards, manage
  projects, sprints, tags, members, workflow columns, priorities, custom
  fields, webhooks, metrics and admin, and call any tool with
  `scrumboy-cli tool`. It signs in with `sb_` API tokens (`POST /mcp`) or
  OAuth in the browser (`auth login --oauth`, `/mcp/rpc`), and shares no code
  with the server. Release builds (linux/darwin/windows, amd64/arm64),
  checksums and a Homebrew formula are attached to each GitHub Release by
  `.github/workflows/cli-release.yml` once every binary has passed a native
  smoke test; the archives are reproducible and published assets are never
  replaced. See [docs/cli.md](docs/cli.md).

### Security

- **Validation error details** - Drop an unneeded map capacity hint in
  `internal/httpapi` flagged by CodeQL (`go/allocation-size-overflow`). No
  behavior change.

## [3.41.2] - 2026-11-12

### Added

- **`admin_updateUser` MCP tool** - Owners can change a user's display
  name and/or email (e.g. after a rename). Email is normalized and
  validated like user creation, an address already in use is rejected
  with `CONFLICT`, and service accounts cannot be changed. Sessions,
  OIDC links and memberships are keyed by user id and are unaffected.

## [3.41.2] - 2026-11-12

### Added

- **`admin_updateUser` MCP tool** - Owners can change a user's display
  name and/or email (e.g. after a rename). Email is normalized and
  validated like user creation, an address already in use is rejected
  with `CONFLICT`, and service accounts cannot be changed. Sessions,
  OIDC links and memberships are keyed by user id and are unaffected.

## [3.41.1] - 2026-11-11

### Security

- **Go 1.26.11 toolchain** - Bump the `go.mod` toolchain from `go1.26.10`
  to `go1.26.11`. No behavior change.

## [3.41.0] - 2026-11-11

### Added

- **Story Notes handwriting** - A pencil toggle beside the Notes
  Write/Preview tabs turns on a transparent ink surface directly over
  the Notes editor, with pen, highlighter, stroke eraser, colours,
  sizes, undo/redo, and clear. With drawing off, typing and selection
  work normally and the ink stays visible. Ink is stored in CSS pixels
  relative to the Notes content, scrolls with the document, works on
  empty Notes and over images, and is independent of browser zoom; if
  the Notes width later differs from the width it was drawn at, the
  ink keeps its position and a notice says so. Ink is saved with the
  Story in the same transaction (Cancel discards it, a failed save
  persists nothing) in a new `todo_notes_ink` table (migration 089),
  needs no Markdown reference, and is shown read-only to viewers and
  on published public boards.
- **Wall drawing** - The Wall gains a draw mode with pen, highlighter,
  and eraser. Strokes are stored in world coordinates on the Wall
  document (migration 088), stay aligned through pan and zoom, render
  above every note, story, and connector, and are committed through a
  durable queue that keeps strokes after failed saves (with retry or
  discard), guards closing with unsaved ink, and ignores late
  responses from a previously opened Wall.
- **Wall on mobile** - The Wall entry point is now available on mobile
  viewports, including touch drawing.
- Stored image annotations and standalone drawing blocks (migration
  087) continue to render in Notes, previews, and public views.

### Changed

- **Backup archive format 1.4** - `.sbz` exports are stamped `1.4` and
  carry Story drawings, Notes ink, and Wall drawings. `1.3` archives
  still import; older Scrumboy versions reject `1.4` archives
  explicitly rather than dropping drawings. JSON exports stay `1.2`
  and drawing-bearing exports are routed to `.sbz`. Merge imports
  replace a Story's Notes ink only when the archive carries ink for
  that Story.

### Configuration

- `SCRUMBOY_DRAWING_ENABLED` and `SCRUMBOY_WALL_DRAWING_ENABLED`
  (default on) hide the drawing UI and reject new drawing writes when
  set off; stored drawings and ink are never deleted.

## [3.40.7] - 2026-11-09

### Added

- **Opt-in durable webhook delivery for `todo.created`** -
  Subscriptions created with `deliveryMode: "durable"` (REST
  `POST /api/webhooks` or MCP `webhooks_create`) now persist one
  `webhook_deliveries` row per webhook/event pair in the main SQLite
  database (migrations 085-086) and retry through a durable worker
  instead of the in-memory best-effort queue; no global flag is
  required. Durable subscriptions must subscribe to exactly
  `todo.created` (`*` and all other event types are rejected at
  registration); omitted mode and existing subscriptions remain
  `best_effort`, and all other event types remain best-effort only.
  The worker claims at most four due rows under a two-minute lease,
  re-reads the destination/secret and rechecks eligibility before
  every send, reserves at most eight HTTP-attempt slots per row, and
  classifies 408/429/5xx and network/DNS timeouts as retryable and
  other 4xx, every 3xx/redirect, and SSRF-forbidden destinations as
  terminal; receivers must deduplicate on the retained event `id`.
  Storage is bounded (64 KiB canonical body, 500 active rows per
  webhook, 10,000 active / 50,000 retained rows globally, 128 MiB
  active / 256 MiB retained payload, 24-hour pending/leased lifetime,
  7-day delivered and 30-day failed/skipped retention with bounded,
  restart-safe cleanup and no `VACUUM`). Durability begins only when
  the delivery-row insert commits after the todo mutation commits, so
  this is a post-commit durable queue, not a mutation-atomic outbox.
  See `docs/webhooks.md`.

### Security

- **Authorization fencing for durable deliveries** - Each subscription
  carries an `authorization_generation` (migration 085) advanced when
  the owner's delivery-eligible project membership is removed or
  downgraded. Pending rows capture the generation at admission and are
  skipped permanently under a stale generation, including after the
  owner is re-added; only events captured under the new generation
  can be sent. Owner, webhook, and project deletion cascade pending
  work away, and stored diagnostics are limited to a bounded error
  category and optional HTTP status, never the URL, secret, or body.

### Fixed

- **Asynchronous durable fanout** - `todo.created` subscription IDs
  and authorization generations are captured synchronously after the
  SSE consumers run, while body persistence stays asynchronous and
  bounded to 16 concurrent admission tasks; saturation is an explicit
  logged durability failure rather than an unbounded queue or a
  fallback to the in-memory queue, and other event types retain
  asynchronous matching with no synchronous database dependency.

## [3.40.6] - 2026-11-08

### Added

- **Service accounts with MCP provisioning and credential lifecycle (issue #319, slices 1-2)** -
  Service identities are `users` rows with `is_service = 1` (migration 080):
  they never authenticate interactively, hold no instance authority, and
  reach projects only through explicit membership; interactive credential
  paths exclude them, and the legacy `owner` member role can never be
  assigned to them (migration 081). New MCP tools
  `admin_createServiceAccount`, `admin_listServiceAccounts`,
  `admin_deleteServiceAccount`, `admin_createServiceToken`,
  `admin_listServiceTokens`, and `admin_revokeServiceToken`: only the system
  Owner may mint credentials, while Admins may manage accounts but cannot
  mint. Token provenance is recorded by migration 082, and setting
  `SCRUMBOY_INSTANCE_AUDIT_ENABLED` opts in to a dedicated append-only
  `instance_audit_events` stream (migration 083) that commits
  transactionally with the mutation and never stores credential material.
  Deleting an account refuses while it holds a sole surviving Maintainer
  role, and revocation stops later authentication at commit. See
  `docs/architecture/service-accounts.md` and `docs/mcp.md`.
- **MCP webhook management with service-account delegation (issue #319, slice 3)** -
  `webhooks_create`, `webhooks_list`, and `webhooks_delete` over both MCP
  transports. A project Maintainer may register a webhook owned by an
  explicitly assigned service-account member (Viewer or higher); registration
  authority and delivery authority stay separate, and eligibility is
  rechecked before enqueue and before every send attempt. Registrar
  provenance is recorded by migration 084. A Maintainer may delete a
  service-owned subscription over MCP; REST deletion stays owner-only. See
  `docs/webhooks.md`.

### Security

- **Service-token issuance hardening** - The plaintext service-token secret
  from `admin_createServiceToken` is delivered exactly once in the JSON-RPC
  content text; `structuredContent` carries only metadata plus a
  `tokenDelivery` pointer. Service-account creation/deletion and token
  issuance/revocation write `instance_audit_events` (when enabled) from
  every deletion path, keyed on stable public IDs; human-account deletions
  emit no service events, and the stream never contains credential material.
- **Webhook ownership enforcement and cross-owner destination redaction** -
  REST webhook deletion is owner-only; the delegated Maintainer-may-delete
  permission for service-owned subscriptions is MCP-only. `webhooks_list`
  returns the complete destination URL only to its owner; cross-owner
  Maintainer rows carry a host-level `destinationPreview` with
  `destinationRedacted: true` and never disclose userinfo, path, query, or
  fragment. See `API.md` and `docs/webhooks.md`.

### Fixed

- **Todo-dialog focus theft** - The deferred focus frame no longer pulls
  focus away from a dialog field the user already chose; it only applies
  when focus is still on the dialog or its Close button.

## [3.40.5] - 2026-11-04

### Security

- **Capacitor glob/minimatch advisories** - Refresh
  `mobile/capacitor/package-lock.json` so `@capacitor/cli`'s transitive
  `rimraf` resolves to `6.1.4` (`glob@14.0.3`, `minimatch@11.0.4`), clearing
  GHSA-3g3m-2fjr-6pw4 and GHSA-g3hv-75wg-m249. Direct Capacitor package
  versions unchanged.

## [3.40.4] - 2026-10-28

### Security

- **go-jose JWK RSA DoS** - Bump `github.com/go-jose/go-jose/v4` to
  `v4.1.6` (GHSA-mgcc-cww5-fp2q / CVE-2026-116587). Crafted RSA parameters
  in untrusted JWKs could consume excess CPU during validation; the patched
  release caps accepted RSA modulus size.

### Fixed

- **Docs markdown-it pin** - Sync `docs/markdown-and-mermaid.md` to
  `markdown-it@14.3.3`

## [3.40.3] - 2026-10-28

### Security

- **Anonymous-board abuse protection** - Optional JSON policy
  (`SCRUMBOY_ABUSE_POLICY_FILE`) with default-on process-local multi-budget
  admission for anonymous board creation (hourly and daily per-IP and
  instance windows), expiring-board mutations, anonymous imports, and
  anonymous backup exports. Numeric `/api/todos/{id}` mutations and
  `PATCH /api/projects/{id}` are closed on expiring boards; rename and
  authenticated temporary-board image updates use `PATCH /api/board/{slug}`
  with the previous owner authorization. Import record-count ceilings apply
  to anonymous/expiring-board operations only (authenticated durable-library
  restore is uncapped by those ceilings), stay on when request throttling is
  disabled, and JSON `targetSlug` imports authorize the board before atomically
  charging import plus per-IP/per-board mutation budgets.   REST owner-only
  mutations (name and image on creator-owned temporary boards, settings, claim,
  workflow, priorities, custom fields, sprints) and MCP/Agora mutations admit
  after access/Prepare so unauthorized 401/403/404 responses do not consume
  per-IP, burst, or per-board budgets. Creator-less anonymous slug rename and
  other link-holder slug writes still admit after slug access. `recover-owner`
  dispatches before `SCRUMBOY_ABUSE_POLICY_FILE` is loaded; HTTP startup still
  fail-closes on a missing or invalid configured policy file.

## [3.40.2] - 2026-10-28

### Security

- **2FA recovery and challenge atomicity** - Recovery-code consumption,
  TOTP/recovery login completion, OIDC recovery-proof identity linking,
  recovery-code regeneration, and challenge attempt limits now run in
  atomic store transactions bound to the verified proof identity, so a
  proof cannot be reused across concurrent requests or applied to a
  different account.

### Changed

- **Application-service convergence** - REST and MCP custom-field
  mutations, and admin password-reset orchestration, now go through
  application services. No API or behavior change.

## [3.40.1] - 2026-10-24

### Security

- **happy-dom and undici advisories** - In `internal/httpapi/web`, bump
  `happy-dom` to `^21.0.4` (GHSA-834v-8h66-3h79) and the `undici` npm
  override to `7.30.1` for jsdom (GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472,
  GHSA-xjj6-f33q-929c). Dev/test tooling only; no production runtime
  dependency change. Dependency security regression tests extended; no new
  scanner suppressions.

## [3.40.0] - 2026-10-23

### Added

- **Typed custom fields on todos** (#324) - Maintainers define per-project
  fields of type `text`, `url` (http/https only) or `number` (max 25 per
  project). Values are set sparsely through `todos_update`
  `patch.customFields` / REST `PATCH .../todos/{localId}` `customFields`
  (`null` clears a field, omitted fields are untouched), applied atomically with
  the rest of the update, and returned as `customFields` on `todos_get` and the
  todo REST projection. New MCP tools `customFields_list`,
  `customFields_create`, `customFields_delete` and REST routes
  `GET|POST /api/board/{slug}/custom-fields`,
  `DELETE /api/board/{slug}/custom-fields/{key}`. Migration
  `079_add_custom_fields.sql`. Values can also be given on `todos_create` /
  `POST .../todos`, appear on board, search-free lane and archive reads, and
  round-trip through backup export/import (`customFields` on projects and
  todos; backup format unchanged, absent when unused). In the web UI,
  maintainers manage fields under **Settings > Custom fields**, the todo dialog
  edits values, and cards show them as small badges (URLs by host).

## [3.39.1] - 2026-10-22

### Security

- **Go 1.26.10 toolchain and frontend dependency advisories** - Pin the
  toolchain to `go1.26.10` (GO-2026-6809, `crypto/x509`) and the Docker
  builder to `golang:1.26.10-alpine` (by manifest digest). In
  `internal/httpapi/web`, pin `dompurify` to `3.4.17` and `markdown-it` to
  `14.3.3`, and the dev-only `vite` to `6.4.4` and `vitest` to `4.1.12`
  (including `@vitest/mocker`). Vendored browser bundles (including Mermaid's
  bundled DOMPurify) updated. No new scanner suppressions; no
  behavior change.

## [3.39.0] - 2026-10-22

### Added

- **Images in story notes** - In Full Mode with Markdown notes on (both the
  default, see **Changed**), editors can paste or drop PNG, JPEG and GIF
  images (up to 10 MB) into the notes. Images are stored under
  `DATA_DIR/assets/` as `![alt](/api/assets/{uuid})`, without re-encoding and
  with EXIF/GPS metadata removed.
  - Images appear in place in the notes editor (CodeMirror 6, about 85 KB
    gzipped). Select one to resize it proportionally with its bottom-right
    handle or **+**/**-**, or remove it with Delete; undo and redo work as
    usual.
  - A resized image stores its width in the alt text
    (`![screenshot|480](...)`); the rest of the note is left untouched.
  - Uploads follow the story's edit permissions. Public visitors see only
    images embedded in a non-archived story of a published board. Unused
    images are removed after about 7 days, and per-project and per-instance
    storage budgets apply. See `docs/inline-images.md`.
- **`.sbz` backups with images** - Project exports whose stories embed images
  download as a `.sbz` archive (backup JSON format 1.3 plus image files);
  image-free exports stay JSON 1.2. Archive import supports Replace, Merge and
  Create copy, mints new image ids and rewrites only image destinations in
  notes (including entity-encoded or escaped ones); an archive whose embedded
  images cannot all be restored, or whose image shares a reference definition
  with an ordinary link, is rejected before anything changes. The
  exported image list is derived from the exported notes, and archive uploads
  are admitted (one per user, two per server, rate-limited) before any bytes
  are stored. The Android app refuses image backups and JSON backups over 8 MB with
  a message instead of attempting the transfer.

### Changed

- **Markdown preview, Mermaid diagrams and inline images are now on by default
  in Full Mode** - Fresh Full Mode installations get all three without any
  configuration. Existing installations that upgrade with
  `SCRUMBOY_MARKDOWN_NOTES_ENABLED`, `SCRUMBOY_MERMAID_NOTES_ENABLED` and
  `SCRUMBOY_INLINE_IMAGES_ENABLED` unset gain them too. Installations with an
  explicit `=0` (or `false`/`off`/`no`) keep that feature off.
  - Each feature can be turned off independently with its variable. Mermaid
    and inline images depend on Markdown, so `SCRUMBOY_MARKDOWN_NOTES_ENABLED=0`
    turns off all three. An unrecognized value turns that feature off and logs
    a startup warning.
  - Existing story notes are not migrated or rewritten by this change.
  - Image files are stored under `DATA_DIR/assets/` and must be included in
    instance-level backups. Exports of projects whose stories embed images are
    `.sbz` archives instead of JSON.
  - Other restrictions are unchanged: images are never available on temporary
    boards or in Anonymous Mode, and the Android app still cannot export or
    import image backups. In Anonymous Mode, Markdown preview and Mermaid now
    also default on.
  - `scrumboy.env.example` leaves the three variables commented out, and the
    stock `docker-compose.yml` forwards them so they can be set to `0`.
- **Crashed Replace imports are cleaned up on restart** - Invisible staging
  projects left by an interrupted Replace import (and their image files) are
  removed after the next restart, whether or not inline images are enabled.

### Upgrade notes

- Markdown preview, Mermaid and inline images turn on at upgrade unless the
  instance sets them to `0` (see **Changed**). Before upgrading, check that
  backups cover `DATA_DIR/assets/` and that the reverse-proxy limits below are
  in place, or set `SCRUMBOY_INLINE_IMAGES_ENABLED=0`.
- Migration `078` adds the `project_assets` and `todo_assets` tables (additive;
  applied automatically). Older binaries can run against the upgraded database,
  but image references edited while downgraded are re-checked on the next start.
- Instance backups must include `DATA_DIR/assets/` from the same backup as the
  database; see `docs/recovery.md` for consistent offline and online procedures.
- Reverse proxies need to allow about 11 MB request bodies for image uploads,
  and about 520 MB for `.sbz` imports.

## [3.38.10] - 2026-10-19

### Added

- **Board bulk selection: range select, select all, and touch select mode** -
  Ctrl/⌘+click multi-select gains **Shift+click** range selection (inclusive
  range from the last-clicked card, lane by lane in on-screen order),
  **Ctrl/⌘+A** and a **Select all (N)** bar button that select every card
  currently shown, and a **Select** toggle above the board for touch users
  (checkboxes on cards, plain-tap toggling, **Done** to exit). Select all
  respects board filters (tags, search, sprint, assignee, priority) and skips
  lanes hidden by the mobile tab strip; the selection is pruned to the
  rendered board after re-renders and filter changes. The bulk bar appears
  from the first selected card with **Clear**, a count of matching todos not
  yet loaded (lanes with "load more"), and **Esc** clears the selection.
  Frontend-only; no API, authentication, or data-projection change.

### Fixed

- **Bulk selection lifecycle and accessibility hardening** - The bulk bar
  refreshes after every render (load-more, realtime additions), select all is
  additive and disabled only when every shown card is selected, and
  Clear/Esc keep select mode while cards remain selected. Shift+mousedown no
  longer starts a native text selection, and selected cards expose
  `aria-pressed` kept in sync with highlight state. The bulk edit dialog
  ignores duplicate submits and checkbox churn while an apply is in flight.
  Viewers remain single-select: modifier clicks open one todo for them.

## [3.38.9] - 2026-10-18

### Fixed

- **Unicode tag names** - Tags now use one NFC Unicode contract across REST,
  MCP, authenticated and temporary boards, public filters, VoiceFlow, Trello,
  and backup/import. Unicode letters, numbers, and combining marks are accepted
  with a 32-code-point limit; unsafe controls, format characters, punctuation,
  symbols, and emoji remain rejected. NFC-equivalent spellings share one durable
  logical identity without destructively rewriting historical tag rows. Browser
  matching no longer substitutes JavaScript full-case mappings for a different
  server identity, and temporary-board VoiceFlow choices use server canonical names.

## [3.38.8] - 2026-10-15

### Changed

- **Member board sprint filter** - The Omni sprint section now offers only
  **Scheduled** and **Unscheduled** instead of one option per named sprint.
  A numeric sprint deep link still works: it appears as an extra
  already-selected option, and picking the already-selected sprint clears
  the filter. The section stays hidden while the board has no sprints and
  no sprint filter is active, and the legacy `assigned` value is treated
  as `scheduled`. No board API or filter-URL change.
- **Omni sprint discovery** - Typing in authenticated board Omni search now
  offers matching named sprints alongside tags using exact, prefix, and
  substring matching. Sprint suggestions use the loaded project vocabulary,
  distinguish duplicate names with their project-local number, and remain
  available on empty or filtered boards. Selecting one replaces `sprintId`,
  clears pending text search without disturbing tags, priority, assignee, or
  sort, and shows a removable Sprint pill on desktop and mobile. Numeric deep
  links get a safe fallback pill before sprint metadata loads, while guarded
  async refreshes update names without restoring stale cross-project data.
- **Public board sprint deep links** - The public filter popover now offers
  priority tiers only; an active sprint-number deep link is shown as a
  pinned, clearable pill in the Omni row (labeled with the sprint name once
  loaded) instead of a popover section. Clearing the pill returns the board
  to all sprints. No public API or data-projection change.

## [3.38.7] - 2026-10-15

### Added

- **Public board parity with the member board** - Public read-only boards now
  share the member board's presentation building blocks instead of maintaining
  parallel implementations. Sprint and priority filtering moved from separate
  dropdowns into the shared search filter panel (numbered sprints and published
  priorities only, matching the public API contract). Tag filtering uses the
  Omni interaction model: type-ahead suggestions, pinned pills with per-tag
  removal, a scrollable candidate rail with chevrons on desktop, and
  suggestion pills on mobile. Cards, columns, and mobile lane tabs render
  through the same shared content builders as member cards, with public-only
  contrast styling for tag text. No public API, authentication, or data
  projection changes; no private data reaches public pages.

### Fixed

- **Public board mobile card overflow** - Tag-heavy cards and long unbroken
  tag names no longer overflow their card or overlap the next card in the
  mobile lane. Cards keep their content height inside the scrolling list, and
  long tags wrap inside the pill. The tag-wrap rule is scoped to board cards
  so Wall story pins are unaffected.

## [3.38.6] - 2026-10-15

### Added

- **Todo due dates and "due soon" reminders** - A todo can carry an optional
  `dueAt` (RFC 3339, UTC). It is settable in the todo dialog, on REST board
  create/PATCH (`dueAt`; omitted preserves, `null` clears) and through MCP
  `todos_create` / `todos_update`, appears on every todo payload and on board
  cards (red once overdue, never for cards in a done column), and survives
  backup export/import (`dueAt`, omitted when unset). A background scheduler
  fires **one** reminder per due date when the todo enters its lead window
  (default **24 hours**, configurable instance-wide with
  `GET/PUT/DELETE /api/admin/settings/due-reminder`; `0` disables). Changing
  `dueAt` or reassigning the todo starts a new cycle. Delivery: a `todo.due_soon`
  webhook event and an email to the assignee (reusing the "Assigned to me"
  category behind the master opt-in). Done, archived and temporary-board todos
  never fire, and a due date already in the past when first seen is marked
  without a notice.
  Includes migration `077_add_todo_due_at.sql`. See `docs/notifications.md`
  and `docs/webhooks.md`.

- **Due-soon sorting** - Added **Due soon** to the existing Search todos →
  Sort menu. Todos are sorted within each workflow column by ascending due
  date, placing overdue items first, upcoming deadlines next, and undated
  items last. Sorting uses stable ID tie-breaking and supports paginated
  loading, existing board filters, and persisted sort preferences. Manual
  same-column reordering is disabled while this sort is active, but
  cross-column dragging remains available. REST board queries and MCP
  `board_get` also support `sort=due`.

- **Overdue indicators** - Overdue board cards display a small red **!**
  immediately left of the drag handle. Hovering over the indicator on desktop
  shows the complete due date (e.g. `Fri, Mar 13th 2026`), with an accessible
  description for assistive technologies. Opening an overdue todo displays
  **Overdue** in red, centered in the dialog header between the title and
  updated timestamp. Indicators are suppressed for completed and archived
  todos, respect custom workflow columns marked as done, and update when
  the due date or workflow status changes.

### Fixed

- **Due-soon email authorization** - The reminder email re-resolves the todo,
  project, recipient membership/role, stable user id, and preferences from
  current state before enqueue and again on every send attempt, instead of
  trusting the event payload; stale or unauthorized candidates send nothing.
- **Public-board refresh on private-only todo changes** - Assignee and due-date
  updates no longer invalidate public-board consumers; only public-projection
  changes do.
- **Archived list and merge-import reminders** - The archived-todo list keeps
  `dueAt`, and merge-import re-arms the reminder when the assignee changes.

## [3.38.5] - 2026-10-14

### Added

- **MCP todo response controls** - `todos_update` accepts `bodyAppend`, and
  `todos_get`, `todos_update`, and `todos_move` accept `brief` to omit the body
  from their todo response.

### Fixed

- **Concurrent MCP todo updates** - Omitted replacement fields are resolved
  from the latest todo row inside the serialized update transaction, preserving
  concurrent changes during append-only updates.

## [3.38.4] - 2026-10-10

### Added

- **Todo lifecycle webhook events** - `todo.created`, `todo.updated`,
  `todo.moved`, and `todo.deleted` are now delivered to subscribed
  webhooks (or `*`). They are published from the store after a
  successful commit, so REST and MCP mutations emit identically; no-op
  updates and same-column reorders emit nothing and assignee-only changes stay
  `todo.assigned` only. Payloads include `actorStableUserId` and
  `assigneeStableUserId` (`users.public_id`) alongside the existing
  integer ids. Delivery remains best-effort. See `docs/webhooks.md`.

### Fixed

- **Continuous webhook delivery authorization** - A project webhook is
  now eligible on every send attempt, not just at creation: the worker
  reloads the subscription and requires its owner account to still exist
  and still hold Maintainer access to the project. Revoked, deleted, or
  demoted subscriptions are dropped without an outbound request, and
  authorization-lookup failures fail closed. See `docs/webhooks.md` and
  `docs/security.md`.

## [3.38.3] - 2026-10-10

### Added

- **MCP `me_get` identity tool** - Returns the user the current
  credential (session, API token, or OAuth access token) authenticates
  as: `userId`, `stableUserId`, `email`, and `name`. Lets an external
  client (for example a bot or integration) learn which Scrumboy user
  its credential belongs to without guessing by email. Unavailable in
  Anonymous Mode and before bootstrap (`CAPABILITY_UNAVAILABLE`);
  unauthenticated callers get `AUTH_REQUIRED`. Served over both MCP
  transports through the shared tool registry (legacy `/mcp` and
  JSON-RPC `/mcp/rpc`); the documented tool count grows from 52 to 53.
  See `API.md` and `docs/mcp.md`.
- **Permanent per-user `stableUserId`** - `users.id` is a plain
  `INTEGER PRIMARY KEY`, so SQLite can hand a deleted user's id to a
  later user; integrations must not key external account links on it.
  Migration 076 adds `users.public_id`: a random UUIDv4 backfilled for
  existing users, issued to every new user by an insert trigger
  (bootstrap, password, and OIDC paths included), guarded by a unique
  index, made immutable by a trigger, and constrained to canonical
  lowercase UUIDv4 by a column `CHECK`. `me_get` returns it as
  `stableUserId`; `users.id` stays the internal key.

### Compatibility / Operations

- **Instance-scoped identity links** - Key a stored link on the pair
  (server canonical origin, `stableUserId`), using the configured
  origin (`SCRUMBOY_PUBLIC_BASE_URL` when set: scheme + host + port),
  never a value taken from request headers such as `Host` or
  `X-Forwarded-*`. A `stableUserId` never changes during the account's
  lifetime, but cloning or restoring a whole SQLite database copies the
  UUIDs, so separate installations can hold identical values; if the
  server's canonical origin changes, stored mappings must be migrated
  or users relinked.
- **Migration 076 is additive** - Existing users keep their ids and
  gain a `public_id`. No auth, board, API, or realtime behavior change.

## [3.38.2] - 2026-10-10

### Changed

- **Public board tag colors** - Tags on published boards that have no shared
  color now get a deterministic color from a curated 12-color palette, keyed
  by the tag's canonical name (FNV-1a over `TagGroupKey`), instead of a single
  gray. Equivalent legacy spellings (e.g. `make space` / `make-space`) share a
  color. Valid shared tag colors are preserved exactly, and personal
  `user_tag_colors` preferences are still never read or exposed. Snapshot,
  lane pagination, and story detail resolve colors identically. No API field,
  schema, authenticated-board, or anonymous-board change.
- **Public board tag contrast** - Public story-card and story-detail tags keep
  their palette border and tint but render text in the theme foreground
  (`--text`) for readable contrast in light and dark themes. Filter chips and
  priority badges are unchanged; member boards are unaffected.

### Fixed

- **Public projection privacy test** - Personal-color fixtures are now
  inserted with separate statements; the previous multi-statement insert
  silently skipped the `user_tag_colors` row, so the leak check was not
  exercised.

## [3.38.1] - 2026-10-10

### Changed

- **Full Mode landing header** - The separate **Open app** button is gone;
  the header logo itself is the single `/_app` workspace entry (carrying the
  localized "Open app" label for assistive technology). Anonymous Mode is
  unchanged: the logo links to `/` with no workspace entry. No route, flag,
  or API behavior change.
- **Public board topbar** - The Scrumboy logo/home control is removed, so the
  project name leads the topbar, followed by the view-only badge, search,
  filters, and Sign in. No public route, filter, or stream behavior change.
- **Public board mobile layout (≤620px)** - The view-only badge and the
  sprint/priority selects are desktop-only; tags, search, and lane tabs stay
  visible. Hidden controls remain in the DOM, so filter state survives
  resizes. All rules are scoped to the public board page; the member board
  is unaffected.

## [3.38.0] - 2026-10-10

### Added

- **Opt-in public read-only durable boards** - A Maintainer can publish a
  durable board from Settings → Sharing once the operator enables
  `SCRUMBOY_PUBLIC_PROJECTS_ENABLED` — the only flag required in Full Mode (the landing-page flag is independent and optional). Enabling the publication flag alone publishes
  nothing; every board stays private until explicitly published.
- **Shareable URLs and isolated anonymous reading** - A published board is
  served at its existing `/{slug}` path (stories at `/{slug}/t/{localId}`)
  through isolated public board/story reads that create no user, membership,
  or session. See `docs/public-boards.md`.
- **Read-only filters, pagination, and SSE refresh/revocation** - Public
  reads support search, tag, sprint, and priority filters with bounded
  pagination (20 default, 50 max, opaque lane cursors), plus a lightweight
  event stream carrying refresh invalidations and a terminal
  `access_revoked` signal on unpublish or deletion.
- **Independent optional Full Mode marketing landing page** - With
  `SCRUMBOY_LANDING_PAGE_ENABLED`, `/` serves the English marketing landing
  and `/_app` serves the workspace. Board and story URLs are unchanged,
  Anonymous Mode ignores the flag, and the flag never publishes a project.

### Security

- **Explicit public DTO allowlists** - Public responses project only board,
  story, link, and sprint display fields. Membership, user identities,
  internal IDs, archives, Wall, Agenda, preferences, and private
  integrations are never exposed, and public access stays isolated from
  private API/MCP permissions.
- **Generic denial behavior, rate limiting, and revocation handling** -
  Unpublished, private, and missing boards share one not-found response;
  public reads (120/minute/IP) and stream attempts (20/minute/IP) are
  limited before project lookup, and unpublish/delete revokes live streams.
- **Expanded mutating API CSRF protection to include PUT** - The
  `X-Scrumboy: 1` custom-header gate in `Server.handleAPI` now covers
  `POST`, `PUT`, `PATCH`, and `DELETE`.
- **Legacy cookie-authenticated MCP POST CSRF hardening** - Legacy `/mcp`
  tool calls established from the browser session cookie now require the
  `X-Scrumboy: 1` header; static Bearer paths are unchanged.
- **Bounded legacy MCP request bodies** - Legacy `/mcp` POST bodies are
  capped and oversized payloads are rejected with `413`.
- **Corrected frontend API header merging** - `apiFetch` now merges
  caller-supplied headers over its JSON/CSRF defaults instead of spreading
  them in a way that could drop or duplicate defaults.

### Compatibility / Operations

- **Both features default off** - Fresh and existing installs behave exactly
  as before until both the mode and the flags opt in.
- **Migration 075 retains existing boards as private** - The new
  `public_view_enabled` column defaults to `0`, so upgrading never publishes
  an existing board.
- **Portable exports/imports do not unintentionally publish boards** - The
  export format carries no publication state: Create copy and Replace start
  private, and Merge leaves the target's publication state untouched.
- **Documented operational rollback and known limitations** - Disabling both
  flags and restarting stops all public serving without touching data
  (`docs/docker.md`); already-downloaded public content cannot be recalled,
  crawler `noindex` directives are not access control, and cross-process
  stream revocation is bounded by periodic revalidation rather than
  instantaneous. See `docs/public-boards.md`.

## [3.37.2] - 2026-10-09

### Security

- **Go 1.26.9 toolchain** - Pin the toolchain to `go1.26.9` and the
  Docker builder to `golang:1.26.9-alpine` (by manifest digest).
  No code or behavior change.

### Fixed

- **Mermaid vendor metadata line endings** - Track
  `internal/httpapi/web/vendor/mermaid.meta.json` as LF text so vendor
  provenance stays stable across platforms. Build metadata only; no
  runtime change.
- **Deterministic crypto tamper test** - `TestDecryptTampered` now flips a
  bit in the decoded AES-GCM payload instead of appending `xx` to the
  encoded string, so the tampering assertion no longer depends on
  base64-decoding behavior. Test only; no production change.

## [3.37.1] - 2026-10-09

### Changed

- **Dependency maintenance** - Web pins `katex` to `0.18.2` and
  `source-map-js` to `1.2.2` (npm overrides; Mermaid itself stays at
  `11.17.2`) and adds `esbuild` `0.25.12` as the deterministic Mermaid
  vendor builder. `vendor/mermaid.min.js` is rebuilt through the new
  `vendor-assets.mjs` pipeline with `vendor/mermaid.meta.json` provenance
  (sha256, dependency versions, license notices), plus `sync-vendor` /
  `verify-vendor` checks, a `dependency-security` test, and a Playwright
  browser smoke test (`test:mermaid-browser`, with a Chromium install step
  in CI). Mobile bumps `@capacitor/android`, `@capacitor/core`, and
  `@capacitor/cli` from `8.5.0` to `8.5.1`. Dependabot now also covers
  `mobile/capacitor` (weekly patch/minor group) and OSV-Scanner watches
  the Capacitor manifests. Dependency maintenance only; no behavior change.

## [3.37.0] - 2026-10-07

### Added

- **Wall edges for pinned stories** - Wall lines can now connect sticky
  notes and pinned stories in any combination (note to note, note to
  story, story to story). Story endpoints use the portable Todo local ID
  (`story:<localId>`); the existing edge `{from,to}` shape, undirected
  duplicate handling, and self-edge rejection are unchanged. Shift-drag
  from a note or a story starts an edge, incident edges stay attached
  while a story is dragged locally or moves through realtime updates, and
  unpinning a story or hard-deleting its Todo removes incident edges while
  preserving unrelated ones. Backup, import, merge, replace, and copy
  carry mixed edges with best-effort validation: malformed or dangling
  edges are dropped with warnings instead of failing the import. The Wall
  shortcut help now describes drawing between notes and stories, with a
  new `wall_edge_invalid_story_endpoint` validation message across all
  locale catalogs.

## [3.36.7] - 2026-10-04

### Security

- **npm advisories for Markdown preview and transitive Node tooling** - Pin
  `dompurify` to `3.4.16`, `markdown-it` to `14.3.2`, and `undici` to `7.29.1`
  (via npm override for jsdom) in `internal/httpapi/web`, and `brace-expansion`
  to `5.0.12` (via npm override for the Capacitor CLI chain) in
  `mobile/capacitor`. Vendored browser bundles and documentation pins updated;
  no Markdown preview behavior change. Dependency maintenance only; no known
  actively exploitable or exploited Scrumboy vulnerability.

## [3.36.6] - 2026-09-30

### Changed

- **Settings tabs layout** - Desktop keeps all settings tabs on one row and
  scales padding/labels to fit; mobile keeps a wrapping multi-row grid.
- **Project delete entry point** - Maintainers delete a project from Settings
  → **Backup / Delete** instead of the board topbar. The control sits in a
  bottom **Danger zone** after Export / Import / Trello, and the button binds
  the project id at render time so the click target cannot drift if board
  state changes.

## [3.36.5] - 2026-09-24

### Added

- **API token management UI** - Profile settings list, create, and revoke
  personal API tokens (`GET`/`POST`/`DELETE /api/me/tokens`), including an
  optional service-token flag, a one-time secret-reveal dialog with
  copy-to-clipboard, and i18n across all locale catalogs.

## [3.36.4] - 2026-09-22

### Added

- **Service API tokens** - `POST /api/me/tokens` accepts an optional
  `isService` flag marking a user-owned token for bot/automation use. It is
  not a separate service identity: while its user exists, a service token
  authenticates as that user with that user's permissions. When an owner
  deletes the user, each service token's metadata (name, timestamps,
  revocation state) is archived together with snapshots of who held it and
  which owner deleted them, and then all of the user's tokens are deleted in
  the same transaction, so no secret survives. Archive records are immutable
  and hold no secret. Owners can list them with
  `GET /api/admin/service-token-archive` and permanently purge older ones
  with `DELETE /api/admin/service-token-archive?archivedBefore=…`. Omitting
  `isService` creates a personal token, which is deleted with its owner as
  before. See [API.md](API.md#service-token-archive).

## [3.36.3] - 2026-09-20

### Fixed

- **VoiceFlow move-to-lane interpretation** - Standalone move utterances
  (`Move #239 to done`, title-based moves, spoken numbers) are recognized
  deterministically while the agent is idle, so complete moves no longer
  depend on the on-device model and incomplete ones clarify the missing
  story or lane. Compound or continuation moves still go through the model.
  Target/lane resolution and finish-after-effect completion are hardened so
  a successful single move ends cleanly without inviting an unintended
  follow-up skill call.

### Added

- **Voice agent evaluation bridge** - Debug-only Android / Capacitor path to
  score move utterances (raw, protocol, and application accuracy) against a
  fixed corpus on the current board without executing mutations.

## [3.36.2] - 2026-09-18

### Fixed

- **Creator card-move email copy** - Card-move SMTP subjects and bodies for
  ordinary activity and **Cards I opened** share the same move wording and
  field order (`Project:`, `Card:`, `Moved by:`, `Status:`), omit a redundant
  event heading, and keep **Assigned to me** subject precedence when a
  mutation also moved the card.
- **Unavailable client routes** - Unmatched paths and missing/inaccessible
  board or archive destinations rewrite to `/` (login entry) without a toast;
  unauthenticated visits preserve a same-origin `next` for post-login return.

### Changed

- **Story editor tag catalog** - Editing a story hydrates the full
  archive-inclusive project tag catalog asynchronously for autocomplete
  instead of requiring an explicit **Show all project tags** action. Voice
  Create still uses only active project tags by default.
- **Start sprint confirm** - The sprint activation confirm action uses the
  success (green) button style instead of the destructive (red) style.

## [3.36.1] - 2026-09-17

### Fixed

- **Android Capacitor packaging** - Include `archive.svg` in the packaged
  mobile web allowlist, and add a unit test that fails when product UI sources
  reference a local static asset that is not on that allowlist (so the gap is
  caught in `npm test` instead of only at Android deploy).
- **Mobile Dashboard / Projects / Temporary toggles** - Keep the three view
  chips on one row and scale font/padding/gap to fit full labels without
  wrapping or clipping on narrow phone widths.

## [3.36.0] - 2026-09-17

### Added

- **Desktop Omni tag Browse and Match shelf** - Empty desktop Omni search now
  offers active, unpinned project tags ranked by recent board activity; typing
  switches immediately to the existing exact/prefix/substring matches. Pinned
  tags stay in an independent region, while chevrons page the horizontally
  scrollable candidate viewport. Mobile retains its existing single rail of
  pins and typed matches, with no empty-search Browse shelf or chevrons. REST
  board-tag objects add optional `lastActiveAt`, the latest `updatedAt` among
  active stories currently carrying the logical tag; selected count-zero
  historical exceptions omit it.

- **Multi-tag Omni board filtering** - The compact Omni filter can pin up to 20
  tags in click order. Repeated `tag` URL parameters use logical AND, compose
  with text/Sprint/Assignee/Priority filters, and are preserved by pagination,
  drag/drop boundary reads, realtime refreshes, and deep-link navigation.
  Durable projects match canonical alias groups; temporary boards retain exact
  stored-name semantics. Legacy pills display every selected tag while keeping
  their historical replace-all click behavior. MCP `board_get` now accepts
  preferred `tags[]` with the same logical AND, while retaining scalar `tag`
  compatibility. `tag` and `tags` are mutually exclusive; commas are not parsed.

## [3.35.0] - 2026-09-15

### Added

- **Compact Omni board filtering** - Boards now default to an Omni presentation that
  keeps the existing debounced text search and shows deterministic matching active-tag
  suggestions beside it. Selecting a suggestion consumes the discovery text, while an
  applied tag remains independently visible and clearable and composes with Sprint and
  every other existing URL filter. Settings → Customization offers **Legacy pills** for
  users who prefer the previous permanent tag/sprint strip; both layouts control the same
  URL and backend filters.

  Board payload `tags` are now a current-work projection: canonical tags used by at least
  one non-archived story, counted by unique active story. An explicitly selected inactive
  tag is included with count zero so deep-linked filters never become invisible. Full,
  archive-inclusive tag catalogs remain unchanged in tag management, the project catalog
  APIs/MCP tools, and exports. Story editing hydrates the full archive-inclusive project
  catalog asynchronously for autocomplete; Voice Create uses only active project tags by
  default.

- **Story archival** - Stories can be archived and restored without changing their
  workflow state. Archival is orthogonal to Done: `columnKey`, `rank`, `doneAt`, the
  story's `updatedAt`, tags, links, sprint, priority, assignment and creator attribution
  (`createdByUserId`) are all preserved, so completion counts, throughput, average lead
  time, burndown and sprint history read exactly the same before and after. An archived non-Done story stays historically
  incomplete; an archived Done story keeps counting as it did.

  Archived stories are hidden from current-work reads (board and lane continuation, board
  and lane counts, dashboard WIP and assigned work, the default story and link searches,
  and ordering neighbours) but remain visible to direct reads, reporting, and
  definition/reference checks - a workflow column or priority tier still referenced only by
  archived stories cannot be deleted. They are read-only until restored: update, move and
  link add/remove return **409** with reason `todo_archived`. That check runs *after*
  authorization, so a caller who could not write the story anyway is refused without
  learning whether it is archived. Existing links to an archived story stay readable. Hard
  delete is a separate operation and is still permitted wherever its own authorization
  already allowed it.

  New REST endpoints: `GET /api/board/{slug}/archive` (cursor-paginated, newest first,
  ordered by `archivedAt` then id) plus single and batch `POST .../archive` and
  `.../restore`. New MCP tools `todos_archive` and `todos_restore` take 1-500 unique
  positive project-local IDs. Both transports call the same atomic store primitive: one
  unknown ID transitions nothing, and re-archiving an already-archived story is an
  idempotent no-op rather than an error. **Listing the archive needs only board read
  access, so viewers can see it; archiving and restoring require maintainer on durable
  projects.** REST publishes exactly one board refresh per real transition and none for a
  no-op or failure, while the MCP tools are realtime-silent like every other MCP mutation.
  Audit records `todo_archived` / `todo_restored`, one event per real transition and none
  for no-ops. Active stories omit `archivedAt` in REST payloads and report it as `null`
  over MCP.

  The shared web/Capacitor UI now exposes Archive from every readable board. Viewers can
  browse the cursor-paginated archive and inspect retained story fields and links in a
  clearly marked read-only detail view. Maintainers and temporary-board capability holders
  can archive a story, atomically archive a board selection, restore one or many archived
  stories, or use the existing confirmed hard Delete action from archived detail. Archive
  and Restore remain separate from Done and never ask for a destination lane. The archive
  list uses deterministic `Load more` pagination and reconciles through the existing board
  refresh stream. Nothing is archived automatically; every transition remains explicit.

  **Known behaviour:** sprint planning counts (`todoCount`, the unscheduled/backlog count)
  and workflow-column and priority-tier reference counts deliberately still include
  archived stories, because those are integrity and planning-scope numbers rather than
  board reads. They can therefore exceed what the board lanes show. Likewise, tag
  management counts remain archive-inclusive while the board's tag counts are
  active-only.

### Changed

- **Backup format 1.2** - Exports are now format **1.2** and always represent archive
  state explicitly (`archivedAt` as Unix milliseconds, or `null`). Imports accept **1.1**
  and **1.2**. On matched-project merge an absent `archivedAt` preserves the target's
  state, explicit `null` clears it, and a timestamp archives it. A payload declaring 1.1
  while carrying `archivedAt` is rejected as mislabeled rather than silently treated as
  archival data. Outside matched merge (copy, replace, import into a board) an absent
  `archivedAt` creates an active story, so 1.1 backups import exactly as before. Imported
  `archivedAt` values are validated: negative timestamps and ones implausibly far in the
  future are rejected before anything is written.

  **Upgrade impact:** older Scrumboy versions that only understand 1.1 will reject a 1.2
  backup rather than silently dropping archive state. Export a backup from the older
  version before downgrading.

- **Trello import: closed cards** - A closed Trello card now becomes a first-class archived
  story instead of having `[Archived]` prefixed to its title. Closed *lists* are unchanged
  and remain a separate axis (`[Closed List]` title prefix plus the Done remap), so a card
  that is both keeps the closed-list marker and gains archival. Trello exports carry no
  per-card archive time, so archived cards are stamped with the import time.

  **Upgrade impact:** re-importing a Trello board produces different titles than before.
  Previously imported cards keep their existing `[Archived]` titles; nothing is rewritten.

## [3.34.3] - 2026-09-15

### Added

- **Scrumboy Dashboard Android widget** - Native home-screen widget that
  projects assigned Dashboard work (counts plus a scrollable list of all
  assigned todos) from a sanitized on-device snapshot. Logout and server
  change clear it. Taps open existing `/dashboard` and `/{slug}/t/{localId}`
  routes through an internal activity extra, not a public URL scheme.

## [3.34.2] - 2026-09-14

### Changed

- **Frontend dependency upgrades** - Bump `dompurify` to `3.4.15`, `mermaid` to
  `11.17.2`, `@playwright/test` to `^1.63.0`, and `happy-dom` to `^20.14.0`;
  sync vendored `/vendor` browser assets and documentation pins.

### Security

- **Vitest CVE-2026-84373** - Upgrade `vitest` to `4.1.11` so the web test
  toolchain resolves the patched release; adjust SSE client tests for Vitest 4
  compatibility. Dev/test tooling only; no production runtime dependency change.

## [3.34.1] - 2026-09-14

### Added

- **OIDC signup email-domain allowlist** - Optional
  `SCRUMBOY_OIDC_ALLOWED_EMAIL_DOMAINS` (comma-separated, case-insensitive)
  restricts which email domains may auto-provision a **new** account on first
  SSO login. Unset/empty keeps unrestricted signup. Existing users are never
  re-checked; the first user on a fresh instance is always exempt so a
  restrictive list cannot lock out bootstrap (especially with local auth
  disabled). Linking SSO to an already-authenticated account is out of scope.
  Rejected signups surface `auth.oidc.error.domain_not_allowed`. See
  [docs/oidc.md](docs/oidc.md).

## [3.34.0] - 2026-09-12

### Added

- **Android Capacitor shell** - `mobile/capacitor` packages a thin Android
  shell that loads signed web assets from generated `www/`. A server selector
  and native `ScrumboyTransport` own origin, cookie jar, REST, SSE, and
  acquired-resource networking. Session cookies stay native (never exposed to
  JS); changing servers clears session and related state. Settings shows the
  selected server with Change server; immersive system bars use CSS insets for
  cutouts. See [mobile/capacitor/README.md](mobile/capacitor/README.md).
- **Android native OIDC handoff** - Packaged SSO opens the configured IdP in an
  external browser/Custom Tab, returns via the ordinary HTTPS OIDC callback,
  then completes a one-time handoff to `com.markrai.scrumboy://oidc/callback`.
  An app-held S256 verifier exchanges for a normal `scrumboy_session` in the
  native cookie jar. Browser/PWA OIDC is unchanged; no second IdP client.
  Push, generic deep links, and iOS remain later. See [docs/oidc.md](docs/oidc.md)
  and [mobile/capacitor/README.md](mobile/capacitor/README.md).
- **On-device AI VoiceFlow** - On English, enhanced-capable Android devices,
  VoiceFlow interprets on device: clear creates use a Create planner; other
  requests use a skill agent (open, inspect, create, move, rename, note,
  assign/unassign, tag, delete, count completed this week). Mutations require
  confirmation; text/models stay on device. **Keep Listening** (off by
  default) opens one extra listen window after a spoken result. Browser/basic
  VoiceFlow is unchanged. See [docs/voiceflow.md](docs/voiceflow.md).
- **Advanced on-device speech + local generation** - Supported devices use ML
  Kit advanced ASR (multi-segment finals, configurable post-final wait,
  45s ceiling) and an ML Kit / Gemini Nano text-generation bridge with
  readiness, cancellation, privacy, and quota handling—no cloud AI fallback.
  Basic VoiceFlow keeps first-final / 10s acquisition. Runtimes advertise
  speech I/O, local generation, push, and transport capabilities so enhanced
  features gate correctly.
- **VoiceFlow speech preferences** - Settings → Customization: Speech speed
  (1.0x–2.0x) and Wait after I stop speaking (Fast 2s / Normal 4s /
  Patient 7s) for AI VoiceFlow on this device.

### Changed

- **Web runtime platform boundary** - Networking, PWA/push, wallpaper, and
  feature gates go through `AppRuntime` / `ServerTransport` so the packaged
  web app runs under Capacitor without loading the remote server UI.
- **Native session fencing** - Crash-consistent cookie ownership and
  generation fencing prevent stale in-flight session delivery from overwriting
  a newer selected-server session after switch or restart.

### Fixed

- **Enhanced VoiceFlow hardening** - More reliable Create tag/member
  resolution, split-acronym tags, story moves/deletes, spoken batch
  confirmations, dialogue state across replies, and todo pronunciation;
  ambiguous or unsupported requests fail closed.
- **Android project thumbnails** - Default thumbnails render correctly in the
  packaged shell instead of broken remote image URLs.

## [3.33.14] - 2026-09-06

### Fixed

- **Bounded MCP project payloads** - `projects_list` now uses deterministic
  cursor pagination (default 20, maximum 100) and an image-free database
  projection. MCP project summaries, including `projects_create` and
  `projects_update` results, no longer contain image data. REST/browser project
  resources remain image-capable. JSON-RPC continues to return equivalent text
  and structured content and now advertises the `projects_list` output schema.

## [3.33.13] - 2026-09-06

### Security

- **golang.org/x/crypto and Go 1.26.8 toolchain** - Bump `golang.org/x/crypto`
  from `v0.54.0` to `v0.56.0`, raise the `go.mod` language version from
  `1.25.0` to `1.26.0`, pin the toolchain to `go1.26.8`, and pin the Docker
  build image to `golang:1.26.8-alpine` by multi-platform manifest digest so
  OpenSSF Scorecard / OSV findings `GO-2026-6303`, `GO-2026-6354`, and
  `GO-2026-6355` are no longer reported. macOS binaries still require
  macOS 12 Monterey or later.

## [3.33.12] - 2026-09-06

### Security

- **Webhook SSRF** - Outbound webhook delivery resolves, classifies, and dials
  a vetted IP instead of using Go's default HTTP client. Destinations that
  resolve to loopback, LAN/private, Docker/internal, link-local, metadata, or
  related blocked ranges are no longer delivered, including URLs already stored
  before upgrade. Redirects are not followed. Webhook delivery ignores
  environment `HTTP_PROXY`/`HTTPS_PROXY`. Public `http` and `https` webhook
  URLs remain supported.

## [3.33.11] - 2026-08-27

### Changed

- **Wall mutation application services** - REST wall note, replacement, edge,
  and transient flows now go through application-layer services instead of
  handler-side orchestration. HTTP error mapping, validation, and public
  behavior are unchanged.

## [3.33.10] - 2026-08-25

### Enhancements

- **macOS executable releases** - GitHub Actions workflow natively builds,
  smoke-tests, and attaches `scrumboy-*-darwin-arm64.tar.gz` and
  `scrumboy-*-darwin-amd64.tar.gz` plus matching `.sha256` checksums and
  `.intoto.jsonl` provenance bundles to GitHub Releases on publish; manual
  `workflow_dispatch` runs upload build artifacts for ad-hoc testing. Binaries
  require macOS 12 Monterey or later. Apple signing and notarization are not
  included.

## [3.33.9] - 2026-08-25

### Enhancements

- **Activity email layout** - SMTP activity bodies use a deterministic plain-text
  hierarchy: event heading, actor, entity, project, event-specific details, then
  CTA. Fields use action/domain labels such as `Moved by:`, `Card:`, `Sprint:`,
  `Column:`, `Tag:`, `Project:`, and `Status:`; unavailable optional fields are
  omitted.
- **Activity email card links** - Live card notifications with a valid card
  identity link to the canonical `/<project-slug>/t/<localId>` card route.
  Deleted-card and project-level notifications link to the project when a live
  destination exists, and deleted projects have no dead CTA.
- **Move notification status** - Card move emails include a `Status:` line with
  source → destination workflow column names when both trimmed names are
  non-empty and differ. Same-column reorders omit `Status:`.

## [3.33.8] - 2026-08-25

### Fixed

- **Anonymous Mode Customization** - Settings → Customization no longer
  shows user-only controls (Cards per lane, Desktop notifications,
  Background/PWA notifications) when nobody is signed in. Those sections
  still appear for signed-in users. VoiceFlow stays hidden in Anonymous
  Mode because its command runtime requires durable authenticated boards.

## [3.33.7] - 2026-08-25

### Fixed

- **Agenda short timed cards** - Timed Agenda cards shorter than one hour
  (including same-clock / missing-end events and 15-minute ranges) paint at a
  1-hour height so title and time stay readable. Overlap packing still uses
  the 15-minute span, so a later event 20 minutes after still sits full-width.
  Events that last one hour or more keep their true span (a 2-hour card stays
  two hours tall).
- **Agenda missing end time** - Timed ICS events with a `DTSTART` but no
  `DTEND` or `DURATION` are treated as point-in-time (end equals start), not
  as a one-hour block. Agenda shows only the start clock, matching RFC 5545.
- **Mobile todo Save button** - In the card dialog footer below 620px, Save
  and Delete use 14px type and a 44px minimum height so they stay tappable.
  The share control stays compact.
- **Mobile todo Add button label** - The Tags/Links Add control vertically
  centers its label inside the fixed-height button.
- **New todo Save alignment** - With Delete and created-date hidden, the
  New Todo Save button stays on the right, matching Edit Todo.
- **Mobile todo title clipping** - On viewports below 620px the todo dialog
  is centered without a CSS transform, and the title field accepts caret
  gestures so a long title no longer clips the last characters on Android
  Chrome.

### Enhancements

- **Agenda event duration** - Ranged timed Agenda labels include a compact
  duration in parentheses, such as `5:00 PM - 6:00 PM (1h)` and
  `5:00 PM - 5:15 PM (15m)`. Same-clock events still show only the start time,
  with no parentheses.

## [3.33.6] - 2026-08-24

### Changed

- **User administration application services** - REST user create, role-change,
  and delete flows, plus MCP user role-change and delete, now go through
  application-layer services instead of handler-side orchestration. HTTP/MCP
  error mapping, validation, and public behavior are unchanged.

## [3.33.5] - 2026-08-23

### Changed

- **Project lifecycle application services** - REST and MCP project create,
  update, claim, clone, and delete flows now go through application-layer
  services instead of handler-side orchestration. HTTP/MCP error mapping,
  validation, and public behavior are unchanged.

## [3.33.4] - 2026-08-22

### Changed

- **Tag mutation application services** - REST and MCP tag color and deletion
  flows now go through application-layer services instead of handler-side
  orchestration. HTTP/MCP error mapping, validation, and public behavior are
  unchanged.

## [3.33.3] - 2026-08-20

### Enhancements

- **Activity email copy** - Card, sprint, workflow-column, and tag activity emails now include
  the card number/title or entity display name when that identity is already available on the
  successful mutation path. Missing identity keeps the previous generic wording. The public SSE
  refresh event is unchanged.
- **Activity email prose** - Enriched subjects and bodies use unquoted natural English (column, not
  “workflow column”; “tag color changed”). Assigned and Cards I opened bodies put a valid card
  identity in one sentence.

## [3.33.2] - 2026-08-19

### Fixed

- **Agenda board timezone persistence in Docker** - Embed the IANA timezone
  database in the Scrumboy binary so `time.LoadLocation` works in minimal
  Alpine runtimes that ship without system tzdata. Without this, PATCH
  `/api/board/{slug}/settings` with a named zone such as `America/New_York`
  returned `invalid_agenda_timezone` and the Settings Agenda dropdown snapped
  back to `UTC`.

## [3.33.1] - 2026-08-19

### Fixed

- **Calendar feed fetcher test stability** - Remove the environment-dependent
  upper-bound buffering assertion so CI is less brittle.

## [3.33.0] - 2026-08-18

### Added

- **Agenda lane** - Durable boards can show today's events from subscribed
  HTTPS iCalendar feeds in a read-only Agenda lane (timezone, lane name, and
  color are project-wide). Maintainers add up to eight feeds; URLs are stored
  encrypted and never shown again after save. Board loads reuse a snapshot
  newer than 15 minutes and background-refresh older ones; snapshots older
  than 30 minutes are marked stale. JSON backup copies Agenda flags only, not
  feed URLs. See [docs/calendar.md](docs/calendar.md).

## [3.32.5] - 2026-08-18

### Changed

- **Frontend dist CI gate** - The frontend job now clean-rebuilds
  `internal/httpapi/web/dist` from TypeScript (`rm -rf dist && npm run build`)
  and fails if the result differs from what is committed, including orphaned
  files `tsc` would otherwise leave behind. TypeScript emit is type-checked as
  a side effect. Eight stale `dist/dialogs/` copies left by an earlier source
  refactor are removed; they were unused and are not recreated by a clean
  build.

## [3.32.4] - 2026-08-18

### Security

- **Go 1.25.13 toolchain** - Bump the `go.mod` toolchain from `go1.25.12` to
  `go1.25.13` and pin the Docker build image to `golang:1.25.13-alpine` by
  multi-platform manifest digest so the standard-library vulnerabilities
  fixed in that patch are no longer reported by OSV Scanner. The `go 1.25.0`
  language-version directive is unchanged.

## [3.32.3] - 2026-08-17

### Changed

- **Frontend dependency upgrades** - Bump `@playwright/test` to `1.62.1` and
  `happy-dom` to `20.11.1`.

### Security

- **Transitive NanoID pin** - Raise the PostCSS `nanoid` override from `3.3.17`
  to `3.3.18` so the frontend lockfile resolves the newer patched release.

## [3.32.2] - 2026-08-17

### Changed

- **Board filter assignee list** - When signed in, **Assigned to me** is the
  canonical current-user option; the duplicate named member entry is omitted.
  Bookmarked numeric assignee IDs still highlight **Assigned to me**. Anonymous
  boards are unchanged.

### Added

- **Remembered board sort** - Signed-in users persist Default / Newest / Oldest
  through the existing user-preferences API. Entering a board without `?sort=`
  applies the saved preference; an explicit `?sort=newest` or `?sort=oldest`
  still wins for that navigation and does not overwrite the stored preference.

### Fixed

- **Sprint definition contract fixture** - The ACTIVE subtest in
  `TestSprintDefinitionStoreOwnsDefinitionValidationByState` no longer depends
  on `ActivateSprint`'s wall-clock eligibility. It constructs the ACTIVE row
  directly (like the CLOSED fixture), so the suite no longer expires when the
  hardcoded planned end passes.

## [3.32.1] - 2026-08-15

### Fixed

- **Post-mutation board refresh keeps filter context** - Todo save and delete
  refreshes now pass assignee, sort, and priority from the URL into
  `loadBoardBySlug`, so those board filters are no longer dropped after a
  dialog mutation. Coverage locks the refresh argument wiring.

## [3.32.0] - 2026-08-15

### Added

- **Todo creator attribution** - Authenticated creates store a nullable
  `created_by_user_id` (left null for anonymous/legacy todos). The identity is
  carried through board reads, REST/MCP DTOs, backup export/import/restore, and
  project duplication, and the todo dialog shows an “Opened by” line beside the
  existing timestamps.
- **Creator update notifications** - When someone else updates or moves a todo,
  prepared application services can request a creator-facing notification after
  commit. Delivery is authorized (creator still on the project, actor ≠ creator),
  emailed under a new `createdByMe` preference (defaults on, like assigned), and
  pushed in-app over the creator’s private SSE user channel rather than a board
  broadcast. MCP keeps board-refresh silence but still requests creator notify;
  deletes and creates do not.

## [3.31.5] - 2026-08-13

### Changed

- **Legacy todo mutations move behind application services** - Numeric
  compatibility REST routes for todo update, move, and delete now share
  `internal/application/todo` command boundaries (`LegacyUpdateService`,
  `LegacyMoveService`, `LegacyDeleteService`) instead of owning call logic in
  the HTTP transport. Adapters stay thin wrappers; permissions, validation,
  response shapes, and board-refresh side effects are preserved. Contract tests
  lock the migrated legacy mutation paths.

## [3.31.4] - 2026-08-12

### Fixed

- **Priority filter no-priority sentinel** - Board/MCP `priority` filters now use
  `**none**` for unset priority so a real tier key named `none` stays filterable.
  Docs and contract tests cover the disambiguated grammar; the SPA clears unknown
  priority query values when the selected tier is not on the board.

## [3.31.3] - 2026-08-12

### Added

- **Board priority filter** - Board reads accept an optional `priority` query
  param / MCP `board_get.priority` (empty = all, `none` = unset, otherwise a
  tier key). The filter dropdown adds a Priority section listing all tiers,
  “No priority,” and “All priorities,” and keeps the selection across board
  reloads. REST and MCP contract tests cover the filter grammar.

## [3.31.2] - 2026-08-12

### Changed

- **Todo deletions move behind application services** - REST and MCP todo
  deletions now share `internal/application/todo` command boundaries instead of
  owning write logic in the transports. HTTP and MCP adapters stay thin
  wrappers; permissions, validation, response shapes, and REST board-refresh
  side effects are preserved (MCP remains realtime-silent). Contract tests lock
  the migrated deletion paths.

## [3.31.1] - 2026-08-11

### Added

- **MCP `board_get.columnKey` filter** - Optional `columnKey` scopes a board read
  to one workflow column. Omitting it preserves the existing all-columns
  behavior. Pagination metadata and `cursorByColumn` remain keyed by column;
  cursors for other valid workflow columns are ignored when the request is
  scoped. Public MCP documentation and contract coverage now describe and lock
  down the filter, pagination continuation, and irrelevant-cursor semantics.

## [3.31.0] - 2026-08-11

### Added

- **Customizable project priority tiers** - Maintainers can create, rename,
  recolor, and delete unused priority tiers. Todos can carry a stable
  `priorityKey`; board responses include ordered tier definitions, and REST and
  MCP expose priority configuration operations.
- **Priority-aware backup/import** - Export format 1.1 now emits explicit
  priority presence while remaining compatible with older 1.1 backups.

### Fixed

- REST todo PATCH distinguishes omitted priority (preserve), explicit `null`
  (clear), and a string key (assign). Merge import enforces that every stored
  todo priority resolves within its project.
- Priority mutations and merge imports share project-level SQLite writer
  serialization, preventing avoidable busy errors and delete/assignment races.

## [3.30.3] - 2026-08-10

### Changed

- **GitHub Actions upgrades** - Bump `actions/setup-go` to `v7.0.0`,
  `github/codeql-action` to `v4.37.3`, `ossf/scorecard-action` to `v2.4.4`,
  and `docker/login-action` to `v4.5.1`.

## [3.30.2] - 2026-08-09

### Changed

- **Go dependency upgrades** - Bump `github.com/coreos/go-oidc/v3` to `v3.20.0`,
  `github.com/golang-jwt/jwt/v5` to `v5.3.1`, and `modernc.org/sqlite` to
  `v1.54.0` (SQLite 3.53.3 engine; transitive `modernc.org/libc` to `v1.74.1`).

## [3.30.1] - 2026-08-09

### Added

- **Configurable role for default-board auto-enrollment** - The org-wide
  "default board for new users" admin setting now accepts a project role
  (Viewer, Contributor, or Maintainer) alongside the board, instead of always
  enrolling new users as a Viewer. Settings → Users shows a role picker next to
  the project picker. Existing configurations with no role set keep enrolling at
  Viewer, and clearing the override resets the role back to that same Viewer
  fallback.

- **Default-board GET consistency and role-read errors** - The admin GET path
  now reads `defaultBoardProjectId` and `defaultBoardRole` from one read-only
  SQLite snapshot. Real database errors on the role row propagate instead of
  being reported as Viewer.

### Changed

- **Omitted `role` preserves an existing default-board role** - PUT
  `/api/admin/settings/default-board` with only `projectId` keeps a previously
  configured role instead of resetting it to Viewer, so older clients that do
  not send `role` cannot downgrade a setting they do not understand. First-time
  configure with no stored role still defaults to Viewer.

## [3.30.0] - 2026-08-09

### Added

- **Reversible per-project sprint capability** - Maintainers can disable sprints
  from project settings without deleting or changing sprint records, lifecycle
  timestamps, or todo-to-sprint associations. Existing and imported projects
  default to enabled, backups preserve the setting, and older backups without
  it remain compatible.

### Changed

- **Disabled sprint policy is enforced across every canonical boundary** -
  Sprint create, update, activate, close, and delete operations are rejected
  consistently through REST and both MCP transports. Todo creation or updates
  cannot introduce or change a non-null sprint assignment while disabled;
  unrelated edits preserve dormant assignments and explicit removal remains
  available. Transactional project locking keeps capability changes and
  mutations race-safe without bypassing the sprint application services.

- **Live reads and UI honor suspended sprints** - Board and dashboard
  projections expose no effective active sprint and treat dormant sprint todos
  as unscheduled while retaining historical data. Sprint filters, controls,
  chips, and sprint-scoped charts are removed or rejected while disabled.
  Re-enabling forces fresh board and sprint data so the original lifecycle
  state and todo associations become effective again without reconstruction.

## [3.29.9] - 2026-08-08

### Security

- **npm advisories for DOMPurify, Mermaid, and transitive NanoID** - Pin
  `dompurify` to `3.4.13`, `mermaid` to `11.16.1`, and `nanoid` to `3.3.17`
  beneath PostCSS via npm overrides so the frontend resolves patched releases
  for GHSA-55q2-fjhq-7xh7, GHSA-2v8p-3f2j-5mp7, GHSA-3rrr-jr9j-h3q3,
  GHSA-6x64-9x62-f2gx, GHSA-c4c3-pg64-4m4v, GHSA-rhh3-jpg6-66xh, and
  GHSA-2v37-7h3g-55p8. Vendored browser bundles and documentation pins updated;
  no application behavior change.

## [3.29.8] - 2026-08-08

### Changed

- **Sprint mutations move behind application services** - REST and MCP sprint
  definition, lifecycle, and deletion operations now use prepared application
  services with narrow capability boundaries. Existing validation,
  authorization, response, event, and compatibility contracts are preserved,
  with comprehensive application, store, REST, and MCP contract coverage.

### Fixed

- **Sprint close mutations are project-scoped** - Closing a sprint now requires
  both its project and sprint identity, preventing an authorized request for one
  project from closing a sprint belonging to another project.

## [3.29.7] - 2026-08-05

### Changed

- **Todo-link mutations move behind application services** - REST and
  MCP directed todo-link add and remove now share
  `internal/application/todolink` command boundaries instead of owning write
  logic in the transports. HTTP and MCP adapters stay thin wrappers;
  permissions, validation, response shapes, and REST board-refresh side
  effects are preserved. Contract tests lock the migrated mutation paths.

## [3.29.6] - 2026-08-03

### Security

- **npm advisories for transitive `postcss` and `undici`** - Pin
  `postcss` to `8.5.25` and `undici` to `7.29.0` via npm overrides so Vite and
  jsdom resolve patched releases for GHSA-fxqj-rqcc-2cmp and the five Undici
  advisories reported against `7.28.0`. Dev/test tooling only; no production
  runtime dependency change.

## [3.29.5] - 2026-08-03

### Changed

- **Project membership mutations move behind application services** - REST and
  MCP member add, role update, and remove now share
  `internal/application/membership` command boundaries instead of owning write
  logic in the transports. HTTP and MCP adapters stay thin wrappers;
  permissions, validation, response shapes, and REST membership-event side
  effects are preserved. Contract tests lock the migrated mutation paths.

## [3.29.4] - 2026-08-02

### Changed

- **Workflow column mutations move behind application services** - REST and
  MCP workflow column create, update, and delete now share
  `internal/application/workflow` command boundaries instead of owning write
  logic in the transports. HTTP and MCP adapters stay thin wrappers;
  permissions, validation, response shapes, and REST board-refresh side
  effects are preserved. Contract tests lock the migrated mutation paths.

## [3.29.3] - 2026-08-02

### Changed

- **Todo creates move behind application services** - REST and MCP todo
  creates now share `internal/application/todo` command boundaries instead of
  owning write logic in the transports. HTTP and MCP adapters stay thin
  wrappers; permissions, validation, response shapes, and side effects are
  preserved. Contract tests lock the migrated create paths.

## [3.29.2] - 2026-07-31

### Changed

- **Todo writes move behind application services** - REST and MCP todo
  updates and moves now share `internal/application/todo` command boundaries
  instead of owning write logic in the transports. HTTP and MCP adapters stay
  thin wrappers; permissions, validation, response shapes, and SSE side effects
  are preserved. Contract tests lock the migrated update and move paths.

### Fixed

- **MCP todo update preserves sprint when omitted** - Omitting sprint from an
  MCP todo update no longer clears the existing sprint assignment.

## [3.29.1] - 2026-07-31

### Fixed

- **Empty-search "no results" no longer appears as an extra desktop lane** - After the auto-fit board grid change, the "No todos found matching …" message was a grid sibling of the columns and stole a lane track (or compressed columns when spanning). On desktop/tablet (`min-width: 621px`) it is absolutely positioned over the board so lane layout is unchanged. Mobile flex layout is unchanged.

## [3.29.0] - 2026-07-31

### Changed

- **Board reads move behind an application service** - REST initial board,
  lane pagination, legacy numeric-ID board, and slug access resolution now
  share an `internal/application/board` seam. MCP `board_get` orchestration
  (legacy `/mcp`, JSON-RPC, and the permanent `board.get` alias) uses the same
  application layer. HTTP and MCP adapters stay thin transport wrappers;
  runtime permissions, filters, pagination, and response shapes are preserved.
  Contract tests lock the migrated paths.

- **Numeric REST board compatibility is explicit** -
  `GET /api/projects/{id}/board` remains a supported, unpaged compatibility
  endpoint with no deprecation or scheduled removal. New clients should prefer
  the paged slug board routes; the API documentation now describes slug
  discovery and exact lane-page aggregation for clients that choose to
  migrate. Runtime route behavior is unchanged.

- **MCP `board_get` validation/access precedence is explicit** - Existing
  behavior is now documented and protected as a tiered contract. Input shape,
  required slug, per-column limit, assignee grammar/type, and sort validation
  precede project access; sprint and workflow/cursor validation follow access,
  preserving `NOT_FOUND` masking for denied, missing, and expired targets.
  Legacy MCP, JSON-RPC, `board_get`, and `board.get` remain equivalent. REST
  slug board reads intentionally remain access-first.

- **MCP `board_get.sprintId` identity is explicit** - Tool discovery and public
  documentation now state that `board_get.sprintId` is the stored sprint row
  ID returned by `sprints_list`, not the project-local `number` used by REST
  board filtering. Existing runtime behavior, missing/cross-project masking,
  and the permanent `board.get` alias remain unchanged.

- **MCP `board_get` returns canonical slug identity** - Successful
  `project.projectSlug` and todo `projectSlug` fields now use the persisted
  canonical slug over legacy and JSON-RPC transports and the permanent
  `board.get` alias. Lookup still accepts uppercase or whitespace-padded
  equivalents, but the response no longer echoes that noncanonical spelling.
  Clients that compared the submitted value byte-for-byte should use the
  returned canonical identifier instead.

- **MCP JSON-RPC tool errors carry sanitized structured content** - On
  `tools/call` failure, HTTP 200 + `isError: true` responses now include
  `structuredContent` with allowlisted `code`, `message`, and `details`
  matching the legacy adapter envelope. `INTERNAL` always returns message
  `internal error` with `{}` details; database, infrastructure, and invariant
  text stay in the server log. The legacy HTTP status is not copied into the
  JSON-RPC tool result. Plain-text `content` messages are unchanged.

- **MCP JSON-RPC exposes approved legacy metadata beside tool data** -
  Successful `tools/call` results keep existing data fields and add an
  allowlist of already-public legacy `meta` values into `structuredContent`
  and the JSON text block: `system_getCapabilities` → `adapterVersion`;
  `sprints_list` → `unscheduledCount`; `dashboard_listTodos` → `nextCursor` /
  `hasMore`; `board_get` → `nextCursorByColumn` / `hasMoreByColumn` /
  `totalCountByColumn`. Unapproved metadata is omitted; colliding data fields
  win. Legacy `/mcp` keeps its `{data,meta}` separation.

### Fixed

- **MCP Temporary Board reads no longer fail on activity maintenance** -
  `board_get` now treats its final throttled `UpdateBoardActivity` call as
  best-effort, matching REST board reads. If the board snapshot loaded
  successfully but the lifetime refresh fails, legacy and JSON-RPC clients
  receive the complete board while the server logs the project and internal
  cause. Durable, expired, and earlier read-failure behavior is unchanged.

- **MCP `board_get` discovery and pagination stay aligned** - JSON-RPC
  `board_get` success payloads and tool catalog/`tools/list` descriptions
  consistently surface the per-column pagination maps, matching legacy `meta`
  and capability docs.

## [3.28.4] - 2026-07-28

### Added

- **Wrap lanes into rows** - Settings → Customization gains an opt-in Wrap lanes into rows toggle (off by default). On wide screens (≥1301px), boards with more than five lanes split into two equal rows of `⌊n / 2⌋` columns (for example 8 → 4+4, 10 → 5+5); an odd leftover lane sits alone on a third row at normal width. Signed-in users sync via `/api/user/preferences`; hydration resets to off before applying the server value so a previous browser user's local preference cannot leak across accounts. Anonymous users keep the choice in localStorage only. Tablet/mobile board layout is unchanged.

### Fixed

- **Board columns fill width when fewer than five lanes (PR #201)** - `.board` used a hardcoded five-column grid, so workflows with fewer lanes left empty tracks on the right. Switched to `auto-fit` so existing columns stretch to fill the row.

## [3.28.3] - 2026-07-28

### Added

- **Per-user cards-per-lane preference (PR #198)** - Settings → Customization gains a Cards per lane control (`20` / `50` / `75` / `100`, default `20`) so each signed-in user can choose how many cards load per column before "Load more". The preference is validated server-side, hydrated at boot, and applied to the initial board fetch, Projects hover-prefetch, and the load-more floor reset. Paged loading and "Load more" stay in place.

## [3.28.2] - 2026-07-27

### Changed

- **Activity email copy is reason-specific** - Opt-in board activity emails no longer use a generic "activity update" subject/body. Each mapped `board.refresh_needed` reason gets its own subject phrase (e.g. `card moved`, `sprint closed`) and body copy that names the actor when known (`Alex moved a card in …`), with a passive fallback when no display name is available. Actor names prefer the membership list join and fall back to `GetUser` for signed-in temporary-board link visitors who are not project members. Unauthenticated anonymous visitors still produce no activity email (`actorUserId` unset).

## [3.28.1] - 2026-07-27

### Fixed

- **Cross-lane drag disabled under chronological sort (PR #196)** - 3.28.0's "Chronological sort disables manual reorder" went further than intended: it hid the card drag handle entirely and skipped creating any Sortable instances, so cards couldn't be dragged to a *different* lane either, not just reordered within one. Manual-rank anchors derived from chronological DOM neighbors are still invalid, so same-lane reordering stays disabled (`Sortable`'s `sort: false`), but the drag handle is always rendered and cross-lane drops now go through, appending the card to the end of the target lane's rank order (`afterId`/`beforeId` both omitted) rather than trying to anchor off chronological neighbors. Stale Sortable callbacks after a reinit or sort-mode change are ignored so they cannot rewrite ranks from the wrong ordering.

## [3.28.0] - 2026-07-27

### Added

- **Board assignee + sort filters in the web UI (PR #192)** - Follow-up to #189's API/MCP assignee filter. The board search field gains an expandable filter panel (chevron) with assignee (All / Unassigned / Assigned to me / each board member) and sort (Default order / Newest first / Oldest first). Choices are bookmarkable via `?assignee=` and `?sort=` and round-trip through board load, lane pagination, refresh, and router parsing. An active non-default filter/sort pulses the chevron and shows a short toast on pick.
- **Board sort order across API, store, and MCP** - `sort=newest` / `sort=oldest` order lane todos by `created_at` (with id tie-break) instead of manual rank, including cursor-based "Load more" pagination. MCP `board_get` accepts the same `sort` input. Manual drag-rank remains the default.

### Changed

- **Chronological sort disables manual reorder** - When newest/oldest is active, card drag handles are hidden and Sortable manual-order callbacks cannot rewrite ranks from chronological DOM.

## [3.27.1] - 2026-07-27

### Fixed

- **Board "Load more" collapse on realtime refresh (PR #191)** - Unfiltered board reloads always requested `limitPerLane=20`, so a realtime refresh after expanding a column via "Load more" collapsed the lane back to the first page. Same-board refreshes now preserve the on-screen lane size (filtered or not). Cross-board navigation and initial loads still default to 20. The filtered-drag lane floor is also scoped to the board that raised it, so an elevated floor cannot leak into the next board's first request.

## [3.27.0] - 2026-07-26

### Added

- **Board assignee filtering for API and MCP (PR #189)** - Board reads now accept `assignee=me`, `assignee=unassigned`, or a positive user ID encoded as a string across `GET /api/board/{slug}`, lane pagination, the legacy project-board route, and MCP `board_get`. Invalid values return validation errors and can never silently widen the result to the full board; unknown/non-member positive IDs return an empty board. This release does not add an assignee filter control or bookmarkable `?assignee=` handling to the web UI.

## [3.26.3] - 2026-07-26

### Fixed

- **Grouped-tag viewer colors could silently revert (PR #186)** - If every personal row backing a canonical name stopped being used while another member's same-named row became the current backing row, the viewer's stored color could become unreachable. Durable project listings now fall back to historical personal rows linked to that same project, without allowing unrelated projects or pure board-scoped groups to override the current project. Later set and clear operations converge all same-project linked personal rows so stale preferences cannot resurface.

## [3.26.2] - 2026-07-26

### Added

- **MCP capability audit follow-up: project CRUD, dashboard, metrics, and admin tools** - Closes four gaps identified in an audit of the MCP tool surface against existing backend capabilities:
  - **Project CRUD** - `projects_create`, `projects_update`, `projects_delete` (maintainer+ for update/delete). Previously only `projects_list` existed. `projects_update` applies the entire patch atomically in one store transaction.
  - **Dashboard** - `dashboard_getSummary`, `dashboard_listTodos` expose the cross-project "my work" summary and paginated assigned-todo list already used by the web app's dashboard.
  - **Burndown / backlog-size metrics** - `metrics_getBurndown` (optionally sprint-scoped via `sprintId`) and `metrics_getBacklogSize` wrap the same store queries behind the existing REST burndown/backlog-size endpoints.
  - **Admin user management** - `admin_listUsers` (owner/admin), `admin_updateUserRole`, `admin_deleteUser` (owner only). `admin_updateUserRole` deliberately does not expose promotion to `owner`, matching the REST admin API.
  - See [API.md](API.md) for full input/output shapes.

## [3.26.1] - 2026-07-26

### Fixed

- **MCP `tags_updateProjectColor` on temporary boards** - The `tagId` path no longer requires Maintainer (which could never pass because temporary-board `ProjectContext` leaves `Role` empty) and now calls `UpdateTagColorForTemporaryBoard`, matching REST link-holder semantics for authenticated Full-mode callers. Anonymous MCP mode remains unavailable.

## [3.26.0] - 2026-07-25

### Changed

- **Durable-project tag views are grouped by canonical name** (#173) - Board filter chips, Settings → Tag Colors, `GET /api/board/{slug}/tags`, `GET /api/projects/{id}/tags`, MCP `tags_listProject`, and backup export now return **one logical entry per canonical tag name** instead of one row per underlying tag. Two members' personal `bug` tags no longer surface as two duplicate project tags, and grouping compares names *after* canonicalization, so legacy rows such as `make space` and `make-space` collapse into a single `make-space` entry. Ownership is unchanged: personal tags stay user-owned and cross-project; only the projection was fixed. Per-viewer colors resolve deterministically (viewer-owned row, then lowest backing id, then board-scoped fallback). New name-based routes `PATCH /api/projects/{id}/tags/{name}/color`, `DELETE /api/projects/{id}/tags/{name}`, and the durable branches of the equivalent `/api/board/{slug}` routes let any project **member** set their own color or delete only their own personal tag (non-members are rejected); `/tags/id/{tagId}/...` routes are unchanged. Deleting a personal tag is global to that user and now refreshes every affected project's board.
  - **Temporary boards are deliberately excluded.** Any project with an expiry keeps the previous row-level projection (one entry per tag row, each with a real `tagId`), because its colors and deletions are still addressed by `tagId` and the board-scoped name resolver. The name-based routes and MCP `tagName` reject temporary boards.
  - **Board tag filtering follows the same grouping on durable projects.** The `tag` filter on board reads (`GET /api/board/{slug}`, the lane pagination endpoint, MCP `board_get`) now resolves to every backing tag row behind the label instead of matching `tags.name` literally, so filtering by `make-space` returns todos carrying a legacy `make space` row too. Previously a chip could report a count of 2 and then render a board with one card. Filtered lane totals and the board soft-cap count use the same resolution, and a filter matching no row returns an empty board rather than an unfiltered one. Temporary boards keep exact stored-name matching (no `TagGroupKey` rewrite), so a row-level chip such as `make space` selects only that row. Filter backing IDs are resolved once per board request and reused across lane list/count helpers.
  - **Legacy rows that cannot be canonicalized stay addressable.** A stored name that fails the canonical name rule entirely is displayed under its raw stored name, and that same label now works for the name-based color and delete routes, MCP `tagName`, and the board `tag` filter. Previously such an entry advertised controls that every write path rejected.
  - **Durable ID-based color routes are project-aware.** `PATCH /api/projects/{id}/tags/id/{tagId}/color` and the durable branch of `PATCH /api/board/{slug}/tags/id/{tagId}/color` now require an authenticated project member, verify the tag belongs to that project (404 otherwise), require Maintainer+ before changing a board-scoped shared `tags.color`, and let any member update only their own `user_tag_colors` preference for a user-owned compatibility ID. Temporary boards keep `UpdateTagColorForTemporaryBoard`. Tag listings expose `canUpdateColor` so Settings → Tag Colors disables the shared-color picker for Viewers on durable board-scoped tags.
  - **Durable ID-based DELETE routes are project-aware.** `DELETE /api/projects/{id}/tags/id/{tagId}` and the durable branch of `DELETE /api/board/{slug}/tags/id/{tagId}` now use `DeleteTagForDurableProjectByID`: membership and project association are required (404 otherwise), board-scoped deletes need Maintainer+, and personal compatibility IDs are owner-only (no maintainer override of another member's cross-project tag). Personal deletion returns every affected project and emits `tag_deleted` refreshes for each. Temporary/anonymous boards keep `DeleteTag`.
  - **Global Settings → Tag Colors uses an explicit mine scope.** The Projects-screen tag list (`GET /api/tags/mine`) reports `canUpdateColor: true`, and mutations go through `PATCH /api/tags/mine/{tagId}/color` / `DELETE /api/tags/mine/{tagId}` instead of an arbitrary `settingsProjectId` project route (that ID remains chart-only). Mine delete is owner-only and refreshes every project that referenced the personal tag.
- **Backup export deduplicates tags by name** - Exports emit one tag per canonical name with the deterministic viewer color, and import (`bulkUpsertTags`) resolves legacy duplicate-name backups deterministically (first valid color wins) instead of last-write-wins. Canonicalizable legacy forms such as `make space` still import as `make-space` through normal `CanonicalizeTag` validation. Export fails with a validation error if a grouped tag name cannot be canonicalized (e.g. a stored `wont-canonicalize!` row), rather than producing a backup that restores todos the normal create/update path cannot edit. Deduplication does not weaken import validation: an unimportable tag name still fails the whole import instead of being silently dropped.

### Limitations

- **Per-viewer tag colors set by name refresh only the current project** - A personal color preference is stored on backing tag rows that the viewer also uses in their other projects, so the change can affect what they see elsewhere. Only the targeted project emits `board.refresh_needed`; the viewer's other boards show the new color on their next load. Deletion is not affected — `DELETE .../tags/{name}` refreshes every affected project. This asymmetry is intentional: a color change is invisible to every other member, so broadcasting refreshes to their boards would be pure noise.

### Breaking

If you only use the web UI, you do not need to change anything for this release: sign-in, boards, and Settings still work the same way. You may notice fewer duplicate tag chips on durable projects, and tag filters that match those chips more reliably. The break is for **MCP / automation clients** that parse project tag lists or update project tag colors: response fields and how you address personal vs board-scoped tags changed (details below). Temporary boards and the browser HTTP `canDelete` field are unaffected in the ways noted under each bullet.

- **MCP `tags_listProject` replaces `canDelete` with `deleteScope`** - Items now expose `deleteScope` (`"mine"` / `"project"` / `"none"`) plus `canDeleteMine` / `canDeleteProject`, and omit `tagId` for grouped personal labels on durable projects. A personal group never reports `"project"`, so it no longer advertises a deletion that `tags_deleteProject` refuses. HTTP tag payloads keep `canDelete` as a compatibility alias for `deleteScope != "none"`.
- **MCP `tags_updateProjectColor` accepts `tagName`** - Provide exactly one of `tagId` or `tagName`, judged by what was **supplied**: a malformed `tagId` sent alongside `tagName`, or an explicitly empty `tagName` sent alongside a `tagId`, is rejected rather than silently ignored. `tagName` sets only the caller's own per-viewer color for a personal label on a durable project and is allowed for any authenticated project member; `tagId` targets a board-scoped tag's shared color and still requires maintainer or above.

## [3.25.0] - 2026-07-24

### Added

- **Configurable default board for newly created users** (#175) - Admins/owners can configure a single org-wide default board project; newly created users (`CreateUser`/`CreateUserOIDC`) are auto-enrolled as Viewer on it, in the same transaction as user creation. `GET`/`PUT`/`DELETE /api/admin/settings/default-board` (`PUT` body: `{ "projectId": <number> }`), following the same `org_settings` shape as #169/#171's email-notification default. Seeding happens at creation time only and never rewrites existing users' memberships; the bootstrap owner is never auto-enrolled (it already has implicit access via its system role); a project deleted after the setting was configured causes seeding to be silently skipped rather than failing account creation. `DELETE` resets to the unconfigured state (`204`, idempotent). See [docs/roles-and-permissions.md](docs/roles-and-permissions.md#org-wide-default-board-for-new-users).

## [3.24.2] - 2026-07-24

### Added

- **MCP tools for workflow columns** - `workflow_list`, `workflow_create`, `workflow_update`, and `workflow_delete` expose a project's workflow columns (board lanes) over MCP, calling the same store methods as the cookie-only `GET/POST/PATCH/DELETE /api/board/{slug}/workflow` REST endpoints so `sb_` Bearer API tokens can reach them. Create/update/delete require maintainer role or higher; `workflow_update` sets both name and color; `workflow_delete` removes an empty non-done column. See [API.md](API.md#workflow).

## [3.24.1] - 2026-07-24

### Added

- **MCP tools for Linked Stories** - `todos_linksList`, `todos_linkAdd`, and `todos_linkRemove` expose the todo detail page's "Linked Stories" relation (`relates_to`, `blocks`, `duplicates`, `parent`) over MCP, matching the existing `GET/POST/DELETE /api/board/{slug}/todos/{localId}/links[/targetLocalId]` REST endpoints. Links are directed from `localId` to `targetLocalId` with `localId` as the subject of the type. Previously this relation had no MCP surface at all — the only related tool, `todos_search`, just searches link *targets* for the picker UI and never applied a link. See [API.md](API.md#todos).

### Limitations

- **MCP mutations do not refresh open web clients (or fan out card-activity email)** - Unlike REST, MCP tools call the store directly and do not emit `board.refresh_needed` (e.g. `todo_links_updated`). An agent can change links (or other board data) while a browser stays stale until another refresh.


## [3.24.0] - 2026-07-24

### Changed

- **MCP tool names renamed from dot- to underscore-separated (compatibility-relevant)** — Claude's MCP client validates every tool name returned by `tools/list` against `^[a-zA-Z0-9_-]{1,64}$` (letters, digits, underscore, hyphen only). Scrumboy's MCP tools were named with dots (`todos.create`, `sprints.getActive`, `board.get`, etc.), which fail that regex; because Claude validates the whole `tools/list` array as one schema, a single invalid name broke tool-calling for *every* MCP server connected to the session, not just Scrumboy, until Scrumboy was disconnected. All 28 tool names now use underscores instead (e.g. `todos.create` → `todos_create`).
  - **Compatibility:** The old dotted names are still accepted for direct tool invocation (`tools/call` and the legacy `POST /mcp {"tool": "..."}` endpoint) via a dispatch-only alias table, so existing external MCP callers keep working. They no longer appear in `tools/list` or `system_getCapabilities` discovery — new integrations must use the underscore names. Direct invocation remains compatible, so this ships as a minor rather than a major.
  - **Action required:** external integrations that hardcode the old dotted tool names should migrate to the underscore names when convenient. The dotted aliases are kept indefinitely as a compatibility shim — see [docs/mcp.md](docs/mcp.md) — there is no planned removal.

## [3.23.2] - 2026-07-24

### Added

- **Admin-configurable default email notification preferences for new users** - Admins/owners can set an org-wide default that newly created users inherit, via `GET`/`PUT`/`DELETE /api/admin/settings/email-notify-default`. Seeding happens at creation time only and never rewrites existing users. When no override is configured, no preference row is created for new users, so an untouched instance behaves exactly as before. `DELETE` resets to the unconfigured state (`204`, idempotent). See [docs/notifications.md](docs/notifications.md).

### Changed

- **`user_preferences` provenance** - New `provenance` column (migration 059; `legacy` / `user` / `org_default`) records how each preference row was written. Existing rows become `legacy`; explicit user saves are tagged `user`; org-seeded rows are `org_default`. This is groundwork so a future bulk-apply can safely target only org-seeded rows and never overwrite user-customized ones. **Upgrade note:** remove any hand-rolled `AFTER INSERT ON users` preference trigger before upgrading — explicit-column triggers keep working, but positional `INSERT INTO user_preferences VALUES (...)` triggers become structurally invalid once the column is added. Running an older binary against a 059-migrated database is unsupported (forward-only upgrades).

## [3.23.1] - 2026-07-24

### Fixed

- **`tags.updateProjectColor` on durable projects** - The MCP tool no longer 404s for every user-owned tag on authenticated projects. Existence is checked against the same project tag set as `tags.listProject` (not board-scoped-only `GetProjectScopedTagByID`), and clearing an unset user-owned color preference is treated as a successful no-op (matching `tags.updateMineColor`). `tags.deleteProject` remains board-scoped-only.

### Documentation

- **`tags.updateProjectColor` color semantics** - `API.md` and the MCP `tools/list` description clarify that board-scoped tags update shared `tags.color`, while user-owned tags update this viewer's per-viewer preference.

## [3.23.0] - 2026-07-22

### Added

- **Opt-in email notifications** - Builds on the SMTP infrastructure added in 3.19.0. Each user can enable email notifications under Settings → Customization and choose per-category opt-in: card assigned to them and added to a project (on by default), plus card activity, sprint activity, and project/workflow/tag activity (off by default). No email sends unless both the master toggle and the relevant category are enabled for that user; the instance also needs `SCRUMBOY_SMTP_*` and `SCRUMBOY_PUBLIC_BASE_URL` configured (no `SCRUMBOY_ENCRYPTION_KEY` required). `GET /api/auth/status` reports readiness via a new `emailNotifyAvailable` flag. See [docs/notifications.md](docs/notifications.md).
- **`project.membership` domain event** - New event bus event published on project member add/remove/role-change, carrying the affected user and actor, so non-realtime consumers (like the email notifier) can target the specific member without a board-wide payload.

### Changed

- **`board.refresh_needed` payload** - Now includes a best-effort `actorUserId` (from the ambient request actor) alongside the existing `reason` string. Additive; existing SSE consumers are unaffected.

## [3.22.7] - 2026-07-22

### Fixed

- **Settings Create User dialog lifecycle** - Escape / native dismiss no longer leaves an orphaned `<dialog>` in the DOM with duplicate IDs, which previously broke Cancel, password reveal, and Create (submit closed without calling `POST /api/admin/users`). Dynamic Settings dialogs now use scoped lookups and an idempotent remove-on-close teardown; Create User also clears the temporary password on close.
- **Keybindings chord parsing** - `chordFromKeyboardEvent` null-guards missing `code`/`key` so IME or synthetic keydowns no longer throw in the capture-phase global handler.

## [3.22.6] - 2026-07-22

### Security

- **Temporary Board claim authorization (GHSA-vph4-pmmh-ch6x)** — `POST /api/board/{slug}/claim` now permits conversion only by the recorded creator of a Full Mode Temporary Board. Previously, claim authorization checked `owner_user_id`, which is null before a Temporary Board is claimed, instead of verifying `creator_user_id`; an authenticated user with the shared slug could therefore claim another user's board and lock the creator out. Anonymous Boards cannot be claimed, and conversion now uses an atomic state transition before maintainer membership is granted.

## [3.22.5] - 2026-07-21

### Changed

- **Frontend dependency upgrades** - Bump `dompurify` to `3.4.12`, `markdown-it` to `14.3.0`, `mermaid` to `11.16.0`, and `happy-dom` to `20.10.6`; sync vendored `/vendor` browser assets.

## [3.22.4] - 2026-07-20

### Security

- **Pin CI/CD dependencies** - Pin GitHub Actions and reusable OSV workflows to immutable commit SHAs, and pin Dockerfile base images (`golang:1.25.12-alpine`, `alpine:3.20`) to multi-platform manifest digests.

## [3.22.3] - 2026-07-20

### Added

- **OSV Scanner CI** - GitHub Actions workflow scans Go and npm lockfiles with OSV Scanner on dependency-path PRs, merges, pushes, and a weekly schedule.

### Changed

- **Go dependency upgrades** - Bump `golang.org/x/crypto` to `v0.54.0`, `golang.org/x/oauth2` to `v0.36.0`, `golang.org/x/term` to `v0.45.0`, and transitive `golang.org/x/sys` to `v0.47.0`; promote `golang-jwt/jwt/v5` to a direct require.

### Security

- **OSV ignore for `GO-2026-5932`** - `osv-scanner.toml` documents that Scrumboy does not import `golang.org/x/crypto/openpgp` or its affected subpackages.

## [3.22.2] - 2026-07-19

### Changed

- **Frontend test toolchain remediation** - Pin `vitest` to `3.2.6` and add a direct `vite` `6.4.3` pin for the web package; add `vitest.config.ts` so Vitest 3 fake timers match the prior Vitest 2 set (avoid faking `performance.now()`).

## [3.22.1] - 2026-07-19

### Added

- **Web Push status on auth status** - Authenticated `GET /api/auth/status` includes a `push` object (`state` / `reason`) so Settings can distinguish not-configured, invalid, unavailable, and enabled VAPID setups. Existing `pushConfigured` remains.
- **Settings Web Push diagnostics** - Owners/admins see reason-specific notices when push is disabled by bad VAPID keys, subscriber, or initialization failure; other signed-in users get a generic unavailable notice.

### Changed

- **Dependency upgrades** - Go module bumps include `webpush-go` `v1.4.0`, `go-jose/v4`, `golang.org/x/crypto`, and JWT via `golang-jwt/jwt/v5`; Docker build image is `golang:1.25.12-alpine`; frontend vendors `dompurify@3.4.11` and `markdown-it@14.2.0`; web package documents Node/npm engines and Docker publish uses `npm ci`.
- **Prepared VAPID configuration** - Server startup validates and normalizes public/private keys and subscriber together, enables the notifier only when status is `enabled`, and serves the trimmed public key from `/api/push/vapid-public-key`.

### Fixed

- **VAPID key whitespace** - Surrounding whitespace in configured VAPID keys no longer prevents enablement or leaves dirty keys in the notifier and public-key API.

### Documentation

- **Frontend toolchain** - `CONTRIBUTING.md` notes required Node versions and canonical npm for lockfile maintenance; markdown/mermaid pin notes match the vendored library versions.

### Tests

- **Web Push status and prep** - Coverage for auth-status push states/reasons, admin vs non-admin Settings notices, whitespace/padded-base64 key normalization, and a cancellable timeout around the async VAPID request capture test.

## [3.22.0] - 2026-07-18

### Breaking / upgrade impact

These are intentional compatibility breaks for remote MCP OAuth and Streamable HTTP. Cookies, static `sb_…` API tokens, human OIDC login, and DCR client registrations are unaffected unless noted.

- **Reauthorize MCP OAuth clients** - Migration `057_bind_oauth_tokens_to_mcp_resource.sql` invalidates existing unbound authorization codes, access tokens, and refresh tokens. Clear stale client credentials and complete consent again. DCR registrations remain; cookies and static API tokens keep working.
- **Point native clients at `/mcp/rpc`, not `/mcp`** - Claude Code, Cursor, and other Streamable HTTP clients must use `https://<host>/mcp/rpc` (for example `claude mcp add --transport http scrumboy https://<host>/mcp/rpc`). Legacy `/mcp` still serves the `{ "tool", "input" }` API with cookies or static tokens, but **rejects OAuth Bearers** and emits no OAuth discovery challenge.
- **Require `resource=<origin>/mcp/rpc`** - Authorize, token, and refresh requests must send exactly one absolute resource URI for the trusted public origin's `/mcp/rpc`. Missing, duplicate, or wrong values fail with `invalid_target`. Tokens minted for another audience are rejected on `/mcp/rpc`.
- **OAuth tokens are `/mcp/rpc`-only** - A valid `/mcp/rpc` OAuth access token does not authorize legacy `/mcp` or `/agora/v1/*`.
- **Drop Streamable HTTP protocol `2024-11-05`** - Supported versions are `2025-03-26`, `2025-06-18`, and `2025-11-25`.
- **Stricter `/mcp/rpc` transport and initialize** - Invalid browser `Origin` returns empty 403; media-type / Accept / protocol-version rules are enforced; accepted notifications return empty 202; authenticated GET returns 405. `initialize` requires nonempty `clientInfo.name` and `clientInfo.version`.

See [`docs/oauth.md`](docs/oauth.md), [`docs/mcp.md`](docs/mcp.md), and [`docs/mcp-oauth-acceptance.md`](docs/mcp-oauth-acceptance.md).

### Added

- **Resource-bound remote MCP OAuth** - `/mcp/rpc` is the sole OAuth protected resource. Authorization codes, access tokens, and refresh tokens are bound to the trusted canonical `<origin>/mcp/rpc` URI throughout authorization, exchange, refresh, storage, and validation. Invalid client, redirect, PKCE, or resource attempts no longer consume otherwise valid grants.
- **Path-derived protected-resource discovery** - `/.well-known/oauth-protected-resource/mcp/rpc` publishes the canonical resource and authorization server. The root RFC 9728 endpoint remains a compatibility alias with the same identity, and authorization-server metadata advertises `protected_resources`.
- **Streamable HTTP transport normalization** - `/mcp/rpc` now enforces Origin, method, JSON media, Accept, JSON-RPC message classification, and stable MCP protocol-version rules. Accepted notifications return empty 202 responses; authenticated GET returns 405 because Scrumboy remains stateless and JSON-only.

### Changed

- **Endpoint-specific MCP authentication** - Legacy `/mcp` continues to accept cookies and static `sb_…` tokens. `/mcp/rpc` accepts cookies, static tokens, and Scrumboy OAuth tokens bound exactly to its canonical resource. Agora remains cookie/static only and cannot act as a deputy for `/mcp/rpc` OAuth tokens.
- **MCP protocol versions** - Streamable HTTP advertises and accepts `2025-03-26`, `2025-06-18`, and `2025-11-25`.

### Fixed

- **Native client OAuth discovery** - Full-mode unauthenticated `/mcp/rpc` requests now return an empty HTTP 401 with a path-derived RFC 9728 `WWW-Authenticate` challenge. Invalid Bearers add `error="invalid_token"`; transport authentication failures never masquerade as successful JSON-RPC tool results.
- **MCP JSON-RPC lifecycle and parsing** - `/mcp/rpc` handles `ping`, requires nonempty `clientInfo.version` on `initialize`, rejects non-object/array `params`, and echoes recoverable request IDs on Invalid Request errors.
- **OAuth token exchange atomicity** - Authorization-code and refresh-token exchanges consume/revoke the grant and insert the new token pair in one database transaction.
- **OAuth form parse errors** - Malformed authorize/token form bodies return `invalid_request`; `invalid_target` is reserved for resource parameter problems after a successful parse.

### Documentation

- **Remote client and deployment acceptance** - Updated MCP/OAuth/API guidance to configure native clients directly with `/mcp/rpc`; added a provider-neutral release checklist using Keycloak only as Vega's documented upstream OIDC provider.

### Tests

- **Security and compatibility boundary** - Added trusted-origin/resource canonicalization, migration invalidation, non-burning concurrent grant redemption, OAuth continuation, metadata/challenge, transport, Origin, protocol-version, Agora, legacy `/mcp`, cookie/static, wrong-resource, and no-cookie-fallback coverage.

## [3.21.0] - 2026-07-18

### Added

- **Explicit SSO account linking and first Scrumboy password** - Authenticated users can connect the configured OIDC provider to a local-password account (`POST /api/auth/oidc/link/start`) or establish a first Scrumboy password after fresh SSO reauthentication (`/api/auth/oidc/set-password/*`). Sensitive flows require CSRF protection, short-lived hashed single-use server state, session binding, PKCE/nonce/`max_age=0`/`auth_time`, and Scrumboy 2FA when enabled. Migration `056_add_first_password_grants.sql` stores first-password grants.
- **`recover-owner` break-glass CLI** - Host-side owner recovery that can set or replace a local password without the IdP, without clearing 2FA configuration, and with revocation of that owner's sessions and pending local-login 2FA challenges. Does not run migrations.
- **Profile authentication method UI** - Settings → Profile surfaces effective local/SSO/dual state, owner outage warnings, **Set Scrumboy password**, and **Connect SSO**, with localized copy across public locales.

### Changed

- **OIDC login no longer auto-links by email** - Normal SSO login identifies accounts only by `(issuer, subject)`. Matching verified IdP email no longer silently attaches an OIDC identity to an existing local-password user; those users must sign in locally and use **Connect SSO**. Canonical `users.email` stays independent of mutable IdP email.
- **Local-auth-disabled gating** - When `SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED` is set, local login/reset surfaces and admin password-reset for local passwords stay unavailable; User Management hides nonfunctional Scrumboy-password actions.

### Documentation

- **Human auth** - Added `docs/authentication-api.md`, `docs/recovery.md`, and `docs/security.md`; rewrote `docs/oidc.md` for method model, canonical email, Connect SSO, and first-password flows; updated `README.md`, `FAQ.md`, and `docs/smtp.md`.

### Tests

- **Auth methods / recovery** - Store and HTTP coverage for first-password grants, explicit linking, rate limits, recovery-code consumption, and `recover-owner`; frontend i18n coverage for authentication wording and Settings profile/users/backup surfaces.

## [3.20.0] - 2026-07-15

### Added

- **OAuth 2.1 authorization server for MCP clients** - Full-mode support for MCP clients that use automatic OAuth discovery, PKCE, and Dynamic Client Registration (e.g. Claude Code's `claude mcp add --transport http`). Adds RFC 8414/9728 discovery (`/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource`), RFC 7591 `POST /oauth/register` (public clients only), consent-gated `/oauth/authorize`, `/oauth/token` (authorization code + refresh rotation), and RFC 7009 `/oauth/revoke`. OAuth access tokens are accepted as Bearer credentials on `/mcp` and `/mcp/rpc` additively alongside existing static API tokens and session cookies. Migration `055_add_oauth_authorization_server.sql` adds `oauth_clients`, `oauth_auth_codes`, `oauth_access_tokens`, and `oauth_refresh_tokens`.

### Changed

- **`SCRUMBOY_TRUST_PROXY` consumers** - Per-IP auth rate limiting now also covers OAuth DCR (`POST /oauth/register`) and `POST /oauth/token`. As before, `X-Forwarded-For` is honored only when TrustProxy is enabled.
- **OAuth HTML `Referrer-Policy`** - Login, consent, and error pages send `Referrer-Policy: same-origin` (not `no-referrer`) so classic browser form Approve POSTs that omit `Origin` still carry a same-origin `Referer` for consent CSRF validation, while cross-origin navigations continue to withhold `Referer`. Exact-origin matching remains required, so sibling subdomains remain rejected.

### Fixed

- **OAuth consent Approve in browsers that omit `Origin`** - `Referrer-Policy: no-referrer` had suppressed the `Referer` fallback used by `oauthConsentOriginAllowed`, so legitimate consent submissions could fail with “Invalid request origin.”

### Documentation

- **OAuth for MCP** - Added `docs/oauth.md` (discovery, DCR, PKCE, authorize/token/revoke, token lifetimes, deliberately unimplemented items); linked from `README.md` and `docs/mcp.md`. Documents consent Origin/Referer CSRF checks and `Referrer-Policy: same-origin`.

### Tests

- **OAuth** - Happy-path register → authorize → consent → token → MCP call; PKCE mismatch; expired/replayed auth codes; redirect URI mismatch; anonymous-mode 404s; refresh rotation/reuse rejection; revoked-token rejection by MCP; DCR validation (malformed redirect URI, loopback HTTP allowed); strict JSON Content-Type on DCR; DCR rate limit ignores spoofed XFF by default; consent Origin/Referer matrix (including Referer-only Approve and missing-header rejection); OIDC continuation with Referer-only consent approval.
- **MCP** - Invalid Bearer (including OAuth-shaped tokens) does not fall back to the session cookie.

## [3.19.0] - 2026-07-14

### Added

- **SMTP email + self-service password reset** - New optional `SCRUMBOY_SMTP_*` configuration enables outbound email via `net/smtp`/`crypto/tls` (no new dependency). When configured, `POST /api/auth/request-password-reset` lets users request a reset link by email; delivery is asynchronous with retry/backoff, mirroring the existing webhook delivery architecture. The response is always generic to avoid leaking account existence. The admin-generated manual reset-link flow (`POST /api/admin/users/{id}/password-reset`) is unchanged and remains available regardless of SMTP configuration.
- **Forgot password UI** - Sign-in shows a Forgot password control when self-service reset is enabled (full mode, local password auth, and the SMTP/encryption/public-base-URL capability below). The form posts to `request-password-reset` and returns the same generic success copy as the API.
- **`SCRUMBOY_TRUST_PROXY`** - Auth rate-limit IP keys default to connection `RemoteAddr` and ignore client `X-Forwarded-For` unless explicitly enabled (`1`/`true`/`on`/`yes`). Enable only behind a reverse proxy that overwrites/strips client XFF. Applies to login, 2FA, and request-password-reset limiters.

### Changed

- **Self-service reset operator constraints** - Capability (`selfServicePasswordResetEnabled`) and actual email sends require valid `SCRUMBOY_SMTP_HOST` / `SCRUMBOY_SMTP_FROM` (parseable RFC 5322 address, no CR/LF; port 1–65535), `SCRUMBOY_ENCRYPTION_KEY`, and a valid `SCRUMBOY_PUBLIC_BASE_URL` origin. Missing or invalid public base URL fail closed: the request endpoint still returns the generic success body, but no email is sent and the Forgot control stays hidden. Transient SMTP failures (dial/timeouts/4xx) retry with backoff; permanent failures (5xx and local validation/config errors) are logged once and not retried.
- **Webhook/mail shutdown flush** - `Server.Close` seals the webhook and mail delivery queues (no new entries), then gives in-flight drain/retry work a bounded chance to finish against the close context before exit. Once a worker observes close-context cancellation, it starts no further queued item or send attempt (an in-flight send may still finish under its own transport timeout).
- **`request-password-reset` CSRF + Content-Type** - Same `X-Scrumboy: 1` gate as other mutating auth JSON routes (missing header → 403), plus required `Content-Type: application/json` (charset parameters allowed; wrong type → 400).

### Documentation

- **SMTP** - Added `docs/smtp.md` covering configuration, TLS modes (STARTTLS/implicit/none), public base URL / encryption requirements, startup log states, verification steps, and example providers; cross-linked from `README.md` and `FAQ.md`.

### Tests

- **Mailer** - Send success/failure/auth-failure/STARTTLS-vs-implicit-TLS coverage against a hand-rolled fake SMTP listener (`internal/mailer/mailertest`), including a header-injection guard.
- **Mail queue/worker** - Enqueue/drain, capacity drop, 3-attempt retry/backoff, and bounded shutdown flush behavior.
- **HTTP API** - `request-password-reset` enumeration-safety (identical response for existing/non-existing accounts), rate limiting, CSRF/Content-Type rejection cases, and an end-to-end test asserting a captured email contains a valid reset token/link using `SCRUMBOY_PUBLIC_BASE_URL` (admin-generated links still honor `X-Forwarded-Proto` when the base URL is unset).
- **Trust proxy** - `clientIP` ignores spoofed XFF by default; honors first XFF hop when `TrustProxy` is set.
- **Forgot password UI** - Capability-gated Forgot control, form submit/back flow, and i18n coverage for the new auth copy.

## [3.18.26] - 2026-07-12

### Added

- **Multi-architecture container images** - GHCR images now publish for both `linux/amd64` and `linux/arm64` under a single manifest, allowing Docker to select the native architecture automatically.

### CI

- **Docker publishing** - Multi-platform builds cross-compile the Go binary on the runner's native architecture and use QEMU only for target-platform runtime-stage commands.
- **GHCR package visibility** - Removed the obsolete workflow step that attempted to change the container package to private, so visibility stays managed via GitHub Package settings.



## [3.18.25] - 2026-07-05



### Fixed

- **OIDC trailing-slash issuer** - Discovery accepts the normalized configured issuer or exactly the same issuer with one trailing slash (e.g. Authentik) without disabling issuer validation; stored OIDC identities still use the canonical configured issuer.



### Documentation

- **OIDC** - Updated issuer matching, discovery, and troubleshooting notes for trailing-slash providers.



### Tests

- **OIDC** - Discovery fallback, trailing-slash login identity storage, and rejection of mismatched ID-token issuers.



## [3.18.24] - 2026-07-01



### Added

- **CI workflow** - GitHub Actions (`.github/workflows/ci.yml`) runs Go (`go test ./...`) and frontend (`npm test`) on every push and pull request to `main`, with parallel jobs and `workflow_dispatch` for manual runs.



### Tests

- **Maintenance CLI tools** - Coverage for `dbquery`, `slugfix`, `tagcheck`, and `tagrecover` (report formatting, error paths, and legacy slug/tag recovery); core logic extracted into testable `run()` helpers.
- **Auth** - Password validation rules and password-reset token generate/parse/verify flows.
- **Database layer** - `db.Open` directory creation, SQLite pragmas, connection pool limits, and migration runner idempotency with current-schema landmark checks.
- **Event bus** - Fan-out publish delivery order, context propagation, and missing-ID/timestamp defaults.
- **HTTP API** - Auth rate limiter per-IP and per-email windows, stale-entry cleanup, and email normalization.
- **Project color** - Dominant-color extraction from avatar data URLs (invalid input, PNG channels, clamping).



### Documentation

- **README** - Tests status shield linked to the CI workflow on `main`.



## [3.18.23] - 2026-06-30



### Added

- **Windows executable releases** - GitHub Actions workflow builds, smoke-tests, and attaches `scrumboy-*-windows-amd64.exe` plus a matching `.sha256` checksum to GitHub Releases on publish; manual `workflow_dispatch` runs upload build artifacts for ad-hoc testing.



### Documentation

- **README** - Quick Start section for downloading the Windows exe from GitHub Releases, runtime `./data` layout, and optional `DATA_DIR` / `BIND_ADDR` overrides.



## [3.18.22] - 2026-06-30



### Fixed

- **2FA recovery code login** - Consuming a recovery code during sign-in no longer runs the mark-used update while the recovery-code SELECT cursor is open, avoiding SQLite writer lock contention that could deadlock login.



## [3.18.21] - 2026-06-30



### Documentation

- **Architecture diagrams** - Refreshed Mermaid sources and self-contained viewer (`docs/diagrams/`) for June 30, 2026: GHCR image as recommended Docker path, 23-locale i18n and RTL (`fa`), anonymous apex landing and `/{locale}/` routes, auth overlays vs URL routes, wall REST under `/api/board/{slug}/wall`, dual SSE endpoints (`/api/me/realtime` and board events), todo-assigned publisher wiring, feature flags, and 2FA encryption-key scope.
- **README** - Link to the architecture diagram viewer from the documentation section.



## [3.18.20] - 2026-06-29



### Added

- **Apex landing locale negotiation** - In anonymous mode, `GET /` redirects (302) to a supported regional landing (e.g. `/fr/`) when `Accept-Language` matches a public locale; English and unsupported languages stay on the indexable root. Deliberate visits to `/<locale>/` are never re-redirected. Responses use `Cache-Control: private` and `Vary: Cookie, Accept-Language`.
- **Locale preference cookie** - Public locale picks in the Auth topbar and Settings → Customization now mirror `scrumboy.locale` to a cookie so server-side apex negotiation can honor an explicit choice; regional landing bootstrap still seeds `localStorage` when browser language matches and no saved preference exists.
- **Mobile landing hero mascot** - Scrumboy mascot image shown on mobile viewports for all public locale marketing pages; Playwright layout checks added for representative locales.



### Changed

- **Chinese (**`zh`**) landing page** - Hero accent, localized capabilities section title and desktop CSS so CJK hero lines do not split mid-word.
- **Japanese (**`ja`**) landing hero** - Mobile hero keeps top Hero accent on one line.



### Fixed

- **Language dropdown** - Auth topbar and Settings locale picker lists no longer clip when they exceed the viewport; shared `locale-select` positioning and overflow handling updated with regression tests.



## [3.18.19] - 2026-06-24



### Added

- **Scrumboy board operator agent plugin** - Installable plugin package under `plugins/scrumboy-board-operator` for Codex, Claude, and other compatible agent workspaces: `.claude-plugin` / `.codex-plugin` metadata, a board-operator Skill (read-first MCP and Agoragentic workflows with approval-gated mutations), and eval cases for agent harness testing.



### Documentation

- **README** - Links to the board operator plugin from the MCP and documentation sections.



## [3.18.18] - 2026-06-24



### Changed

- **Localized landing meta descriptions** - Non-English anonymous landing pages now emit each locale's `landing.meta.description` in `<meta name="description">`, `og:description`, and `twitter:description`; landing generator and server tests updated.
- **Landing meta description copy** - Refined share-preview descriptions for **bn**, **de**, **es**, **fa**, **hi**, **id**, **it**, **ms**, **pl**, **ru**, **sw**, **tr**, **uk**, and **ur** (more natural phrasing; fewer English loanwords where localized terms fit better).



## [3.18.17] - 2026-06-24



### Changed

- **Localized landing CTA cards** - Deploy and anonymous-board choice-card headings on non-English landing pages now use each locale's `landing.deploy.title` and `landing.anon.title` catalog strings; landing generator and server tests updated for all public locales.
- **Ukrainian landing page** - Localized section title and choice-card headings on the generated **uk** marketing page.
- **Deploy CTA catalog copy** - Replaced literal "deploy" loanwords with natural phrasing in several locale catalogs (`ar`, `bn`, `es`, `fa`, `fr`, `hi`, `id`, `it`, `ms`, `pl`, `pt`, `sw`, `th`, `tr`, `ur`).



### Fixed

- **Language dropdown** - Restored vertical scrolling when the locale picker list exceeds the viewport.



## [3.18.16] - 2026-06-21



### Added

- **Six new UI locales** - Full frontend catalogs for Bangla (`bn`), Swahili (`sw`), Farsi (`fa`, with RTL layout), Polish (`pl`), Ukrainian (`uk`), and Malay (`ms`), each with its flag in the public locale picker.



### Changed

- **Localized landing pages** - Generated marketing pages for **bn**, **fa**, **ms**, **pl**, **sw**, and **uk** with per-locale hero taglines and multilingual feature-card copy; landing generator registry updated for the new public locales.



## [3.18.15] - 2026-06-19



### Added

- **Wall keyboard shortcuts** - **W** on the board opens Scrumbaby wall (desktop, durable boards). **S** toggles Select/Pan canvas mode while the wall is open. **Delete** deletes selected notes with the existing confirmation prompt (single note or batch count).



### Changed

- **Wall note edit** - **Escape** commits in-place note edits (same as Enter/blur) instead of discarding changes.



### Documentation

- `docs/wall.md` - Open wall (**W**), canvas mode toggle (**S**), **Delete** on selection, and Escape commit behavior.



## [3.18.14] - 2026-06-19



### Changed

- **Localized landing SEO** - Non-root anonymous landing routes (e.g. `/de/`, `/hi/`) emit `noindex,follow` while visible copy remains mostly English; root `/` stays indexable. Noindexed locale routes do not participate in the hreflang cluster yet; `/` emits only `en` and `x-default` hreflang to the root URL.
- **Locale landing hero layout** - Desktop-only tagline line breaks for **de**, **es**, **fr**, **id**, **ru**, **th**, and **vi** (injected per-locale CSS only); **ja** native hero copy/colors plus localized section title and choice-card headings; **ur** bidi-safe three-line desktop hero; hero title stacks above the mascot on wide viewports.



## [3.18.13] - 2026-06-18



### Added

- **Localized landing pages** - Public locale routes (e.g. `/de/`, `/hi/`) serve generated marketing HTML with per-locale `lang`, canonical, and hreflang metadata; hero titles keep **Kanban Boards** in English with a locale-specific taglines.
- **Landing generator** - `landing.template.html` and `scripts/generate-landing.mjs` build `landing.html` and `landing.locales/*.html` from i18n catalogs; npm `generate:landing` / `verify:landing` wired into the web build and test scripts.



### Changed

- **Landing feature cards** - Multilingual card leads on localized pages (locale slot taglines, **i18n** on English, `earth.svg` backdrop); markdown card uses **markdown + mermaid** image and copy; footer disclaimer also disclaims Mermaid affiliation.



## [3.18.12] - 2026-06-18



### Documentation

- **Architecture diagrams** - Brought `docs/diagrams/` up to date through 3.18.x (i18n catalogs, locale picker, API error localization, encryption-key startup, field tooltips, pre-auth locale picker); viewer header date set to June 18th 2026.



## [3.18.11] - 2026-06-18



### Added

- **Italian UI** - Full frontend catalog (`it`) with Italy flag in the public locale picker.



## [3.18.10] - 2026-06-18



### Added

- **Spanish (Latin America) UI** - Full frontend catalog (`es`) with Mexico flag in the public locale picker.



## [3.18.9] - 2026-06-18



### Added

- **Hindi UI** - Full frontend catalog (`hi`) with India flag in the public locale picker.



### Changed

- **Locale flag SVGs** - Optimized all vendored flags under `internal/httpapi/web/assets/flags/` with SVGO (`--multipass --final-newline`); normalized UTF-16/BOM encodings on `cn.svg`, `kr.svg`, `tr.svg`, `pk.svg`, and `th.svg` so the assets parse cleanly. Total flag payload ~12% smaller with unchanged visuals.



## [3.18.8] - 2026-06-18



### Added

- **Urdu UI** - Full frontend catalog (`ur`) with RTL document direction and Pakistan flag in the public locale picker.



## [3.18.7] - 2026-06-18



### Added

- **Thai UI** - Full frontend catalog (`th`) with Thailand flag in the public locale picker.



### Fixed

- **Auth topbar on mobile** - Pre-auth language selector stays on the right and the Scrumboy logo on the left on narrow viewports, including Arabic/RTL, instead of inheriting board topbar flex ordering.



## [3.18.6] - 2026-06-18



### Added

- **Vietnamese UI** - Full frontend catalog (`vi`) with Vietnam flag in the public locale picker.



## [3.18.5] - 2026-06-18



### Added

- **Indonesian UI** - Full frontend catalog (`id`) with Indonesia flag in the public locale picker.



## [3.18.4] - 2026-06-17



### Fixed

- **Arabic Settings modal on mobile** - Settings dialog shell is explicitly viewport-centered on narrow RTL viewports so it stays fully visible; modal content remains RTL.



## [3.18.3] - 2026-06-17



### Fixed

- **Pre-bootstrap encryption key startup** - Invalid `SCRUMBOY_ENCRYPTION_KEY` values no longer crash startup before bootstrap when no encrypted auth/security data exists; encrypted state still requires the original valid key.
- **Windows launcher key handoff** - Hardened local launcher key resolution so invalid existing candidates reach the Go startup checks instead of failing before database-aware validation.



## [3.18.2] - 2026-06-17



### Added

- **Simplified Chinese UI** - Full frontend catalog (`zh`) with China flag in the public locale picker.
- **Korean UI** - Full frontend catalog (`ko`) with South Korea flag in the public locale picker.
- **Turkish UI** - Full frontend catalog (`tr`) with Turkey flag in the public locale picker.
- **Japanese UI** - Full frontend catalog (`ja`) with Japan flag in the public locale picker.
- **Russian UI** - Full frontend catalog (`ru`) with Russia flag in the public locale picker.
- **Arabic UI (Modern Standard Arabic)** - Full frontend catalog (`ar`) with RTL document direction and minimal shell layout fixes for locale picker, auth, and dialogs.
- **Pre-auth language selector** - Public locale picker on the auth shell (sign-in, bootstrap, 2FA, password reset) using the same shared helper as Settings.
- **SVG flag icons for language selectors** - Auth and Settings language pickers now show vendored 3x2 SVG flags (from `country-flag-icons`, MIT) instead of emoji that degrade to regional letter codes on Windows/Chromium.



### Improvements

- **Custom locale picker** - Replaced native `<select>` with a small accessible listbox (keyboard navigation, click-outside close, flag + autonym labels).
- **Browser translation opt-out** - App shell marks the document as non-translatable so Chrome/Google Translate does not double-translate Scrumboy’s own i18n UI.



### Fixed

- **Wallpaper import errors** - Preserve raw backend decode error text on wallpaper upload failures instead of replacing it with a generic localized fallback.



## [3.18.1] - 2026-06-12



### Fixed

- **Auth post-login redirect** - Bootstrap, login, and 2FA completion now redirect using the sanitized `next` path from auth state instead of a raw URL that could still carry `oidc_error` query noise after OIDC cleanup.
- **Settings dialog i18n listeners** - Dynamic settings dialogs (e.g. Enable 2FA) release their locale-change listener on native `cancel`/`close`, preventing stale relocalization after the dialog is dismissed.



## [3.18.0] - 2026-06-12



### Added

- **Multi-language UI (i18n)** - Frontend translation layer with locale catalogs for English, German, French, and Portuguese (Brazil), plus a pseudo-locale for QA. Language can be chosen in Settings or inferred from the browser; preference is persisted locally.
- **Localized surfaces** - User-facing copy across auth/login, dashboard, projects, board, settings (profile, 2FA, users, backup/Trello import, charts, workflow, sprints, tag colors, push/PWA, VoiceFlow), todo and bulk-edit dialogs, field tooltips, nav labels, and the sticky-note wall.



### Improvements

- **Locale-aware formatting** - Shared date/number helpers replace ad hoc `toLocaleString` usage (e.g. dashboard long dates, burndown charts).
- **i18n build checks** - Locale copy scripts verify catalog parity and sync `dist/` bundles during the web build.



### Fixed

- **OIDC settings drift** - Restored missing localized OIDC provider labels after settings refactor.



## [3.17.8] - 2026-06-08



### Added

- **Field hover tooltips** - Native `title` hints on agile/scrum fields across the todo dialog, bulk edit, sprint create form, workflow setup, board search and sprint filters, VoiceFlow command input, and member role picker. Copy is centralized in `field-tooltips.ts`.



## [3.17.7] - 2026-06-07



### Added

- **Architecture diagram viewer** - Interactive Mermaid viewer under `docs/diagrams/` with split-pane markdown and diagrams, color-coded category tabs, and 12 Scrumboy architecture diagrams (overview, HTTP routing, bootstrap, data model, auth, features, integrations, frontend).



### Documentation

- `docs/diagrams/` - Local static server (`serve-diagrams.bat` / `serve.py` on port 8775) so the viewer can fetch markdown over HTTP; semantic yes/no branch label coloring aligned with the SPA Mermaid helper.



## [3.17.6] - 2026-06-02



### Fixed

- **Wall edge lines in Chrome/Edge** - Shift-drag connections were created but invisible in Chromium: the edge SVG overlay lived inside the 0×0 `.wall-content` transform anchor with `width/height: 100%` (== 0), so lines never painted. The overlay now uses a non-zero box with `overflow: visible`.



### Improvements

- **Wall zoom modifier** - **Shift**+scroll is now the primary zoom control on the wall (Ctrl/Cmd+scroll and trackpad pinch still zoom).
- **Wall canvas mode preference** - The Select/Pan toggle is remembered globally in the browser and applies to every project's wall.



### Documentation

- `docs/wall.md` - Shift+scroll zoom, global canvas-mode preference.



## [3.17.5] - 2026-06-02



### Improvements

- **Wall canvas mode** - Added a Select/Pan toggle for touch-screen navigation: Select keeps marquee drag, Pan lets empty-canvas mouse/touch drag move the wall and supports touch pinch zoom.



### Documentation

- `docs/wall.md` - Select/Pan mode toggle and touch pinch zoom.
- `docs/wall-viewport-manual-checklist.md` - Manual sign-off for canvas mode, touch marquee, pan swipe, and pinch zoom.



## [3.17.4] - 2026-06-02



### Added

- **Wall pan and zoom** - The sticky-note wall is now an infinite canvas (Mural-style): scroll to pan, Ctrl/Cmd+scroll (or trackpad pinch) to zoom, middle-drag or Space+drag to pan. A **fit view** control (⊡ button or **F**) recenters on all notes. Pan/zoom is remembered per board in the browser (`localStorage`); no server or data migration changes—existing note positions are unchanged at the default view.



### Improvements

- **Wall coordinates** - Notes can be placed at negative canvas coordinates (matching the server’s ±100000 bound). Drag, resize, marquee select, edge preview, and create-at-pointer all use a shared screen-to-canvas transform so gestures stay correct at any zoom.
- **Wall keyboard pan** - **Arrow keys** pan the canvas (hold **Shift** for larger steps), complementing scroll-wheel, middle-drag, and Space+drag for users without horizontal scroll or a middle button. Suppressed while editing a note or when focus is in an input/button.



### Fixed

- **Wall fit view** - Fit-to-notes can zoom out below the manual zoom floor (`FIT_ZOOM_MIN`) so widely spread notes actually fit on screen; manual zoom still bottoms out at 0.2× for legibility.
- **Wall viewport persistence** - Saved and loaded pan/zoom clamp pan against the stored zoom (not a stale module zoom), so reload after low-zoom sessions restores a consistent view.
- **Wall pan while closing** - Middle-drag and Space+drag document listeners are torn down if the wall closes mid-gesture, preventing ghost panning or surprise viewport state on the next open.
- **Wall wheel pan on Firefox** - Scroll-wheel deltas are normalized for line/page `deltaMode` so pan and zoom speed match pixel-mode wheels in Chromium.



### Documentation

- `docs/wall.md` - Pan, zoom, and fit-view controls.
- `docs/wall-viewport-manual-checklist.md` - Manual browser sign-off checklist for pan/zoom (real-browser verification; Vitest/jsdom alone is not sufficient for layout transforms).



## [3.17.3] - 2026-06-01



### Changed

- **Temporary board lifetime** - Link-expiring boards now use a **90-day** rolling `expires_at` window (`TemporaryBoardLifetimeDays`), applied at creation, on import paths, and when `UpdateBoardActivity` refreshes activity (throttled to once every 5 minutes). Previously the window was 14 days.



### Fixed

- **Expired temporary boards** - Once `expires_at` is in the past, board reads and mutations return **404** until the project row is removed, including todo/tag routes and import-into-board targets. Rename and claim already refused expired boards; other paths now match.



### Improvements

- **Expiration cleanup scope** - Comments and operator docs clarify that `DeleteExpiredProjects` removes every expired temporary board (anonymous and authenticated), not only unowned paste boards.



### Tests

- **Temporary board expiration** - Store and HTTP coverage for 90-day initial expiry, rolling `UpdateBoardActivity` refresh, blocked anonymous project delete, expired-board **404**s, import replace forbidden in anonymous mode, anonymous-mode PATCH rename rules, authenticated temp cleanup, todo cascade on expiry, and append-only `audit_events` rows surviving project deletion.



### Documentation

- `FAQ.md` - New **“What is a temporary board?”** entry (sharing, 90-day rolling expiry, activity refresh).
- `docs/roles_and_permissions.md` and `docs/audit_trail.md` - Expiration wording and `audit_events` retention vs project cleanup.



## [3.17.2] - 2026-05-29



### Fixed

- **Dashboard sprint split** - Corrected SQL placeholder argument order for assigned sprint/backlog counts.



### Tests

- **Dashboard summary** - Coverage for unassigned work, active sprint assignment, and planned sprint backlog bucketing.



## [3.17.1] - 2026-05-28



### Fixed

- **Web Push / VAPID discovery** - Exposes `pushConfigured` on `GET /api/auth/status` so the SPA can gate auto-subscribe and Settings without probing `/api/push/vapid-public-key`. Push is enabled only in full mode with both VAPID keys set; partial or anonymous-mode key pairs are ignored.
- **Docker deployments** - `docker-compose.yml` forwards `SCRUMBOY_VAPID_`* and `SCRUMBOY_DEBUG_PUSH` into the container environment.



### Improvements

- **Startup logging** - Server logs whether Web Push is enabled, disabled, partially configured, or blocked by anonymous mode.



### Tests

- **Auth status / push config** - Coverage for `pushConfigured` across full, partial, and anonymous VAPID setups.
- **Router / Settings** - Auto-subscribe gating and Settings push UI use auth status instead of live VAPID endpoint probes.



### Documentation

- `docs/pwa.md`, `README.md`, `API.md`, and `scrumboy.env.example` - Docker verification steps and VAPID env wiring.



## [3.17.0] - 2026-05-28



### Features

- **Todo notes Mermaid preview (Phase 1B)** - Optional Mermaid rendering for fenced ````mermaid` blocks inside the existing todo Notes **preview** tab. Mermaid stays preview-only: notes still persist as raw `todos.body`, and board cards, notifications, exports, and server payloads do not render Markdown or diagrams.



### Improvements

- **Layered feature gates** - Added `SCRUMBOY_MERMAID_NOTES_ENABLED` as a Markdown sub-flag. Mermaid is active only when both `SCRUMBOY_MARKDOWN_NOTES_ENABLED=1` and `SCRUMBOY_MERMAID_NOTES_ENABLED=1` are set.
- **Preview safety** - Mermaid lazy-loads from a vendored runtime, initializes once with `securityLevel: "sandbox"`, strips user `%%{init: ...}%%` / `%%{initialize: ...}%%` directives before render, and falls back to escaped source for diagram-specific failures instead of dropping the user out of preview mode.



### Frontend

- **Markdown preview pipeline** - Mermaid fence placeholders are resolved after the existing Markdown sanitization step, keeping the normal allow-list unchanged for non-Mermaid Markdown.
- **Runtime loading** - Ships `/vendor/mermaid.min.js` through the vendor sync/verify pipeline, but does not eagerly load or service-worker precache Mermaid.



### Tests

- **Server/config** - Added coverage for `SCRUMBOY_MERMAID_NOTES_ENABLED` parsing and `mermaidNotesEnabled` on auth status responses.
- **Preview rendering** - Added Mermaid fence rendering, directive stripping, fallback behavior, and stale async rerender cancellation coverage.



### Documentation

- **Operator docs** - Updated `docs/markdown&mermaid.md`, `FAQ.md`, and `scrumboy.env.example` for Markdown + Mermaid preview enablement.



## [3.16.2] - 2026-05-26



### Improvements

- **Shared confirm and prompt dialogs** - `showConfirmDialog` and new `showPromptDialog` use the app `dialog` styling (header, footer, danger confirm) with intent-based close handling so outside-click dismissal and programmatic `dialog.close()` resolve to the correct choice instead of false negatives.
- **Todo dialog unsaved changes** - Closing the todo editor (X, Escape, outside click, or app-level close) prompts to discard when title, notes, tags, status, estimation, assignee, or sprint differ from the snapshot taken when the dialog opened.
- **Settings workflow tab** - Switching away from Workflow with a dirty lane draft prompts to discard unsaved changes before re-rendering.
- **Project rename** - Board and Projects rename flows use `showPromptDialog` instead of the browser `prompt()`.
- **Member management** - Demote and remove-member actions on the board use `showConfirmDialog` instead of `window.confirm()`.



### Frontend

- **Modal outside click** - Backdrop/outside closes dispatch a cancellable `scrumboy:dialog-request-close` event so dialogs with dirty-state guards can intercept close attempts.



### Tests

- **Todo close guard** - Dirty detection, discard/cancel paths, and interaction with the close-request event.
- **Utils dialogs** - Confirm/prompt intent resolution and `confirmDelete` wrapper.
- **Projects** - Rename prompt and delete confirmation wiring.
- **Modal outside click** - Close-request event behavior.



### Tooling

- `check-delete-confirms` - CI guard now rejects raw `alert()`, `confirm()`, and `prompt()` in maintained frontend sources (not only delete confirms).



## [3.16.1] - 2026-05-26



### Fixed

- **Real burndown chart (sprint domain)** - Sprint charts use UTC day boundaries for the time axis and subtitle range, filter sprint points with half-open day intervals, and show clear fallback copy when data is empty, sprint-scoped but unusable, or only a single sample (instead of mounting a misleading one-point chart).
- **Settings → Charts burndown** - Sprint list cache invalidates when the active board slug changes, so burndown navigation and sprint-scoped fetches stay aligned after switching projects.
- **Board realtime refresh during drag** - SSE-driven board reloads no longer schedule a forced refresh while a card drag is active, and drag-in-progress always defers (never force-flushes) pending refreshes, fixing intermittent freezes when moving notes between lanes.



### Tests

- **Burndown** - UTC sprint bounds, single-sample fallback, and mount guard behavior.
- **Settings charts** - Sprint cache keyed by slug and default sprint index selection.
- **Board realtime** - Drag vs non-drag guard deferral and force-timer behavior.



## [3.16.0] - 2026-05-15



### Features

- **Todo notes Markdown preview (Phase 1)** - When `SCRUMBOY_MARKDOWN_NOTES_ENABLED=1` (also accepts `true` / `on` / `yes`), the todo dialog Notes field gains **markdown** / **preview** tabs with a sanitized Markdown preview (headings, emphasis, lists, blockquotes, inline/fenced code, horizontal rules, and safe `http` / `https` links). Todo **Title** and board card titles stay plain text; notes still persist as the raw `todos.body` string with no schema changes.
- **Auth status flag** - `/api/auth/status` and bootstrap auth payloads expose `markdownNotesEnabled` so the UI only shows preview controls when the server has opted in.



### Improvements

- **Markdown preview hardening** - Preview rendering uses **markdown-it** with HTML disabled, **DOMPurify** with a tight tag/attribute allow-list, image syntax rendered as escaped text (no inline images), stripping of `iframe` / `object` / `embed` / `script`, and link filtering that allows `http` / `https` plus safe relative/hash/query links while rejecting protocol-relative URLs and non-web schemes (`javascript:`, `data:`, `mailto:`, `tel:`, etc.). External links get `rel="noopener noreferrer"` and `target="_blank"`.



### Frontend

- **Vendor assets** - Ships `/vendor/markdown-it.min.js` and `/vendor/purify.min.js` (eager-loaded, service-worker precached) with `verify-vendor` / `sync-vendor` scripts to guard missing browser dependencies.



### Tests

- **Markdown preview** - Supported subset rendering, safe vs rejected link schemes, and neutralization of raw HTML, dangerous links, and image syntax.
- **Todo dialog** - markdown/preview tab behavior gated on `markdownNotesEnabled`.
- **Server/config** - `SCRUMBOY_MARKDOWN_NOTES_ENABLED` parsing and `markdownNotesEnabled` on auth status responses.



## [3.15.4] - 2026-05-05



### Features

- **Trello import (v1)** - Import Trello boards into Scrumboy from exported Trello JSON so you can migrate existing projects without recreating cards by hand.



## [3.15.3] - 2026-05-05



### Improvements

- **Windows launcher key resolution** - Added a launcher helper flow to resolve and apply `SCRUMBOY_ENCRYPTION_KEY` from supported local sources for `win_run_full.bat` and `win_run_anonymous.bat`.



### Documentation

- **README and env example alignment** - Updated docs and examples to match the launcher-based encryption key guidance for local Windows runs.



## [3.15.2] - 2026-05-03



### Improvements

- **Anonymous mode landing (**`/`**)** - Replaced `web/landing.html` with redesigned page.
- **Landing assets** - Optimized image file sizes for `web/` resources used by the anonymous landing page (smaller JPEG/PNG payloads embedded in the binary).
- **Settings → Customization** - **VoiceFlow** is hidden when `/api/auth/status` is unavailable (**anonymous server mode**), aligned with wallpaper/profile gating so users do not see a preference that does not apply to anonymous boards.



### Frontend

- `dist/dialogs/settings.js` - Kept in sync with `modules/dialogs/settings.ts` for the VoiceFlow customization conditional.



## [3.15.1] - 2026-04-26



### Improvements

- **Agora (HTTP edge for MCP)** - `POST /agora/v1/invoke` requires an `arguments` field (**400** / `missing arguments` when absent). `arguments: null` normalizes to empty tool input where applicable. The outer invoke JSON always includes `arguments`. JSON-RPC `error.data` from MCP is preserved through the Agora adapter envelope.



### Documentation

- **Agoragentic** - `docs/agoragentic.md` (expanded guide), `docs/examples/agoragentic-manifest.json`, and a short pointer from `docs/mcp.md`.



### Tests

- **Agora** - Missing `arguments`, null `arguments`, JSON-RPC error `data` passthrough, stable discover envelope shape (`ok` / `result` / `error`), and array-shaped structured MCP results.
- **MCP** - Todo sprint patch schema and behavior in `adapter_test`, `jsonrpc_test`, and `todos_tools_test`.



## [3.15.0] - 2026-04-23



### Additions

- **Agora (HTTP edge for MCP)** - `POST /agora/v1/discover` and `POST /agora/v1/invoke` delegate in-process to the same MCP JSON-RPC path as `POST /mcp/rpc`, with an adapter outer envelope, JSON 404/405 for the `/agora/v1` namespace, and header auth passthrough. Wired ahead of the MCP route in the HTTP server.



## [3.14.5] - 2026-04-22



### Enhancements

- **Wall (Scrumbaby)** - **Right-click** a sticky note opens an in-dialog context menu: **Create Todo from Note** (opens New Todo with the note text seeded into the title field) and **Delete** (same confirmation pattern as drag-to-trash). Menu is mounted under the wall dialog and cleans up on every exit path via the wall `AbortSignal`.
- **Wall (Scrumbaby)** - **Multi-select delete** behavior is clearer: labels and prompts reflect how many notes are targeted; **right-click on a note that is not part of the current selection** deletes only that note without disturbing the rest of the selection; trash-drop and post-delete selection clearing align with the new flows.
- **Todo dialog** - `openTodoDialog` accepts optional `initialTitle` in create mode; seed text is collapsed to a single line (whitespace normalized) and respects the title input `maxLength` when set.



### Documentation

- `docs/WALL.md` - Documents the note right-click menu and distinguishes it from drag-to-trash delete.
- **README** - Adds a short **Sticky-Note Wall** bullet under Features (links to `docs/WALL.md`).



### Tests

- `wall-note-context-menu`, expanded `wall-interactions` / `wall-gesture-matrix`, and `todo-initial-title` coverage for the new behavior.

---



## [3.14.4] - 2026-04-22



### Improvements

- **Wall (Scrumbaby)** - SSE `wall.refresh_needed` handling is debounced in `wall-realtime` so bursts coalesce into a single `refetchDoc`/apply within a short window. While a local drag is in progress, the debounce re-arms via `isDragActive` / `setDragActive` (`wall-state`, `wall-drag-controller`) so the client does not refetch mid-drag; `wall` teardown clears the drag flag if the dialog closes during a drag.
- **Wall (Scrumbaby)** - After a successful wall document fetch, simple single-note field updates against an unchanged note and edge id set apply incrementally via `updateNoteElement` instead of wiping `innerHTML` and rebuilding the whole surface. Reduces hitching and visible blink after text saves when the server echoes `refresh_needed`. Full rebuild remains the fallback for structural changes. Covered by `wall-incremental-apply.test.ts`.



### Fixes

- **Wall (Scrumbaby)** - Right-click on a note for delete confirmation no longer arms the delayed single-click color cycle (primary-button guard before `armNoteInteraction`, defensive `cancelColorTimer` on the note `contextmenu` path). Adds a gesture-matrix test that replays `pointerdown` and `pointerup` with button 2 around `contextmenu`.

---



## [3.14.3] - 2026-04-22



### Improvements

- **Wall (Scrumbaby)** - Phase 1 drag transient coalescing: during multi-note drag, `wall-drag-controller` stores per-note positions each frame and drives a single group coalesce timer (`DRAG_TRANSIENT_COALESCE_MS`, 150ms) that flushes one `POST /wall/transient` per moved note when due, instead of per-participant per-`rAF` `scheduleTransient` calls. `TRANSIENT_COALESCE_MS` (100ms) is unchanged for drag-end and other callers (existing assertions preserved). Pointer-up clears any pending group timer before the existing drop-path `scheduleTransient` + flush so the final-position sequence stays the same.

---



## [3.14.2] - 2026-04-22



### Improvements

- **Wall (Scrumbaby)** - Wall client code split into focused modules (state, selection, API, drag/resize, realtime, edit controller) for easier maintenance and safer future changes.
- **Wall (Scrumbaby)** - Failed `POST /wall/transient` calls are counted and logged on a throttle; set `window.__scrumboyWallDebug = true` to surface `console.warn` for operator debugging without spamming normal sessions.
- **Tests** - Broader wall gesture and modal regression coverage (including confirm-dialog close paths and outside-click behavior).



### Fixes

- **Delete confirmation dialogs** - `showConfirmDialog` resolves reliably on every close path (including programmatic close), so follow-up flows such as drag-to-trash on desktop are not left with a hung promise.
- **Wall dialog** - Fullscreen wall uses an explicit modal contract (`data-dialog-content-root`, `data-no-outside-close`) so global outside-click handling does not treat in-canvas clicks as “outside” the dialog.

---



## [3.14.1] - 2026-04-21



### Enhancements

- **Wall (Scrumbaby)** - UX refinements on the sticky-note wall: visual branding polish and clearer wall guidance/instructions so note controls are easier to discover.



### Fixes

- **Delete confirmation dialogs** - Confirmation behavior is now wired consistently across the app; wall interactions include explicit right-click delete confirmation flow updates.

---



## [3.14.0] - 2026-04-21



### Enhancements

- **Wall (Scrumbaby)** - Sticky-note wall for **durable** project boards: full-viewport canvas, move and resize notes, single-click color cycle, double-click edit, right-click empty canvas to create, Shift-drag connections between notes, marquee and Ctrl/Meta multi-select with group drag and batch trash delete, real-time updates for collaborators. Desktop topbar entry; optional instance opt-out with `SCRUMBOY_WALL_ENABLED`. Controls summarized in `docs/WALL.md`.

---



## [3.13.1] - 2026-04-20



### Enhancements

- **VoiceFlow** - More reliable spoken **todo-by-title** handling: deterministic title references, clearer disambiguation, improved resolution (including title-target alternatives and suffix/number normalization in titles), with expanded coverage.

---



## [3.13.0] - 2026-04-20



### Features

- **VoiceFlow (voice commands)** - Board microphone opens a command modal supporting **create / move / assign / delete / open todo**, with Safe-Mode review and Hands-Free speech execution. Commands are parsed deterministically: speech alternatives are arbitrated into a single canonical command (or rejected as ambiguous), and spoken IDs like “number one” normalize to `1` before resolution/execution.

---



## [3.12.0] - 2026-04-16



### Improvements

- **Maintainability** - Backend router split into resource-focused files; frontend settings, todo dialog, and board modules decomposed behind stable facades; characterization tests added for extracted seams and key board routes.

---



## [3.11.10] - 2026-04-07



### Improvements

- **Board activity** - `UpdateBoardActivity` uses a single conditional `UPDATE` (throttled `last_activity_at`, rolling `expires_at` when expiring) instead of read-then-write. A missing project `id` still returns `ErrNotFound`; throttled calls return nil.

---



## [3.11.9] - 2026-04-07



### Improvements

- **Board reads (durable projects)** - Full board loads (`GetBoard`, `GetBoardPaged`, including the high-card-count per-lane path) and **MCP** `board.get` no longer call `UpdateBoardActivity` when `expires_at` is unset. **Expiring** boards keep the same throttled `last_activity_at` **/ rolling** `expires_at` behavior on those reads; **lane-only** pagination was already unchanged. Todo mutations still refresh activity as before.



### Tests

- `internal/store` - `TestDurableBoardRead_DoesNotRefreshLastActivityAt`, `TestExpiringBoardRead_RefreshesLastActivityWhenStale`.
- `internal/httpapi` - `TestGetBoard_ActivityTrackingBestEffort` asserts the `backlog` column key in board JSON (workflow `column_key`), not legacy `BACKLOG`.

---



## [3.11.8] - 2026-04-07



### Fixes

- **Board - lane pagination** - `ListTodosForBoardLane` now derives `nextCursor` **from the last returned row** after trimming to `limit` (aligned with `flushLane`), fixing skipped rows, duplicate IDs across pages, and incorrect **filtered drag/drop** boundary fetches that used `limit=1` with the lane cursor.
- **Assignments - notifications** - `todo.assigned` SSE includes `projectSlug` (from the project row already loaded on assignee create/update; no extra DB round trip). Client uses centralized `resolveNotificationProjectSlug` (map → catalog → event) with **persisted row reconciliation** when the catalog slug changes.



### Tests

- `internal/store` - Pagination boundary contract, tag-filtered multi-page invariants, and related lane tests.
- `internal/httpapi` - Eventbus regression asserts `projectSlug` on wire; `TestAPI_BoardPagedAndLaneEndpoint` uses canonical `backlog` column keys in JSON and lane URL.
- `internal/httpapi/web` - Vitest for `resolveNotificationProjectSlugCore`.

---



## [3.11.7] - 2026-04-05



### Fixes

- **Router (full mode)** - Logged-out visitors opening a **board URL** (`/{slug}`) are no longer sent to the **login UI** before the app loads the board. The client-side gate still applies to `/projects` and the **dashboard** only; board access for anonymous users (e.g. shareable **temporary** boards) is enforced by `GET /api/board/{slug}` as before.

---



## [3.11.6] - 2026-04-05



### Fixes

- **Board (mobile)** - Lane tab **rounded corners** apply to **all** workflow keys via a generic `.mobile-tab` rule (not only the five built-in `[data-tab="…"]` presets). **Workflow color** changes from Settings update **mobile tabs and tab drop zones** on in-place board refresh (shared `mobile-lane-tabs` helpers); `initDnD` runs after the strip is final so Sortable targets stay valid. In-place sync uses **key→element maps** instead of repeated DOM scans.
- **Board (workflow keys)** - Client fallback `columnsSpec()` and default **lane meta / mobile tab** state use the same **canonical column keys** as the store/API (`backlog`, `doing`, etc.). **Legacy** `mobileTab_`* **localStorage** values (uppercase) map to current keys. `.card--doing` matches API todo `DOING` border styling; optimistic drag styling maps `doing` → existing `in_progress` card classes.



### Improvements

- **Board** - `data-tab` **/** `data-status` **/** `data-column` (and similar) use `escapeHTML` on lane keys in full render and incremental updates for parity with rebuild paths.
- **Dashboard** - **Load more**: mobile uses the same **▼** affordance as board lanes (centered); desktop keeps a ghost **Load more** button; `aria-busy` and clearer `aria-label`; glyph as explicit **Unicode** (`\u25BC`) in source.



### Tests

- `internal/httpapi/web_assets_test.go` - Asserts **CSS** preset selectors match canonical default keys, `columnsSpec` keys, `buildMobileTabsInnerHtml` structure (tabs + drop zones), board sync helpers, and `.card--doing`. Comments note these are **embedded-source checks**, not browser/E2E coverage (manual QA still required for DnD and workflow mutations).

---



## [3.11.5] - 2026-04-05



### Features

- **Wallpaper** - Optional built-in image at `/wallpapers/default.jpg`: empty preference tries to load it; if the file is missing or fails to load, wallpaper stays **off** (no bundled placeholder). **Builtin** mode is client-only in **localStorage**; server prefs remain **off** / **color** / **image** as before.
- **Settings → Customization** - When a wallpaper is active, the Settings dialog uses a lighter **backdrop** and a slightly translucent panel so the same background shows through; tuned for readability (stronger panel and backdrop than the first pass).



### Improvements

- **Board** - Lane **column** backgrounds use a light `color-mix` tint from each workflow lane’s `color` when the API provides it (`col--lane-tint` / `--lane-accent`), so custom lane keys and themed projects match the header again-not only the five fixed `data-column` CSS rules in light mode.

---



## [3.11.4] - 2026-04-05



### Features

- **Assignments - notification panel** - The bottom-right badge **toggles** an inbox panel (`#global-notification-panel`) instead of clearing the count on click. **localStorage** list `scrumboy_notifications_v1_{userId}` stores up to **100** assignment rows (prepend, dedupe by event **id** or **projectId + todoId + type**), with **read/unread** state and **“Mark all as read”**. Rows open `/{slug}?openTodoId={id}` via the SPA router when a project slug is known; slugs are filled from the existing **projects** cache (dashboard / project list / board load) or resolved on demand when needed.
- **Web Push (PWA)** - **Service worker** `notificationclick` opens `/{projectSlug}?openTodoId={todoId}` when the push payload includes both fields (otherwise `/`), focusing an existing window and using `WindowClient.navigate` when supported.



### Improvements

- **Assignments - performance** - Inbox updates stay off the realtime hot path: **no** `GET /api/projects` during `todo.assigned` handling; **debounced** persistence and `notifications:updated` emissions reduce **localStorage** and UI churn during bursty SSE. Legacy `incrementUnread()` / `scrumboy_unread_v1_` remain for migration; the badge count is driven by **unread rows in the inbox list**.

---



## [3.11.3] - 2026-04-05



### Features

- **Board (mobile)** - When a todo drag starts, lane tabs briefly flash (**300ms**) so it is obvious they accept drops; tab labels stay readable above the drop overlays.
- **Web Push (PWA)** - After sign-in, the client auto-subscribes when **both** VAPID keys are set on the server; `SCRUMBOY_PUSH_BY_DEFAULT_IF_VAPID` removed (VAPID presence is the operator signal). Per-user autosub progress in **localStorage** with resilient retry when the permission prompt is dismissed vs blocked.



### Fixes

- **Board (drag-and-drop)** - Success toast **“Todo moved to …”** only when the todo changes **lane**; same-lane reorder no longer shows a redundant toast (lane titles still come from the board workflow, not hardcoded names).



### Improvements

- **Settings → Customization** - **Background notifications (PWA)** is grayed out with a one-line notice when Web Push is unavailable (no VAPID on the server, or anonymous board mode).



### Documentation

- `docs/mcp.md` - MCP documentation added/expanded.
- `docs/pwa.md` - Push flow and env vars aligned with streamlined enablement; key generation note includes **[VapidKeys.com](https://vapidkeys.com/)**.

---



## [3.11.2] - 2026-04-04



### Fixes

- **Web Push (PWA)** - `notificationclick` focuses an existing same-origin app window or opens `/`; no navigation by `projectSlug` / `todoId` (payload fields kept for a future notification center). `focus()` that does not return a client still falls through to `openWindow('/')`.
- **Assignment chime (mobile)** - `notify.mp3` added; `assignmentNotify` uses `<audio><source>` with **MP3 first** and **Ogg** second so **iOS Safari** (no Vorbis/Ogg decode) can play the sound. Toast and unread badge behavior unchanged.



### Improvements

- **Web Push API** - `GET /api/push/vapid-public-key` and `POST /api/push/subscribe` return **503** when VAPID is incomplete (either public or private key missing). `DELETE /api/push/unsubscribe` unchanged so rows can still be removed if keys are later disabled.
- **Router (anonymous mode)** - Initial load no longer calls `unsubscribeFromPush` (push is unavailable in anonymous mode; avoids pointless local churn).



### Other

- **README** - VAPID-related env table dashes normalized (encoding-safe).
- **Dependencies** - `github.com/SherClockHolmes/webpush-go` listed as a direct module dependency; `go mod tidy`.
- **Comments** - `router.ts`: logged-out push cleanup is best-effort per device; server DELETE may fail after auth teardown; stale DB rows are pruned when send fails.
- **Tests** - `internal/httpapi/push_routes_test.go`, `push_notify_test.go` for push routes and notifier edge cases.

---



## [3.11.1] - 2026-04-04



### Fixes

- **Project list** - Invited users now see **authenticated** temporary boards (with a creator) they belong to via `project_members`. The membership branch does not apply when `creator_user_id` is null, so anonymous paste boards never appear from stray membership rows alone.
- **Todo dialog (roles)** - **Viewers:** read-only title, status, body, links; Save off; “View Todo” when nothing to save. **Contributors:** title and status locked (body-only when assigned, same as API). Submit handler checks permissions; viewers no longer enter bulk-select via Ctrl/Cmd+click on cards.



### Other

- **Keycloak (local dev)** - `docs/keycloak/realm-scrumboy-local.json` import + `docs/keycloak/README.md` (issuer env, public-client secret placeholder).
- **Tests** - `internal/store/list_projects_test.go` for temp-board listing.

---



## [3.11.0] - 2026-04-04



### Features

- **App-wide realtime (full mode)** - `GET /api/me/realtime` merges the user hub stream with `hub.Subscribe` for every project from `ListProjects` (one `EventSource` while logged in). `Hub` adds `SubscribeUser` / `EmitUser`; `sseBridge` duplicates `todo.assigned` to the assignee’s user channel (same JSON as the project emit). Wire events include stable `id` for client dedupe; `refresh_needed` from the assignment path uses a distinct composite id so it does not collide with the assignment payload.
- **Frontend** - `core/realtime.ts`: global stream, `seenEvents` dedupe before side effects, `emit('realtime:event')`. Logged-in boards listen on the bus only (no per-board `EventSource`); anonymous boards keep `/api/board/{slug}/events`. Strict rule: never both connections at once.
- **Unread badge** - `core/notifications.ts`: count, optional per-user `localStorage`, `#global-notification-badge` (bottom-right), `notifications:updated` bus; increments only after dedupe and assignee match; skips increment when already on that project’s board; clear on badge click; hydrate/clear on user change in `router.ts`.



### Other

- **Settings / Customization** - Desktop notification status copy uses a regular hyphen after **Enabled** (was an em dash). Assignment badge hover `title` / `aria-label`: *N todos have been assigned to you* (singular phrasing for count **1**).

---



## [3.10.0] - 2026-04-04



### Features

- **Event bus + SSE** - `internal/eventbus` fanout; `PublishEvent` on the server. Board refresh / members events go through the bus; `sseBridge` keeps the same SSE JSON as before.
- `todo.assigned` - Published after commit from `CreateTodo` / `UpdateTodo` when assignee changes (non-anonymous temp boards). SSE uses reason `todo_assigned`; handlers skip duplicate `todo_created` / `todo_updated` refresh when `AssignmentChanged`.
- **Webhooks (full mode)** - `POST` **/** `GET` **/** `DELETE` `/api/webhooks` (maintainer, session; **404** in anonymous mode). Migration **050**; optional HMAC `X-Scrumboy-Signature`; async queue + worker, retries, JSON envelope with event `id` (for idempotency). Dispatcher enqueues in a goroutine with a detached context so SSE is not blocked.



### Fixes

- **Shutdown** - HTTP `Shutdown` before cancelling the webhook worker.
- **CreateTodo** - Same `!isAnonymousBoard` gate as `UpdateTodo` for assignment events.



### Other

- Tests: `eventbus_regression_test.go`. Docs: README webhooks section + TOC. Dep: `github.com/google/uuid`.

---



## [3.9.4] - 2026-04-04



### Fixes

- **OIDC / SSO - account linking for existing users** - When a user signs in with **Continue with SSO** and the IdP returns a **verified** email that already matches a `users` row (e.g. bootstrap owner or admin-created account from before OIDC), Scrumboy now **links** the `(issuer, subject)` identity in `user_oidc_identities` to that user instead of failing with a duplicate-email conflict. Local password hashes are unchanged; SSO and password login can both work for the same account when local auth remains enabled. Integration test `TestOIDCAutoLinkExistingUser` covers the full callback flow; the test **fake IdP** now relays `nonce` from authorize → token so end-to-end OIDC tests match real providers.

---



## [3.9.3] - 2026-04-05



### Improvements

- **Board search (Escape)** - While the search field is focused, **Esc** blurs it and, when there is text, clears the query using the same path as the clear control (`setSearchParam("")` + board reload). Escape handling runs **before** the global modal gate so search dismisses consistently.
- **Settings** - **Tab** cycles the visible settings tabs (wrapped); **Shift+Tab** is left for normal focus. Tab switching goes through a single `switchSettingsTab` helper (workflow dirty confirm, cache invalidation, re-render). Sprints tab empty copy now says **Create one above** (the form is above the list).
- **Main navigation** - **Shift+Tab** cycles **Dashboard → Projects → Temporary** in reverse (**Tab** still cycles forward). Tab vs Shift+Tab are dispatched explicitly by chord so the two actions cannot both run.
- **Dashboard** - Initial dashboard load also fetches `/api/projects` so chip counts stay correct on a direct `/dashboard` visit; failed project fetch does not wipe an existing in-memory list.
- **Projects / Dashboard chips** - **Temporary** vs **Temporary Boards** label uses one shared helper (`temporaryBoardsNavLabel`, **767px** breakpoint) so dashboard and projects stay aligned.

---



## [3.9.2] - (no release)



### Note

- **Version number skipped in git** - There is no commit in this repository that sets `internal/version/version.go` to **3.9.2**, and no `README` / `CHANGELOG` reference to **3.9.2** before this note. After **3.9.1**, the next bump was **3.9.3** (commit `2c5b576`, *multiple UX enhancements…*). No separate user-facing changes are recorded under **3.9.2**; see **3.9.1** (OIDC `dist/` rebuild) and **3.9.3** (UX items above) for work in that window.

---



## [3.9.1] - 2026-04-04



### Fixes

- **OIDC auth UI (embedded** `dist/`**)** - Rebuilt `internal/httpapi/web/dist/` so the compiled bundle matches `modules/`: router applies `oidcEnabled` / `localAuthEnabled` from `GET /api/auth/status`, and the login screen shows **Continue with SSO** when OIDC is configured (previously only TypeScript sources were updated in **3.9.0**, so production builds loading `dist/router.js` did not surface the SSO button).

---



## [3.9.0] - 2026-04-03



### Features

- **OIDC / SSO (optional)** - Single sign-on when all four env vars are set: `SCRUMBOY_OIDC_ISSUER`, `SCRUMBOY_OIDC_CLIENT_ID`, `SCRUMBOY_OIDC_CLIENT_SECRET`, `SCRUMBOY_OIDC_REDIRECT_URL`. Uses OAuth 2.0 Authorization Code with **PKCE (S256)** and a confidential client; **OIDC Discovery** and **JWKS** for the ID token; claims from the ID token only (no Userinfo). Successful login creates a normal `scrumboy_session` (no JWTs in the browser). Endpoints: `GET /api/auth/oidc/login` (optional `return_to`), `GET /api/auth/oidc/callback`. `GET /api/auth/status` adds `oidcEnabled` and `localAuthEnabled`. Optional `SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED=true` disables password bootstrap/login while OIDC is configured. In **anonymous** mode, OIDC routes return **404** like other auth actions.
- **Auth UI** - **Continue with SSO** when OIDC is enabled; `oidc_error` query handling for failed callbacks.
- **Database** - New `user_oidc_identities` table (`UNIQUE(issuer, subject)`); `users.password_hash` is nullable for OIDC-only users (migration **049**).



### Documentation

- `docs/oidc.md` - Self-hosted operator guide: env vars, flow, constraints, reverse proxy, troubleshooting, security notes, explicit non-goals.
- `API.md`, `README.md`, `SECURITY.md` - OIDC endpoints, configuration, and session/security summary.



### Dependencies

- `github.com/coreos/go-oidc/v3`, `golang.org/x/oauth2` (OIDC client and token exchange); `github.com/go-jose/go-jose/v4` (integration tests for stub IdP JWTs).

---



## [3.8.0] - 2026-04-03



### Features

- **MCP JSON-RPC:** `tools/list` **and** `tools/call` on `POST /mcp/rpc` - Completes the spec-oriented MCP loop alongside existing `initialize` / `notifications/initialized`. `tools/list` returns tools with `name`, `description`, and `inputSchema` (JSON Schema with `required` and tight objects where defined); the catalog starts with four tools (`projects.list`, `todos.create`, `todos.get`, `todos.update`) and will grow over time. `tools/call` accepts `params.name` and `params.arguments`, reuses the same tool handlers as legacy `POST /mcp`, and returns success as `result.content[]` with `type: "json"` and the tool payload in `json`. Discovery and invocation are **stateless** (no `initialize` required for `tools/list` or `tools/call`). Errors use JSON-RPC codes (`-32601` unknown tool, `-32602` invalid params / validation, `-32603` internal); unknown tools may include `error.data` with `name`.



### Improvements

- **Catalog** `required` **handling** - Pre-call checks read the `required` array whether it is stored as `[]string` (in-memory catalog) or `[]any` (e.g. after JSON round-trip), avoiding silent skips.
- `tools/call` **shape errors** - Clearer `missing params` / `missing params.name` messages for invalid requests.



### Documentation

- `API.md` - New **JSON-RPC MCP endpoint (spec-compatible)** section for `POST /mcp/rpc`: protocol rules, supported methods, response shapes, auth (same as `/mcp`), and how this differs from the legacy `/mcp` envelope.
- `README.md` - **MCP (JSON-RPC) for AI agents** subsection with `curl` examples (`initialize`, `tools/list`, `tools/call`), pointer to `API.md`, and notes on HTTP JSON-RPC vs stdio MCP clients.

---



## [3.7.8] - 2026-04-03



### Features

- **MCP JSON-RPC (Phase 1)** - New `POST /mcp/rpc` endpoint using **JSON-RPC 2.0** alongside the existing `/mcp` `{ "tool", "input" }` API (unchanged). Supports `initialize` (protocol version **2024-11-05**, `capabilities.tools`, `serverInfo`), `notifications/initialized` and `initialized` as notifications (**204** empty body), and spec error codes (e.g. **-32601** method not found). `tools/list` and `tools/call` added in **3.8.0**.

---



## [3.7.7] - 2026-04-03



### Features

- **Dashboard todo sort** - Sort assigned todos by **Activity** (recently updated, default) or **Board order** (per project: workflow column position, then lane rank). `GET /api/dashboard/todos` supports optional query `sort=activity` or `sort=board`; pagination `cursor` is tied to the active sort, and a cursor from the wrong mode is rejected with **400** `VALIDATION_ERROR`.



### Improvements

- **Todo dialog (mobile)** - New/edit todo form scrolls inside the modal on narrow viewports so header, fields, and Save stay usable (aligned with Settings-style scrolling).
- **Dashboard sort preference (signed-in)** - Choice is saved under `user_preferences` key `dashboardTodoSort` and restored after login (still mirrored in **localStorage** for fast defaults). Server hydrate skips applying the stored value when it already matches in-memory state, and does not overwrite a sort the user changed locally before preferences finish loading.

---



## [3.7.6] - 2026-04-02



### Features

- **API access tokens** - create/manage tokens for CLI, CI, and integrations
- **Bearer Auth** - MCP now supports Bearer auth (`Authorization: Bearer sb_...`)

---



## [3.7.5] - 2026-04-02



### Features

- **MCP token** - Added MCP bearer token authentication support.

---



## [3.7.4] - 2026-04-02



### Features

- **Bulk edit** - Select multiple cards and update them together (desktop).

---



## [3.7.3] - 2026-04-02



### Improvements

- **Project header image** stays in sync when the board updates without a full reload.

---



## [3.7.2] - 2026-04-01



### Features

- **Keyboard shortcuts** for common actions.



### Improvements

- **Click outside** a modal to dismiss it.

---



## [3.7.1] - 2026-04-01



### Improvements

- **Workflow editing** modal aligned with project workflow customization.

---



## [3.7.0] - 2026-03-31



### Features

- Started work on **MCP (Model Context Protocol) API** - Automate Scrumboy via **agents** (Claude, IDEs, custom tooling).

---



## [3.6.1] - 2026-03-31



### Features

- **MCP adapter** - Automate todos, sprints, and tags; **board snapshot** (`board.get`); member tools; **tag delete**.
- **Lane colors** - Update workflow lane colors after creation.

---



## [3.6.0] - 2026-03-31



### Improvements

- **3.6.0** release following editable workflows (**3.5.8**).

---



## [3.5.8] - 2026-03-31



### Features

- **Editable workflows completed** - Add or remove lanes after creation, with updated dashboard and settings (including room for the Workflows tab).



### Fixes

- **Anonymous mode** - Fields that should stay editable were incorrectly blocked.

---



## [3.5.7] - 2026-03-25



### Fixes

- **Workflow lane “add” control** behaves correctly.

---



## [3.5.6] - 2026-03-25



### Improvements

- **Setup docs** - Clearer `scrumboy.env` and configuration guidance.

---



## [3.5.5] - 2026-03-23



### Improvements

- **Errors** - Consistent sentinel errors across packages (clearer behavior for callers).
- **Open-source docs** - README and repo presentation polished for the public release.



### Security

- **Contributions** - DCO (Developer Certificate of Origin) check.

---



## [3.5.3] - 2026-03-15



### Security

- **Project settings** - Only **maintainers** can rename or delete a project.



### Improvements

- **Toasts** when todos are created or updated.

---



## [3.5.1] - 2026-03-15



### Fixes

- **Backups** - Safer behavior when workflows merge and during backup previews.

---



## [3.5.0] - 2026-03-15



### Features

- **Import & export** - More reliable across edge cases.

---



## [3.4.12] - 2026-03-14



### Features

- **Admin password reset** - Reset user passwords from **Settings -> Users**.

---



## [3.4.10] - 2026-03-13



### Improvements

- **Governance** - **LICENSE**, **CLA**, and **Code of Conduct** for the open-source release.

---



## [3.4.9] - 2026-03-13



### Security

- **Tag colors** - Fixed an XSS vector in tag color handling.

---



## [3.4.7] - 2026-03-13



### Improvements

- **Cards** - Lane color updates immediately when you move a card to another column.

---



## [3.4.6] - 2026-03-13



### Improvements

- **Dashboard** - Status pills match your custom lane colors.

---



## [3.4.5] - 2026-03-13



### Fixes

- **Assignee avatar** no longer appears twice on the same card.

---



## [3.4.4] - 2026-03-13



### Fixes

- **Toolbar** - Race condition that could hide top board actions on first load.

---



## [3.4.3] - 2026-03-11



### Features

- **Viewer role** - Read-only project access when you need visibility without editing.

---



## [3.4.1] - 2026-03-11



### Fixes

- **Profile avatar** can be changed reliably.

---



## [3.4.0] - 2026-03-11



### Security

- **Permissions & audit** - Stronger rules for sensitive actions, with an **audit trail**.

---



## [3.3.3] - 2026-03-11



### Fixes

- **Members list** - Reliable visibility when permissions were ambiguous.

---



## [3.3.2] - 2026-03-11



### Features

- **Promote contributor** to **maintainer** where allowed.

---



## [3.3.1] - 2026-03-11



### Security

- **Contributors** - Clearer limits on creating/deleting stories and on assignment.

---



## [3.3.0] - 2026-03-10



### Improvements

- **Drag and drop** while the board is filtered - cards stay consistent with the active filter.

---



## [3.2.1] - 2026-03-10



### Performance

- **Live updates** - Fewer duplicate refreshes when returning to the desktop app (SSE / focus).

---



## [3.2.0] - 2026-03-10



### Security

- **Roles & UI** - Screens and flows aligned with owner, maintainer, and contributor rules.

---



## [3.1.0] - 2026-03-10



### Security

- **Team roles** - Broader permission and UI alignment for how roles work in the app.

---



## [0.x - 3.0.x] - Early development

*Versions through **3.0.0** and older **2.x / 1.x / 0.x**, summarized by theme.*

### Features

- **Kanban core** - Boards, columns, todos, drag-and-drop, filters, tags.
- **Projects** - Members, assignees, linked stories, points, **sprints**, dashboard, charts.
- **Live boards** - **SSE** updates without manual refresh.
- **Anonymous boards** - Shareable boards with slug URLs, improved privacy, and **import/export** (including NAS-friendly use).
- **2FA**, **PWA**, **custom lanes**, **search**, and a **role model** that grew into today’s permissions.



### Improvements

- **Mobile & desktop** - Touch DnD, tabs, scrolling, passwords, layout; avatars and sprint cues on cards.



### Performance

- **Speed** - Fewer round-trips, **debounced SSE** (less unnecessary reload), query merges, **SQLite tuning for NAS/self-hosted**, smarter caching and service worker behavior.



### Security

- **Auth & sessions** - Login/logout reliability (including tunnels), safer cache rules for auth routes, import confirmations, stricter handling of user-controlled tag data over time.



### Fixes

- Many **stability and UX** fixes across DnD, charts, anonymous mode, imports, and mobile.

---



## Highlights


| Area                  | Notes                                                      |
| --------------------- | ---------------------------------------------------------- |
| **Self-hosted / NAS** | Optimized SQLite usage for low-resource environments       |
| **Real-time**         | SSE-powered live board updates                             |
| **Anonymous boards**  | Shareable boards with slug URLs and evolving privacy model |
| **Import / export**   | Reliable backup and migration                              |
| **MCP**               | Automation via agents and external tools                   |
| **Roles & audit**     | Strong permission model with audit trail                   |

