# Scrumboy MCP Interface

Designed for use by AI agents (Claude, custom MCP clients) and automation workflows.

Scrumboy provides an MCP-compatible tool interface over HTTP for managing projects, todos, sprints, tags, and members.

## Quick Start

1. Start Scrumboy
2. Obtain a session cookie or API token
3. Call MCP:

curl -X POST http://localhost:8080/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sb_YOUR_TOKEN" \
  -d '{"tool":"projects_list","input":{}}'

Example first-page response (success; `data.items` is an array of image-free `projectItem` objects when you have projects; it may be empty `[]`):

```json
{
  "ok": true,
  "data": {
    "items": []
  },
  "meta": {
    "nextCursor": null,
    "hasMore": false
  }
}
```

`projects_list` returns at most 20 projects by default. Pass `limit` (1-100) and
the prior response's `meta.nextCursor` to continue while `meta.hasMore` is true.

For **`projects_list`**, expect **`ok: false`** when you are not signed in, the instance is in anonymous mode, or (full mode) the DB has no users yet — see **Response Format** / **Error Handling**. An **invalid** `Authorization: Bearer` token returns **401** / **`AUTH_REQUIRED`** / **`Authentication required`** before any tool body runs (including capabilities).

### Minimal Example

```bash
curl -X POST http://localhost:8080/mcp \
  -H "Content-Type: application/json" \
  -d '{"tool":"system_getCapabilities","input":{}}'
```

## Overview

Each tool is invoked by name (e.g. `todos_create`) with a JSON input object and returns a structured JSON response.

Scrumboy exposes a fixed catalog of **named tools** over **HTTP**. Clients call tools by posting JSON and receive JSON success or error envelopes (legacy surface), or use **JSON-RPC 2.0** on a separate path (MCP-style `tools/list` and `tools/call`).

Tool inputs **generally** reject unknown fields where the handler uses **`decodeInput`** (JSON decoding uses **`DisallowUnknownFields`** there and on legacy `POST /mcp` bodies via **`readJSON`** in `internal/mcp/http_handler.go`). The tool catalog roots set **`additionalProperties: false`** in `internal/mcp/tool_catalog.go` to describe that contract. **Exceptions:** handlers that do not call **`decodeInput`** still accept extra keys in `input` / `arguments` without failing decode — today **`system_getCapabilities`** and **`tags_listMine`**. JSON-RPC **`tools/call`** unmarshals **`params`** with standard **`json.Unmarshal`**, so unknown keys **beside** `name` / `arguments` on `params` are ignored (only **`arguments`** are validated per tool).

This is not a stdio-based MCP server. All interactions occur over HTTP. Any client that can send `GET`/`POST` with JSON bodies and cookies or `Authorization` headers can integrate.

## Response Format

All **legacy** MCP responses (`GET /mcp`, `POST /mcp`) use a standard JSON envelope (`internal/mcp/types.go`, `writeSuccess` / `writeError` in `internal/mcp/http_handler.go`).

**Success** (HTTP status is typically **200**; tool-dependent errors use **4xx** with the error envelope instead):

```json
{
  "ok": true,
  "data": {},
  "meta": {}
}
```

- **`data`** — tool result payload (object shape varies by tool).
- **`meta`** — always present; often `{}`, or e.g. `{"adapterVersion":1}` for `system_getCapabilities` / `GET /mcp`.

**Error:**

```json
{
  "ok": false,
  "error": {
    "code": "STRING",
    "message": "STRING",
    "details": {}
  }
}
```

- **`code`** — machine-readable string (see Error Handling).
- **`details`** — always present; empty object `{}` when there are no extra fields.

JSON-RPC responses on **`POST /mcp/rpc`** use JSON-RPC **`result`** / **`error`** framing instead; see **Error Handling** and **JSON-RPC Example**.

## Base URL

The MCP handler exposes two deliberately separate interfaces on the same origin:

- **Legacy tool API:** `GET /mcp`, `POST /mcp` (and optional trailing slash).
- **Canonical MCP Streamable HTTP transport:** `/mcp/rpc`. Native MCP clients must be configured with this exact URL. `/mcp/rpc/` redirects to `/mcp/rpc` and is not a second resource identity.

There are no other MCP paths under `/mcp/` in the current implementation.

## Agoragentic HTTP adapter (Agora)

For **Agoragentic**-style listings (HTTP envelope and fixed paths), Scrumboy exposes **`POST /agora/v1/discover`** and **`POST /agora/v1/invoke`**, which delegate in-process to the same JSON-RPC **`tools/list`** and **`tools/call`** flow as **`POST /mcp/rpc`**. **`/mcp`** remains the legacy Scrumboy surface and **`/mcp/rpc`** is the canonical standards-based MCP transport; this layer is an edge adapter only. Request/response shapes, required fields, and schema notes are documented in **`docs/agoragentic.md`**, with a minimal example manifest at **`docs/examples/agoragentic-manifest.json`**.

## Choosing an Interface

Claude and other MCP-style clients should use the **JSON-RPC** interface (**`/mcp/rpc`**).

- Use **legacy HTTP** (`POST /mcp` for tools; **`GET /mcp`** returns the same capabilities payload as **`system_getCapabilities`**) for simple integrations and scripting.
- Use **JSON-RPC** (`POST /mcp/rpc`) for MCP-compatible clients and structured tool calling.

Both interfaces expose the **same** underlying tools.

## Example Use Cases

- Automating task creation or updates from external systems via HTTP.
- Integrating Scrumboy with **AI agents** (e.g. Claude or other LLM-driven clients) and **custom MCP-oriented HTTP clients** that use JSON-RPC **`tools/list`** and **`tools/call`**.
- Building custom dashboards or workflows on top of **`projects_list`**, **`board_get`**, **`todos.*`**, and related tools.

## Authentication

Behavior is implemented at the endpoint boundary in `internal/mcp`.

**Full mode (`SCRUMBOY_MODE=full`):**

| Endpoint | Session cookie | Static `sb_…` Bearer | Scrumboy OAuth Bearer |
|---|---:|---:|---:|
| `/mcp` | Yes | Yes | No |
| `/mcp/rpc` | Yes | Yes | Yes, only when bound to `<origin>/mcp/rpc` |
| `/mcp/assets/*` | No (ignored) | Yes | Yes, the same token bound to `<origin>/mcp/rpc` |

If `Authorization: Bearer` is present, a failed token never falls back to a valid cookie. On legacy `/mcp`, a rejected Bearer returns the existing **401** `AUTH_REQUIRED` envelope and no OAuth discovery challenge. OAuth tokens are deliberately rejected there. Without a Bearer, `/mcp` preserves its existing cookie and unauthenticated capability/bootstrap behavior. Cookie-authenticated legacy `POST /mcp` calls must also send `X-Scrumboy: 1`; this deliberate-request header prevents a browser session from being used for a cross-origin tool mutation. Legacy `GET /mcp` is read-only and does not require it. Static API-token calls remain header-exempt.

In full mode, authentication protects the entire `/mcp/rpc` transport, including `initialize`, `tools/list`, and `GET`. Missing credentials return an empty **401** with:

```text
WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp/rpc"
```

