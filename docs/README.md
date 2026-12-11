# Scrumboy documentation

Index of contributor and operator docs under `docs/`. Verify claims against current `main` or the release tag when touching migrations, routes, or env contracts—do not treat hand-maintained calendar dates on individual pages as freshness signals.

**Parity check** (diagram catalog, MCP tool names, Mermaid/markdown pins, internal links):

```powershell
node docs/scripts/verify-docs.mjs
```

See also [CONTRIBUTING.md](../CONTRIBUTING.md) (documentation-impact gate).

| Field | Meaning |
|-------|---------|
| **Audience** | Who the page is for |
| **Source of truth** | Code package, script, or env contract to trust over prose |
| **Status** | `current` = maintained narrative; `checklist` = manual/procedural |

---

## Operating / deployment

| Doc | Audience | Source of truth | Status |
|-----|----------|-----------------|--------|
| [install-from-releases.md](install-from-releases.md) | Operators / users | Windows and macOS GitHub Release binaries; checksum and provenance verification; runtime-data location; macOS signing/notarization and Gatekeeper troubleshooting | current |
| [docker.md](docker.md) | Operators / users | Published GHCR image; `docker run`; Compose with published image; `/data` persistence; Docker-facing backup; container environment configuration | current |
| [floo.md](floo.md) | Operators / users | Deploying the Scrumboy container on Floo via its MCP server; `/data` persistent storage; environment variables and secrets; backup | current |
| [recovery.md](recovery.md) | Operators / owners | `cmd/scrumboy` recover-owner; `DATA_DIR` | current |
| [backup-and-import.md](backup-and-import.md) | Operators / users | JSON export scope, Replace/Merge/Create copy, anonymous-mode behavior, format compatibility; distinct from full `DATA_DIR` disaster-recovery backup | current |
| [smtp.md](smtp.md) | Operators | `internal/mailer`, SMTP env vars | current |
| [vapid.md](vapid.md) | Operators | `prepareWebPushConfiguration` / push status | current |
| [pwa.md](pwa.md) | Operators / UX | `sw.js`, push client, Compose env | current |
| [oidc.md](oidc.md) | Operators | OIDC env + auth handlers | current |
| [keycloak/readme.md](keycloak/readme.md) | Operators (dev IdP) | Keycloak fixture under `docs/keycloak/` | current |

Persistence restore matrix (SQLite, wallpapers, encryption key, Mermaid override): [diagrams/scrumboy_deployment_ops.md](diagrams/scrumboy_deployment_ops.md#persistence-matrix).

---

## Developer / mobile

| Doc | Audience | Source of truth | Status |
|-----|----------|-----------------|--------|
| [android.md](android.md) | Developers / contributors | `mobile/capacitor`, Android Gradle project, `internal/httpapi/web` Capacitor web artifact scripts | current |

---

## User features

| Doc | Audience | Source of truth | Status |
|-----|----------|-----------------|--------|
| [wall.md](wall.md) | Users / contributors | wall modules + API | current |
| [voiceflow.md](voiceflow.md) | Users / contributors | VoiceFlow parser / UI | current |
| [enhanced-voiceflow.md](enhanced-voiceflow.md) | Users / contributors | Android AI VoiceFlow (capability gating, on-device speech/Nano planning, capture, confirmation, speech settings, Keep Listening) | current |
| [calendar.md](calendar.md) | Users / operators | Agenda ICS feeds (`internal/application/calendar`) | current |
| [public-boards.md](public-boards.md) | Users / operators | Public read-only boards: publication, sharing, visitor scope, landing flag, export behavior | current |
| [inline-images.md](inline-images.md) | Users / operators | Images in story notes: enabling, permissions, formats, storage budgets, cleanup, backups, proxies | current |
| [markdown-and-mermaid.md](markdown-and-mermaid.md) | Users / contributors | `internal/httpapi/web` markdown/mermaid deps | current |

---

## Security / permissions

| Doc | Audience | Source of truth | Status |
|-----|----------|-----------------|--------|
| [security.md](security.md) | Operators / contributors | auth, crypto, workflows, scanners | current |
| [roles-and-permissions.md](roles-and-permissions.md) | Contributors / operators | authz / project roles | current |
| [audit-trail.md](audit-trail.md) | Operators / security | `audit_events` / insert path | current |

---

## Integrations

| Doc | Audience | Source of truth | Status |
|-----|----------|-----------------|--------|
| [cli.md](cli.md) | Users / scripters | `cmd/scrumboy-cli` | current |
| [mcp.md](mcp.md) | Agents / integrators | `internal/mcp` `implementedTools()` | current |
| [oauth.md](oauth.md) | Integrators | `internal/oauth` | current |
| [agoragentic.md](agoragentic.md) | Agents | Agora manifest + MCP bridge | current |
| [authentication-api.md](authentication-api.md) | Integrators | `/api/auth/*` handlers | current |
| [github-app.md](github-app.md) | Self-hosters / operators / users | GitHub App setup, repositories, story References, credentials and lifecycle | current |
| [github-m4-webhooks.md](github-m4-webhooks.md) | Self-hosters / operators | Signed inbound GitHub webhooks, routing, monitoring and recovery | current |
| [github-m5-automation.md](github-m5-automation.md) | Maintainers / operators | GitHub event rules, in-app notifications, permissions and troubleshooting | current |
| [mcp-oauth-acceptance.md](mcp-oauth-acceptance.md) | Release / QA | acceptance evidence checklist | checklist |

---

## Architecture

| Doc | Audience | Source of truth | Status |
|-----|----------|-----------------|--------|
| [project-attachments.md](project-attachments.md) | Contributors / operators | Project attachment persistence, admission, accounting, `.sbz` 1.5 and recovery boundaries | current |
| [diagrams/](diagrams/) | Contributors | `docs/diagrams/catalog.json` + Mermaid sources | current |
| [i18n.md](i18n.md) | Contributors | `modules/i18n/*`, `AGENTS.md` (rules) | current |

Viewer: `cd docs/diagrams` then `python serve.py` (or `serve-diagrams.bat`), open `http://127.0.0.1:8775/`.

---

## Manual checks

| Doc | Audience | Source of truth | Status |
|-----|----------|-----------------|--------|
| [wall-viewport-manual-checklist.md](wall-viewport-manual-checklist.md) | QA / contributors | wall viewport UI behavior | checklist |

---

## Related root docs

- [README.md](../README.md) — install, config, feature overview
- [API.md](../API.md) — HTTP/MCP API reference
- [FAQ.md](../FAQ.md) — common operator questions
- [SECURITY.md](../SECURITY.md) — vulnerability disclosure policy
- [docs/security.md](security.md) — technical security architecture and practices
- [CONTRIBUTING.md](../CONTRIBUTING.md) — build, DCO, docs-impact gate
- [AGENTS.md](../.agents/AGENTS.md) — i18n localization rules (SoT for copy/plumbing constraints)