Malformed, invalid, expired, revoked, unbound, or wrong-resource Bearer tokens return the same empty **401** with `error="invalid_token"`. Valid session cookies, static API tokens, and Scrumboy-issued OAuth tokens bound to `/mcp/rpc` continue. Upstream OIDC-provider tokens are never accepted as MCP credentials.

**Anonymous mode (`SCRUMBOY_MODE=anonymous`):**

- Session cookies and `Authorization` are **ignored** for MCP (same boundary as the rest of the HTTP API).
- Capabilities report `auth.mode` as **`disabled`** and `authenticatedToolsUsable` as **`false`**.
- Tools that require a signed-in user or multi-user instance return **`CAPABILITY_UNAVAILABLE`** (HTTP **403** on the legacy surface) with messages such as *unavailable in anonymous mode*.

**Bootstrap:** When the user table is empty (`CountUsers == 0`), capabilities include `bootstrapAvailable: true` and `auth.authenticatedToolsUsable: false`. Most tools return **`CAPABILITY_UNAVAILABLE`** (*unavailable before bootstrap*) until the first user exists.

**OAuth 2.1 (full mode only):** `/mcp/rpc` is the sole OAuth protected resource. Clients discover its Scrumboy authorization server through the path-derived RFC 9728 metadata URL in the 401 challenge. See **[`docs/oauth.md`](oauth.md)** for DCR, PKCE, resource binding, authorize/token/revoke, and token lifetimes. `/mcp` never accepts these OAuth tokens.

**Inline images over bearer auth:** `/mcp/assets/{uuid}` (`GET`, download) and `/mcp/assets/{projectSlug}` (`POST` multipart `file`, optional `?todo={localId}`, upload) serve the same images, role rules, size limits and rate limits as `/api/assets/{uuid}` and `POST /api/board/{slug}/assets`, but authenticate only with `Authorization: Bearer` (an `sb_` API token or an OAuth access token for the `/mcp/rpc` resource). The session cookie is ignored there, so a browser cannot drive them cross-site. They exist so clients such as `scrumboy-cli` can move images between projects; they return 404 when inline images are disabled. They are not a separate OAuth protected resource: the token is the one issued for `/mcp/rpc`. A missing or invalid credential is 401. Project permissions are enforced as on the browser routes: 404 for a project or image the user cannot see, and 403 when the user's role, or the `?todo=` story, does not allow the upload. Downloads send `Cache-Control: no-store`; the browser route `/api/assets/{uuid}` keeps `private, no-cache`. OAuth access tokens carry no scopes, so any client already authorized for `/mcp/rpc` can also use these routes for every project the user can access; revoke a client's grant to remove that access.

## Capabilities

**Legacy (recommended for a quick probe):**

- **`GET /mcp`** — same successful response shape as calling tool `system_getCapabilities` with `POST /mcp`: **`200`** with body `{"ok":true,"data":{...},"meta":{...}}` (see **Response Format**). Uses the same auth resolution as other MCP requests.

**Legacy POST:**

- **`POST /mcp`** with body `{"tool":"system_getCapabilities","input":{}}` (or any JSON object for `input` — the handler accepts it; decoding uses the tool’s schema).

**JSON-RPC:**

- After authentication and `initialize`, call **`tools/list`** to receive the catalog (`name`, `description`, `inputSchema` per tool), implemented in `internal/mcp/jsonrpc_handler.go` / `internal/mcp/tool_catalog.go`.
- Calling **`system_getCapabilities`** through `tools/call` returns the same
  capability fields plus top-level **`adapterVersion`** in
  `structuredContent` and its JSON text block. Legacy `/mcp` keeps
  `adapterVersion` under `meta`.

**Example `data` object** (structure from `internal/mcp/types.go` `capabilitiesData`; values below match a **full-mode, pre-bootstrap** instance as asserted in tests — your `serverMode`, `bootstrapAvailable`, and `implementedTools` may differ):

```json
{
  "serverMode": "full",
  "auth": {
    "mode": "sessionCookie",
    "authenticated": false,
    "authenticatedToolsUsable": false,
    "reason": "bootstrap required before authenticated MCP tools are available",
    "authMethods": ["sessionCookie", "bearer"]
  },
  "bootstrapAvailable": true,
  "identity": {
    "project": "projectSlug",
    "todo": ["projectSlug", "localId"],
    "projectMember": ["projectSlug", "userId"],
    "availableUser": ["userId"]
  },
  "pagination": {
    "defaultInput": ["limit", "cursor"],
    "defaultOutput": ["nextCursor", "hasMore"],
    "futureSpecialCases": ["board_get"]
  },
  "implementedTools": [
    "system_getCapabilities",
    "me_get",
    "projects_list",
    "projects_create",
    "projects_update",
    "projects_delete",
    "todos_create",
    "todos_get",
    "todos_search",
    "todos_update",
    "todos_countCompleted",
    "todos_delete",
    "todos_archive",
    "todos_restore",
    "todos_listArchived",
    "todos_move",
    "todos_linksList",
    "todos_linkAdd",
    "todos_linkRemove",
    "integrations_resourcesList",
    "todos_externalLinksList",
    "todos_externalLinkAdd",
    "todos_externalLinkRemove",
    "sprints_list",
    "sprints_get",
    "sprints_getActive",
    "sprints_create",
    "sprints_activate",
    "sprints_close",
    "sprints_update",
    "sprints_delete",
    "tags_listProject",
    "tags_listMine",
    "tags_updateMineColor",
    "tags_deleteMine",
    "tags_updateProjectColor",
    "tags_deleteProject",
    "members_list",
    "members_listAvailable",
    "members_add",
    "members_updateRole",
    "members_remove",
    "board_get",
    "workflow_list",
    "workflow_create",
    "workflow_update",
    "workflow_delete",
    "priorities_list",
    "priorities_create",
    "priorities_update",
    "priorities_delete",
    "customFields_list",
    "customFields_create",
    "customFields_delete",
    "dashboard_getSummary",
    "dashboard_listTodos",
    "metrics_getBurndown",
    "metrics_getBacklogSize",
    "admin_listUsers",
    "admin_updateUserRole",
    "admin_updateUser",
    "admin_deleteUser",
    "admin_createServiceAccount",
    "admin_listServiceAccounts",
    "admin_deleteServiceAccount",
    "admin_setServiceAccountAutoJoin",
    "admin_backfillServiceAccountProjects",
    "admin_createServiceToken",
    "admin_listServiceTokens",
    "admin_revokeServiceToken",
    "webhooks_create",
    "webhooks_list",
    "webhooks_delete"
  ]
}
```

Successful **`GET /mcp`** responses also include **`meta`** (e.g. `{"adapterVersion":1}` from `system_getCapabilities`).

When there are no planned tools, **`plannedTools`** is omitted from JSON (`omitempty`).

## Available Tools

Exact names match `internal/mcp/registry.go` / `implementedTools()`. For the current inventory and count, consult the authoritative capability discovery mechanism (`system_getCapabilities` / `tools/list`).

> **Deprecated dotted names (compatibility shim, kept indefinitely).** Tool names were
> renamed from dot-separated (`todos.create`, `board.get`, ...) to
> underscore-separated (`todos_create`, `board_get`, ...) because Claude's MCP
> client validates every tool name in `tools/list` against
> `^[a-zA-Z0-9_-]{1,64}$`, and dots fail that pattern -- a single invalid name in
> the array broke tool-calling for *every* MCP server in the session, not just
> Scrumboy. The old dotted names are still accepted for direct tool invocation
> (`tools/call` and the legacy `POST /mcp {"tool": "..."}` endpoint) via
> dispatch-only aliases in `internal/mcp/registry.go`, so existing integrations
> keep working. They are **no longer advertised** in `tools/list` or
> `system_getCapabilities` -- new integrations must use the underscore names.
> The dotted aliases are kept indefinitely as a compatibility shim; there is no
> planned removal. See `CHANGELOG.md`.

**System**

- `system_getCapabilities`
- `me_get` — the user the credential authenticates as (`userId`, `stableUserId`, `email`, `name`, `isService`, `canCreateProjects`); service identities report `canCreateProjects: false`. Key external account links on `stableUserId`, since `userId` can be reused after a user is deleted. `stableUserId` is instance-scoped: persist it together with the server's canonical origin (as configured in the integration, not read from request headers). It never changes for the account's lifetime, but cloning or restoring a whole SQLite database copies the UUIDs, so separate installations can hold identical values; if the server's canonical origin changes, stored mappings must be migrated or relinked. See [`me_get` in API.md](../API.md#me_get).

**Projects**

- `projects_list`

**Todos**

- `todos_create`
- `todos_get`
- `todos_search`
- `todos_update`
- `todos_countCompleted`
- `todos_delete`
- `todos_archive`
- `todos_restore`
- `todos_listArchived`
- `todos_move`
- `todos_linksList`
- `todos_linkAdd`
- `todos_linkRemove`

**External integration resources**

- `integrations_resourcesList` lists resources associated with a project.
- `todos_externalLinksList` lists the external resources linked to a card.
- `todos_externalLinkAdd` links a project-associated resource to a card.
- `todos_externalLinkRemove` unlinks a resource from a card.

These tools are separate from `todos_linksList` and related story-to-story link tools. Project members with Viewer or higher may read external references; Contributors or higher may attach or remove card references. Resource registration and project association are separate administrative actions. Temporary or anonymous boards do not support this integration. See [integration architecture](architecture/integrations-foundation.md) and [GitHub App setup](github-app.md).

Linked stories are **directed** from `localId` to `targetLocalId`, and `linkType` describes `localId` as
the subject (`blocks` = localId blocks target; `parent` = localId is parent of target; `duplicates` =
localId duplicates target; `relates_to` is the default). `todos_linkRemove` deletes only that directed
edge. See [API.md](../API.md#todos) for the full semantics.

**Sprints**

- `sprints_list`
- `sprints_get`
- `sprints_getActive`
- `sprints_create`
- `sprints_activate`
- `sprints_close`
- `sprints_update`
- `sprints_delete`

**Tags**

- `tags_listProject`
- `tags_listMine`
- `tags_updateMineColor`
- `tags_deleteMine`
- `tags_updateProjectColor`
- `tags_deleteProject`

> **Unicode tag names.** Todo create/update and tag-name filters accept the same
> server-owned tag contract as REST: valid UTF-8 is trimmed, NFC-normalized,
> Unicode-lowercased, NFC-normalized again, and whitespace/hyphen runs become one
> ASCII hyphen. The 32-character limit counts Unicode code points, not UTF-8 bytes.
> Letters, numbers, and marks following a base are accepted. Other punctuation,
> symbols, emoji, bidi controls, invisible formatting characters, and the U+200C/U+200D
> script joiners are rejected. There is no transliteration, accent folding, locale
> casing, compatibility normalization, or silent truncation. MCP returns the stored
> canonical name; clients must not substitute their own JavaScript casing result as
> persistent identity.
>
> **Durable-project tags are grouped by canonical name.** On durable projects,
> `tags_listProject` returns one logical entry per canonical name — names are compared
> after canonicalization, so legacy rows such as `make space` and `make-space` collapse
> into a single `make-space` entry. Each entry carries `deleteScope` (`"mine"`,
> `"project"`, or `"none"`) plus `canDeleteMine` / `canDeleteProject` / `canUpdateColor`; a `tagId` appears
> only for board-scoped tags (personal groups omit it). The legacy `canDelete` boolean
> is gone — a personal group is never `"project"`, so it never advertises a deletion
> that `tags_deleteProject` refuses.
>
> **Temporary boards are not grouped.** Any project with an expiry keeps the previous
> row-level projection: one entry per tag row, each with a real `tagId`. Their colors
> and deletions are still addressed by `tagId`, so grouping would strand those writes.
> For authenticated Full-mode callers, `tags_updateProjectColor` with `tagId` matches
> REST link-holder semantics (`UpdateTagColorForTemporaryBoard`, no Maintainer gate).
> Anonymous MCP mode remains unavailable; unauthenticated pastebin visitors use REST.
>
> A grouped entry is labelled by its canonical name. A legacy row whose stored name
> cannot be canonicalized at all keeps its raw stored name as the label, and that label
> is what `tagName` and the board `tag`/`tags` filters accept for it.
>
> `tags_updateProjectColor` takes **exactly one** of `tagId` or `tagName`, decided by
> what was supplied rather than by what is valid: sending a malformed `tagId` or an
> empty `tagName` alongside the other field is rejected instead of silently falling
> through to one path. An explicitly empty `tagName` counts as supplied. `tagName`
> sets only the caller's own per-viewer color for a personal label on a durable project
> and is allowed for any authenticated project member (non-members are rejected;
> temporary boards reject `tagName`). On durable projects, `tagId` updates a
> board-scoped tag's shared color and requires maintainer or above; on temporary
> boards, `tagId` uses link-holder color semantics (no Maintainer gate).
>
> **Known limitation:** a per-viewer color set by `tagName` lands on backing tag rows
> the caller also uses in their other projects. Only the targeted project emits a
> refresh event; the caller's other boards show the new color on their next load. The
> change is invisible to other members, so no refresh is broadcast to them.

**Members**

- `members_list`
- `members_listAvailable`
- `members_add`
- `members_updateRole`
- `members_remove`

`members_list`, `members_add`, and `members_updateRole` each accept an optional boolean `includeImages`. Omit it or set it to `true` to preserve the backward-compatible response shape: when a member has a stored avatar, the returned member object includes its `image` property. Set it to `false` to omit the `image` property entirely from the serialized member objects returned in `items` or `member`; it is not emitted as `null` or an empty value. All other member fields, role normalization, permissions, and mutation behavior are unchanged. `members_listAvailable` is unaffected.

The option applies consistently to legacy MCP and JSON-RPC responses and does not change the REST API. It is a response projection that reduces serialized response size only: the database query or mutation still retrieves the member image even when `includeImages` is `false`.

**Board**

- `board_get`

Prefer `tags` for board filtering:

```json
{
  "projectSlug": "example",
  "tags": ["feature", "ux"]
}
```

Todos must match every selected logical tag (AND). `tags` is a string array of
up to 20 unique names after trim and case-insensitive dedup; the first spelling
wins. Do not supply `tag` and `tags` together.

Legacy `tag` remains a backward-compatible scalar:

```json
{
  "projectSlug": "example",
  "tag": "feature"
}
```

Neither field parses commas. `"feature,ux"` is one literal tag name; callers
who want two filters must send `tags: ["feature", "ux"]`. REST board reads
separately accept repeated `tag` query parameters with the same logical AND
and store semantics.

On durable projects, each selected name is matched on the same grouping key
`tags_listProject` labels entries with, so filtering by `make-space` returns
todos carrying either the canonical row or a legacy `make space` row. Temporary
boards keep exact stored-name matching. If any selected logical tag matches no
row, the board is empty rather than silently dropping that filter. The same
normalized ordered list is applied to the initial page, every per-lane read,
filtered counts, and cursor continuation.

`board_get` accepts an optional string `assignee` filter: `"me"` for the
authenticated caller, `"unassigned"` for todos without an assignee, or a
positive user ID encoded as a string. For example:

```json
{
  "projectSlug": "example",
  "assignee": "me"
}
```

Use `"42"`, not JSON number `42`, for a concrete user ID. Invalid values,
including non-string JSON values, return `VALIDATION_ERROR` with
`details.field: "assignee"` instead of silently returning an unfiltered board.
A valid unknown or non-member user ID returns an empty board.

`board_get` accepts an optional string `priority` filter. Omit it or send an
empty string for all priorities, use `"**none**"` for todos without a priority,
or pass a literal priority-tier key. Priority keys use lowercase letters,
digits, and underscores, so the `*` characters keep the sentinel outside that
grammar and a real tier key such as `"none"` remains filterable. An unknown tier
key returns an empty board.

`board_get` also accepts an optional string `sort`: `"newest"` or `"oldest"`
orders items within each lane by creation time, while `"due"` orders dated items
chronologically and places undated items last. Every computed order uses a
stable ID tie-break. Omit `sort` to preserve manual drag-rank order.

The optional `sprintId` filter is the stored sprint row ID returned as
`sprintId` by `sprints_list`. It is not the project-local `number` in the same
sprint item. Omit it (or send `null`) for no sprint filter. A supplied value
must be positive and must identify a sprint in `projectSlug`; missing and
cross-project IDs both return `NOT_FOUND`. This stored-ID convention is shared
by MCP sprint mutations, todo sprint assignment, and sprint-scoped metrics.
REST board URLs intentionally use the project-local sprint number instead.

The optional `columnKey` filter restricts the board read to a single workflow
column key (as returned by `workflow_list`). Surrounding whitespace is trimmed.
Omit `columnKey` to preserve the existing all-columns behavior. An unknown or
nonexistent column key returns `VALIDATION_ERROR` with `details.field:
"columnKey"`. When set, `data.columns` and the pagination meta maps
(`nextCursorByColumn`, `hasMoreByColumn`, `totalCountByColumn`) contain only
that column; other workflow columns are omitted and are not queried. Pagination
still uses column keys in `cursorByColumn`; entries for other valid workflow
columns are ignored and are not decoded when `columnKey` scopes the request.

`board_get` uses explicit validation tiers. Authentication/capability checks,
input shape, required `projectSlug`, `limit`, assignee type/grammar, `sort`,
`tags` type/items, empty normalized `tags`, more than 20 unique `tags`, and
supplying `tag` together with `tags` are checked before project access because
they are target-independent. Project access then precedes sprint resolution, workflow/`columnKey` validation, and
`cursorByColumn` validation. As a result, a bad pre-access field still returns
its exact `VALIDATION_ERROR` when the slug is denied, missing, or expired,
while bad `sprintId`, `columnKey`, and `cursorByColumn` values are masked by
`NOT_FOUND` for those targets. Cursor values are decoded in workflow order for
columns that are actually read, so a malformed cursor for a later lane can
follow successful reads of earlier lanes. The permanent `board.get` alias and
both MCP transports use this same ordering.

REST slug board reads intentionally differ: they resolve access before query
validation, so an inaccessible REST target masks all later query errors. This
is a first-error ordering difference, not a difference in permissions or
validation grammar.

`projectSlug` is a lookup identifier, not a request-echo field. Lookup accepts
normalization-equivalent values such as uppercase or surrounding whitespace.
On success, `project.projectSlug` and every returned todo's `projectSlug` use
the persisted canonical slug over legacy and JSON-RPC transports, including
calls made through the permanent `board.get` alias.

For an expiring Temporary Board, `board_get` performs its throttled activity
refresh only after the workflow and every requested lane/count have loaded.
That refresh is best-effort maintenance: a failure is logged by the server,
while both legacy and JSON-RPC clients still receive the completed board
without a warning field. A successful read does not guarantee that this
particular request persisted a new expiry. Durable boards skip the refresh;
expired or inaccessible boards still fail during access.

**Workflow**

- `workflow_list`
- `workflow_create`
- `workflow_update`
- `workflow_delete`

Manage a project's workflow columns (board lanes). `workflow_create`/`workflow_update`/`workflow_delete`
require **maintainer role or higher**. `workflow_update` requires **both** `name` and `color` (not a
partial update). `workflow_delete` removes an empty non-done column and rejects the done column, non-empty
columns, and deletes that would leave fewer than 2 columns. See [API.md](../API.md#workflow) for full
semantics.

**Custom fields**

- `customFields_list` (Viewer+), `customFields_create`, `customFields_delete` (Maintainer+)

Typed per-project fields (`text`, `url`, `number`). Set values with
`todos_update` `patch.customFields` (`{"merge_request": "https://..."}`, `null`
clears); values come back as `customFields` on `todos_get`. See
[API.md](../API.md#custom-fields).

**Priorities**

- `priorities_list`
- `priorities_create`
- `priorities_update`
- `priorities_delete`

`priorities_list` is available to any project Viewer or above.
Create/update/delete require Maintainer. Tiers use immutable `key`, editable
`name` and `#RRGGBB` `color`, and stable `position` order. Projects support at
most 12 tiers and must retain one; an in-use tier cannot be deleted.

**Administration**

- `admin_listUsers`, `admin_updateUserRole`, `admin_updateUser`, `admin_deleteUser`
- `admin_createServiceAccount`, `admin_listServiceAccounts`, `admin_deleteServiceAccount`, `admin_setServiceAccountAutoJoin`, `admin_backfillServiceAccountProjects`
- `admin_createServiceToken`, `admin_listServiceTokens`, `admin_revokeServiceToken`

Service-account administration is available only in authenticated Full Mode. Authorization is checked against the authenticated principal in the store transaction; request fields cannot substitute an actor, role, or identity classification.

| Tool | Owner | Admin | Human user | Service account |
|---|---:|---:|---:|---:|
| `admin_createServiceAccount` | Allow | Allow | Deny | Deny |
| `admin_listServiceAccounts` | Allow | Allow | Deny | Deny |
| `admin_deleteServiceAccount` | Allow | Deny | Deny | Deny |
| `admin_setServiceAccountAutoJoin` | Allow | Deny | Deny | Deny |
| `admin_backfillServiceAccountProjects` | Allow | Deny | Deny | Deny |
| `admin_createServiceToken` | Allow | Deny | Deny | Deny |
| `admin_listServiceTokens` | Allow | Allow | Deny | Deny |
| `admin_revokeServiceToken` | Allow | Allow | Deny | Deny |

Account and token lists are bounded (`limit` defaults to 20 and is at most 100) and use the opaque `cursor` returned as `nextCursor`. Account results contain only the stable public ID, numeric administrative ID, name, `isService`, and creation time. Token results contain metadata such as token ID, owner identity, name, creation/last-use/revocation time, and issuer provenance; they never contain plaintext or a hash.

Creating an account issues no credential. `admin_createServiceToken` accepts a genuine service account's numeric `userId`, stores only the SHA-256 hash of a newly generated `sb_` credential, and returns the plaintext exactly once. In legacy responses it is under `data.token.token`. In JSON-RPC, `content[0].text` is the complete JSON creation result and is the only location containing `token.token`; `structuredContent.token` contains the same non-secret metadata, omits `token`, and adds `tokenDelivery: "content[0].text"`. This keeps the credential available to text-only MCP clients without duplicating it in the response. Only the system Owner may mint, including when the Owner is not a member of the account's projects.

`admin_setServiceAccountAutoJoin` is also Owner-only and is off by default. Supplying `role` sets the policy for future durable projects; omitting it disables the policy without removing any membership. Neither operation scans existing projects. `admin_backfillServiceAccountProjects` is the distinct Owner-only reconciliation operation: its required `role` applies only to missing memberships on existing durable projects, it preserves existing roles, returns the number actually inserted in `projectsJoined`, and reports the unchanged policy as `configuredAutoJoinRole` when enabled. It never enables or changes future policy. A deliberately removed membership therefore remains removed across ordinary policy edits and is restored only by a later explicit backfill. A `maintainer` policy or backfill delegates all ordinary project Maintainer powers; it grants no system administration.

Rotation is deliberately a three-step workflow: mint a replacement, update the integration, then revoke the previous token by `tokenId`. Revocation is idempotent, affects the next authentication lookup, and does not interrupt an MCP request that already authenticated. An Owner or Admin can revoke a compromised credential without project membership even when account deletion is blocked because the service identity is a project's sole Maintainer. Deletion retains the existing count-only `CONFLICT` response and has no Owner override.

`api_tokens.is_service` continues to mean human or service-owned automation-token lifecycle metadata; it does not classify the owning identity. Every service-management operation checks `users.is_service`, so a human-owned automation token cannot be listed, revoked, or deleted through this surface. Service identities receive only their explicit project memberships and can never acquire system Owner/Admin authority.

**Webhooks**

- `webhooks_create`
- `webhooks_list`
- `webhooks_delete`

Webhook management is project-scoped and available through both legacy and JSON-RPC MCP. `webhooks_create` requires the authenticated actor to be a current project Maintainer. Omitting `serviceAccountUserId` creates a self-owned subscription; specifying it delegates ownership only to a genuine service account with an explicit Viewer-or-higher membership on that project. A service Maintainer may self-register, but a service Viewer or Contributor may not register. System roles grant no project bypass. Optional `deliveryMode` is `best_effort` or `durable`; omission preserves `best_effort`. Durable mode currently accepts exactly `events: ["todo.created"]` and rejects wildcards and other event types.

`webhooks_list` accepts `projectSlug`, optional `limit` (default 20, max 100), and optional `cursor`. A Maintainer receives the project's management view; another subscription owner sees only subscriptions it owns, including an inert subscription after its project membership is removed. Owners receive their complete `url`. For a different Maintainer, the row omits `url` and instead contains a host-level `destinationPreview` with `destinationRedacted: true`; caller-supplied userinfo, path, query, and fragment values are not disclosed. Results retain webhook/project identity, owner numeric and stable IDs with `ownerIsService`, nullable registrar provenance, events, `deliveryMode`, and creation time. Signing secrets are never returned. Legacy pagination is in `meta`; JSON-RPC places `nextCursor` and `hasMore` in `structuredContent`.

`webhooks_delete` accepts `projectSlug` and `webhookId`. Owners may delete their own subscriptions. A current project Maintainer may additionally delete service-owned subscriptions through this MCP tool, but never another human's subscription solely because of the Maintainer role. REST `DELETE /api/webhooks/{id}` remains owner-only. Unknown, inaccessible, cross-project, and repeated deletion return `NOT_FOUND` as applicable without a global Owner/Admin override.

```json
{"tool":"webhooks_create","input":{"projectSlug":"release","url":"https://hooks.example.com/scrumboy","events":["todo.created"],"secret":"write-only","serviceAccountUserId":42,"deliveryMode":"durable"}}
{"webhook":{"webhookId":9,"projectId":3,"projectSlug":"release","ownerUserId":42,"ownerStableUserId":"4ba6fbcf-7ca2-4d50-810c-e79b771e2f67","ownerName":"Release Bot","ownerIsService":true,"registeredByUserId":1,"url":"https://hooks.example.com/scrumboy","destinationRedacted":false,"events":["todo.created"],"deliveryMode":"durable","createdAt":"2026-11-07T12:00:00Z"}}

{"tool":"webhooks_list","input":{"projectSlug":"release","limit":20}}
{"items":[{"webhookId":9,"projectId":3,"projectSlug":"release","ownerUserId":42,"ownerStableUserId":"4ba6fbcf-7ca2-4d50-810c-e79b771e2f67","ownerName":"Release Bot","ownerIsService":true,"destinationPreview":"https://hooks.example.com/<redacted>","destinationRedacted":true,"events":["todo.created"],"deliveryMode":"durable","createdAt":"2026-11-07T12:00:00Z"}]}

{"tool":"webhooks_delete","input":{"projectSlug":"release","webhookId":9}}
{"status":"deleted","webhookId":9,"projectSlug":"release"}
```

Human-owned delivery still requires current Maintainer/legacy Owner membership. Service-owned delivery requires current explicit Viewer, Contributor, or Maintainer membership. Best-effort checks at enqueue and send; durable delivery captures an authorization generation at the synchronous webhook-consumer snapshot and rechecks it before every HTTP attempt. Registrar removal and service-token revocation do not stop an otherwise eligible subscription; owner removal stops it, owner re-addition resumes only future events, and owner/project deletion cascades it away. A request already being dialled may finish. Signing, SSRF controls, and best-effort delivery are unchanged; durable limits and post-commit guarantees are in [webhooks.md](webhooks.md).

Representative tool inputs and legacy `data` outputs are:

```json
{"tool":"admin_createServiceAccount","input":{"name":"Release Bot"}}
{"account":{"userId":42,"stableUserId":"4ba6fbcf-7ca2-4d50-810c-e79b771e2f67","name":"Release Bot","isService":true,"createdAt":"2026-11-06T15:00:00Z"}}

{"tool":"admin_listServiceAccounts","input":{"limit":20,"cursor":"41"}}
{"items":[{"userId":40,"stableUserId":"9a514421-348a-45da-b546-222707d7cc27","name":"CI Bot","isService":true,"createdAt":"2026-11-05T15:00:00Z"}]}

{"tool":"admin_deleteServiceAccount","input":{"userId":42}}
{"status":"deleted","userId":42}

{"tool":"admin_setServiceAccountAutoJoin","input":{"userId":42,"role":"viewer"}}
{"userId":42,"autoJoin":true,"role":"viewer","operation":"policy_enabled"}

{"tool":"admin_backfillServiceAccountProjects","input":{"userId":42,"role":"contributor"}}
{"userId":42,"role":"contributor","configuredAutoJoinRole":"viewer","projectsJoined":3,"operation":"existing_projects_backfill"}

{"tool":"admin_createServiceToken","input":{"userId":42,"name":"production"}}
{"token":{"tokenId":17,"userId":42,"name":"production","createdAt":"2026-11-06T15:05:00Z","token":"sb_<shown-once>"}}

{"tool":"admin_listServiceTokens","input":{"userId":42,"limit":20}}
{"items":[{"tokenId":17,"userId":42,"stableUserId":"4ba6fbcf-7ca2-4d50-810c-e79b771e2f67","name":"production","createdAt":"2026-11-06T15:05:00Z","issuedByUserId":1,"issuedByStableUserId":"ac3dfc15-2594-435d-8261-cd86bea30a98"}]}

{"tool":"admin_revokeServiceToken","input":{"tokenId":17}}
{"status":"revoked","tokenId":17}
```

For paginated legacy calls, `nextCursor` and `hasMore` are in the response `meta`; JSON-RPC adds them beside `items` in `structuredContent`. Omit `cursor` for the first page. The examples abbreviate the one-time credential and use illustrative IDs and timestamps.

### Tool Index (Flat)

One tool name per line (same order as `implementedTools()` in code):

```
system_getCapabilities
me_get
projects_list
projects_create
projects_update
projects_delete
todos_create
todos_get
todos_search
todos_update
todos_countCompleted
todos_delete
todos_archive
todos_restore
todos_listArchived
todos_move
todos_linksList
todos_linkAdd
todos_linkRemove
integrations_resourcesList
todos_externalLinksList
todos_externalLinkAdd
todos_externalLinkRemove
sprints_list
sprints_get
sprints_getActive
sprints_create
sprints_activate
sprints_close
sprints_update
sprints_delete
tags_listProject
tags_listMine
tags_updateMineColor
tags_deleteMine
tags_updateProjectColor
tags_deleteProject
members_list
members_listAvailable
members_add
members_updateRole
members_remove
board_get
workflow_list
workflow_create
workflow_update
workflow_delete
priorities_list
priorities_create
priorities_update
priorities_delete
customFields_list
customFields_create
customFields_delete
dashboard_getSummary
dashboard_listTodos
metrics_getBurndown
metrics_getBacklogSize
admin_listUsers
admin_updateUserRole
admin_updateUser
admin_deleteUser
admin_createServiceAccount
admin_listServiceAccounts
admin_deleteServiceAccount
admin_setServiceAccountAutoJoin
admin_backfillServiceAccountProjects
admin_createServiceToken
admin_listServiceTokens
admin_revokeServiceToken
webhooks_create
webhooks_list
webhooks_delete
```

## Tool Schemas (Representative)

Tool arguments must match the published shape only — **no extra keys** (see **Overview**). Schemas are defined in code in `internal/mcp/tool_catalog.go` (JSON Schema-like objects with `additionalProperties: false` on the root, aligned with strict JSON decoding).

### Minimal Tool Input Example

**`todos_create`** — required fields only (`internal/mcp/tool_catalog.go` marks `projectSlug` and `title` as required):

```json
{
  "projectSlug": "string",
  "title": "string"
}
```

Use real values in place of the placeholders (e.g. `"my-project"`, `"Example title"`). Full legacy request:

```json
{
  "tool": "todos_create",
  "input": {
    "projectSlug": "my-project",
    "title": "Example title"
  }
}
```

**1. `projects_list`** — optional input: `limit` (integer, default 20,
minimum 1, maximum 100) and `cursor` (the opaque continuation cursor from the
previous page). Success data (legacy `data`):

```json
{
  "items": [
    {
      "projectSlug": "my-project",
      "projectId": 1,
      "name": "My project",
      "dominantColor": "#445566",
      "defaultSprintWeeks": 2,
      "expiresAt": null,
      "createdAt": "2026-04-04T12:00:00Z",
      "updatedAt": "2026-04-04T12:00:00Z",
      "role": "maintainer"
    }
  ]
}
```

Legacy pagination metadata is returned separately as
`"meta":{"nextCursor":"...","hasMore":true}`. Continue passing
`nextCursor` while `hasMore` is true. Projects are ordered by most recently
updated first, with project ID descending as the deterministic tie-breaker.

(`projectItem` in `internal/mcp/types.go`; **`role`** is the project member role string from `store.ProjectRole.String()` — e.g. `maintainer`, `contributor`, `viewer`, lowercase.) MCP project summaries never include the project image. The same image-free project representation is returned by `projects_create` and `projects_update`; REST/browser project resources remain unchanged and still include images.

**2. `todos_create`** — required: `projectSlug`, `title`. Optional fields include `body`, `tags`, `columnKey`, `estimationPoints`, `sprintId`, `assigneeUserId`, `position` (`afterLocalId` / `beforeLocalId`). Success data:

```json
{
  "todo": {
    "projectSlug": "my-project",
    "localId": 1,
    "title": "Example",
    "body": "",
    "columnKey": "backlog",
    "tags": [],
    "estimationPoints": null,
    "assigneeUserId": null,
    "createdByUserId": null,
    "sprintId": null,
    "priorityKey": null,
    "createdAt": "2026-04-04T12:00:00Z",
    "updatedAt": "2026-04-04T12:00:00Z",
    "doneAt": null,
    "archivedAt": null
  }
}
```

(`todoItem` in `internal/mcp/types.go`; default column when omitted is `store.DefaultColumnBacklog` = **`backlog`** after `normalizeColumnKey` in `internal/mcp/adapter.go`.) Every field above is always present in MCP todo responses; optional values are explicit JSON `null` rather than omitted. **`archivedAt`** is an RFC3339 timestamp string when the story is archived and `null` when it is active.

**3. `todos_update`** — required: `projectSlug`, `localId`, `patch` (object). Only fields present in `patch` are updated; some fields may be set to JSON `null` to clear where the store allows it. For `priorityKey`, omission preserves, `null` clears, and a string assigns a tier from the same project. For `dueAt`, omission preserves, `null` clears, and an RFC 3339 timestamp sets the due date. The optional positive-integer `createdByUserId` corrects historical creator attribution and requires authenticated project **Maintainer** access. Omission preserves the existing attribution; `null` and clearing are unsupported. The target must exist but need not be a project member, and attribution grants no membership, ownership, or edit authority. Actual changes are recorded as `todo_creator_changed`; a creator-only correction does not itself produce a creator-specific notification. Success data uses the same `todo` object shape as `todos_create` / `todos_get` and returns the committed attribution.

## Examples

### 1. List projects (legacy `POST /mcp`)

With a valid session cookie (replace host and cookie value):

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp' \
  -H 'Content-Type: application/json' \
  -H 'X-Scrumboy: 1' \
  -H 'Cookie: scrumboy_session=YOUR_SESSION_TOKEN' \
  -d '{"tool":"projects_list","input":{}}'
```

Success shape:

```json
{
  "ok": true,
  "data": {
    "items": []
  },
  "meta": {
    "nextCursor": null,
    "hasMore": false
  }
}
```

Same tool with **Bearer** (full API token string after `Bearer `):

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer sb_YOUR_TOKEN' \
  -d '{"tool":"projects_list","input":{}}'
```

### 2. Create a todo (legacy `POST /mcp`)

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp' \
  -H 'Content-Type: application/json' \
  -H 'X-Scrumboy: 1' \
  -H 'Cookie: scrumboy_session=YOUR_SESSION_TOKEN' \
  -d '{
    "tool": "todos_create",
    "input": {
      "projectSlug": "my-project",
      "title": "Ship MCP docs",
      "body": "From codebase only",
      "tags": ["docs"]
    }
  }'
```

Minimal input requires at least `projectSlug` and `title`. Success includes `data.todo` as in the schema section above. Todo results include `createdByUserId`: the authenticated creation actor's historical user ID, or explicit JSON `null` when no safe attribution exists. The value does not imply current project membership or notification eligibility and cannot be supplied on create. An authenticated project Maintainer may correct it only through `todos_update.patch.createdByUserId` as described above. Successful MCP update/move mutations may publish an internal creator-consideration request through their prepared application services, while ordinary MCP/Agora updates and moves still publish no independent `board.refresh_needed`. Assignment-changing mutations continue to publish `todo.assigned`, which can independently qualify assignment and ordinary card-activity email categories. The creator request nominates only the historical creator; current-creator matching, current Viewer-or-higher membership, and exact project/todo/local identity are checked again at authorization and delivery. If attribution becomes stale, creator-specific delivery is suppressed and never redirected to the replacement creator, while an independently eligible assignment or card-activity category for the originally nominated recipient may remain. The SSE bridge repeats the access check before it may emit one private `todo.creator_activity` event to the current creator. The internal events are never exposed verbatim, and creator Web Push and webhooks remain absent.

### Example Workflow

End-to-end cycle using the **legacy** `POST /mcp` surface (same tools work via JSON-RPC `tools/call`). Replace host, session, and values you read from each response.

**1. List projects** — discover a `projectSlug` (e.g. from `data.items[0].projectSlug`).

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp' \
  -H 'Content-Type: application/json' \
  -H 'Cookie: scrumboy_session=YOUR_SESSION_TOKEN' \
  -d '{"tool":"projects_list","input":{}}'
```

**2. Create a todo** — use that slug and a title; read **`data.todo.localId`** from the success body.

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp' \
  -H 'Content-Type: application/json' \
  -H 'Cookie: scrumboy_session=YOUR_SESSION_TOKEN' \
  -d '{
    "tool": "todos_create",
    "input": {
      "projectSlug": "YOUR_PROJECT_SLUG",
      "title": "Close the loop"
    }
  }'
```

**3. Move the todo to Done** — `todos_move` requires `projectSlug`, `localId`, and `toColumnKey`. The adapter accepts **`done`** (and normalizes synonyms like `DONE`) to the workflow **done** column (`internal/mcp/adapter.go` `normalizeColumnKey`).

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp' \
  -H 'Content-Type: application/json' \
  -H 'Cookie: scrumboy_session=YOUR_SESSION_TOKEN' \
  -d '{
    "tool": "todos_move",
    "input": {
      "projectSlug": "YOUR_PROJECT_SLUG",
      "localId": 1,
      "toColumnKey": "done"
    }
  }'
```

Use the real `localId` from step 2, not a placeholder, unless it happens to be `1`.

This demonstrates a complete interaction cycle using MCP tools: discover context, create work, update board placement.

### JSON-RPC Example

The JSON-RPC interface follows **MCP-style** tool discovery and invocation: **`tools/list`** (catalog + `inputSchema`) and **`tools/call`** (invoke by name with `arguments`), plus **`initialize`** / optional **`notifications/initialized`** as implemented in `internal/mcp/jsonrpc_handler.go`.

All requests are **`POST /mcp/rpc`** with **`Content-Type: application/json`**, **`Accept: application/json, text/event-stream`**, credentials in full mode, and body **`{"jsonrpc":"2.0",...}`**. After initialization, send **`MCP-Protocol-Version`** on later requests. Responses are JSON-RPC **`result`** or **`error`**; normal protocol responses use **HTTP 200** (see Error Handling).

**1. `initialize`** (request must include **`id`**):

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp/rpc' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer sb_YOUR_TOKEN' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-11-25",
      "capabilities": {},
      "clientInfo": { "name": "my-agent", "version": "1.0.0" }
    }
  }'
```

Example **`result`** (values from `internal/mcp/jsonrpc_handler.go`):

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2025-11-25",
    "capabilities": {
      "tools": { "listChanged": false }
    },
    "serverInfo": {
      "name": "scrumboy",
      "version": "1.0.0"
    },
    "instructions": "Scrumboy MCP server. Use tools/list to discover available tools."
  }
}
```

**2. `notifications/initialized`** (optional client ack): POST body with **`method`** **`notifications/initialized`** or **`initialized`** (both accepted), **no `id`**. Accepted notifications return **202 Accepted** with an empty body. A structurally invalid notification (for example, scalar or `null` `params`) returns **400** and has no side effect.

**3. `tools/list`**:

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp/rpc' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  -H 'Authorization: Bearer sb_YOUR_TOKEN' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

**`result`** contains **`tools`**: an array of objects with **`name`**, **`description`**, and **`inputSchema`** (one entry per implemented tool; length matches **`implementedTools`** in capabilities). Tools may also advertise **`outputSchema`**; `projects_list` does so for its image-free paginated structured result.

**4. `tools/call`** — **`params.name`** is the tool name; **`params.arguments`** is the tool input object (catalog **`required`** keys are checked before the handler; unknown keys in **`arguments`** fail **`decodeInput`** for most tools — see **Overview** for exceptions). Transport authentication has already completed before dispatch.

```bash
curl -sS -X POST 'https://YOUR_HOST/mcp/rpc' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  -H 'Cookie: scrumboy_session=YOUR_SESSION_TOKEN' \
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name": "projects_list",
      "arguments": {}
    }
  }'
```

Example success **`result`** for **`projects_list`** (empty list):

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "{\"hasMore\":false,\"items\":[],\"nextCursor\":null}"
      }
    ],
    "structuredContent": {
      "items": [],
      "nextCursor": null,
      "hasMore": false
    }
  }
}
```

On tool failure, **`result.isError`** is **`true`**, **`content`** carries the
existing plain-text message, and **`structuredContent`** carries sanitized
machine-readable `code`, `message`, and `details` fields
(`internal/mcp/jsonrpc_handler.go`). The JSON-RPC representation never copies
the legacy HTTP status.

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "result": {
    "content": [{"type": "text", "text": "invalid sort"}],
    "structuredContent": {
      "code": "VALIDATION_ERROR",
      "message": "invalid sort",
      "details": {"field": "sort"}
    },
    "isError": true
  }
}
```

## Error Handling

### Legacy `POST /mcp` and `GET /mcp`

Errors use HTTP status on the wire and a JSON body **`{"ok":false,"error":{...}}`** (`internal/mcp/types.go` / `writeError` in `internal/mcp/http_handler.go`):

```json
{
  "ok": false,
  "error": {
    "code": "AUTH_REQUIRED",
    "message": "Sign-in required for this tool",
    "details": {}
  }
}
```

Same **`code`** for a rejected **Bearer** token, with **`message`: `Authentication required`** (before any tool runs).

`details` is always present (empty object when nil). Detail keys are
allowlisted at serialization. `INTERNAL` always returns message
`internal error` with empty client details; database, infrastructure, and
invariant causes are available only in the server log.
Non-exhaustive **`code`** values from `internal/mcp/errors.go`:
`AUTH_REQUIRED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`,
`CAPABILITY_UNAVAILABLE`, `INTERNAL`, `METHOD_NOT_ALLOWED`.

### JSON-RPC `POST /mcp/rpc`

- **Transport authentication failure:** empty HTTP **401**, no JSON-RPC `result` or tool result, and a complete RFC 9728 `WWW-Authenticate` challenge. Invalid Bearers add `error="invalid_token"`.
- **Invalid Origin:** empty HTTP **403** without an OAuth challenge. Requests with no `Origin` remain valid for non-browser clients; a supplied Origin must match the trusted public origin.
- **Method/media/transport failures:** authenticated GET and unsupported methods return empty **405** with `Allow: POST`; restrictive `Accept` values that do not allow both JSON and SSE return **406**; unsupported JSON content types return **415**; accepted notifications return empty **202**. Structurally rejected notifications and known request-only methods (`initialize`, `ping`, `tools/list`, and `tools/call`) sent without an `id` return **400** and do not run a handler.
- **Protocol errors** (bad JSON, unknown method, etc.): response is JSON-RPC **`error`** with integer **`code`** (e.g. `-32700` parse error, `-32601` method not found). Valid requests with an `id` keep the normal **200** protocol-error response. Rejected no-`id` messages use **400**, with `id: null` when an error body is emitted.
- **Tool execution failure** (`tools/call`): HTTP **200** with a **`result`**
  object containing **`isError: true`**, **`content`** (the existing plain-text
  message), and sanitized **`structuredContent`** with `code`, `message`, and
  `details` (`writeJSONRPCToolErrorResult` in
  `internal/mcp/jsonrpc_handler.go`). `INTERNAL` uses message `internal error`
  with `{}` details, and the legacy HTTP status is not copied into the tool
  result.
- **Tool success**: **`result`** includes **`content`** (JSON text of payload)
  and **`structuredContent`** (parsed tool output). Most tools return their
  legacy `data` unchanged. A narrow allowlist adds already-public legacy
  metadata beside existing JSON-RPC data fields: `system_getCapabilities`
  adds `adapterVersion`; `sprints_list` adds `unscheduledCount`; and both
  `projects_list`, `dashboard_listTodos`, `admin_listServiceAccounts`, and `admin_listServiceTokens` add `nextCursor` and `hasMore`. Except for one-time service-token creation, the JSON text and
  structured object are equivalent. `admin_createServiceToken` instead places the complete one-time JSON result only in `content[0].text`; its `structuredContent.token` omits the plaintext and adds `tokenDelivery: "content[0].text"`. This supports clients that consume only MCP text content without duplicating the credential. Unapproved metadata is omitted, and
  existing data wins any top-level collision. Legacy `/mcp` keeps its
  `{data,meta}` separation.
- **`board_get` success**: `structuredContent` keeps `project` and `columns` at
  their existing locations and also includes `nextCursorByColumn`,
  `hasMoreByColumn`, and `totalCountByColumn`. The text content serializes the
  same enriched object. Legacy `/mcp` continues to return those maps under its
  separate top-level `meta`.

## Notes / Limitations

- This is not a stdio-based MCP server. All interactions occur over HTTP.
- **Two wire formats:** Legacy `{tool,input}` vs JSON-RPC `initialize` / `tools/list` / `tools/call`. Pick one consistently for a client; they share tool handlers but deliberately have different OAuth boundaries.
- **Stateless JSON-only transport:** Scrumboy does not issue MCP session IDs, offer an SSE GET stream, resumability, or server-initiated requests. An authenticated GET returns 405.
- **Protocol versions:** Streamable HTTP supports `2025-03-26`, `2025-06-18`, and `2025-11-25`. Unsupported initialize versions negotiate to `2025-11-25`. A missing post-initialize header defaults to `2025-03-26`; malformed or unsupported headers return 400.
- **Anonymous mode:** Effectively no authenticated tools; capabilities still describe the server.
- **Pagination:** `projects_list` accepts `limit` (default 20, maximum 100) and an opaque `cursor`; follow `nextCursor` while `hasMore` is true. Global defaults in capabilities mention `limit` / `cursor` / `nextCursor` / `hasMore`; **`board_get`** uses **`cursorByColumn`** (per column key) and returns `nextCursorByColumn`, `hasMoreByColumn`, and `totalCountByColumn` in JSON-RPC structured/text content (or legacy `meta`) — see `tool_catalog.go` and `pagination.futureSpecialCases` in capabilities.
- **`sprints_update` `patch`:** Catalog documents `plannedStartAt` / `plannedEndAt` as **Unix milliseconds** (integers), not RFC3339 strings (unlike `sprints_create`).
- **JSON-RPC `serverInfo.version`:** The value returned by `initialize` is the string **`1.0.0`** in code (`internal/mcp/jsonrpc_handler.go`), not necessarily the Scrumboy app version from `internal/version`.
- **`plannedTools`:** Currently always empty / omitted; there is no separate catalog of unimplemented tools in responses.
- **`todos_archive` / `todos_restore`:** take `localIds`, an array of **1-500** unique positive project-local IDs, and apply it **atomically** — one unknown ID fails the whole call and transitions nothing. Requires **maintainer** access on durable projects; unavailable in anonymous and pre-bootstrap modes. Re-archiving an already-archived story is an idempotent no-op counted as unchanged, not an error. Archival is orthogonal to workflow state and Done: `columnKey`, rank, `doneAt`, the story's `updatedAt`, tags, links, sprint, priority, assignment and `createdByUserId` are all preserved, so reporting and sprint history are unaffected. Archived stories are read-only (**409** `todo_archived`), but that check runs after authorization, so an unauthorized caller never learns the archive state; an empty `todos_update` patch (`{}`) stays a lookup/no-op and still succeeds. `board_get` and the default `todos_search` exclude archived stories, while `todos_get` still returns them. Link add/remove is rejected when either endpoint is archived, though `todos_linksList` keeps showing existing links and reports each target's `archivedAt`. **Both tools are realtime-silent** — like every other MCP mutation they publish no `board.refresh_needed`, unlike the equivalent REST routes. Archived stories are listed with **`todos_listArchived`** (`projectSlug`, optional `limit` 1-100 default 50, optional `cursor`): newest archived first, returning `items`, `nextCursor` and `hasMore`. It reuses the same store read and opaque cursor as `GET /api/board/{slug}/archive`, but the envelopes differ: REST uses `{ todos, … }` / `afterCursor`, MCP uses `{ items, … }` / `cursor` (and rejects out-of-range `limit` instead of clamping).
