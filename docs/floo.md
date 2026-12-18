# Deploy on Floo

Run Scrumboy on [Floo](https://getfloo.com), a platform for building and
running production web apps with your agent: hosting, Postgres, auth,
scheduled jobs and storage, managed through MCP. This page covers deploying
Scrumboy's container on Floo, `/data` persistence, and configuration. For a
self-managed host instead, see [docker.md](docker.md).

Scrumboy needs no code changes for Floo. It ships as a single container (the
repository `Dockerfile`, also published as `ghcr.io/markrai/scrumboy:latest`)
that listens on port 8080 and keeps all state under `/data`, so the Floo app
is that container plus persistent storage mounted at `/data` and the
environment variables below.

## Connect your agent

Floo is managed through its remote MCP server. Add it to your agent's MCP
configuration (adjust the exact shape to your client):

```json
{
  "mcpServers": {
    "floo": {
      "url": "https://api.getfloo.com/mcp",
      "headers": {
        "Authorization": "Bearer ${FLOO_KEY}"
      }
    }
  }
}
```

`FLOO_KEY` is your Floo API key; OAuth sign-in is also supported. See the
[Floo MCP guide](https://getfloo.com/docs/guides/mcp).

## Deploy

Ask your agent to deploy Scrumboy from this repository, for example:

> Deploy Scrumboy on Floo from the Dockerfile in this repo. Mount persistent
> storage at `/data`, expose port 8080, and set the environment variables in
> `docs/floo.md`.

The settings that matter, however the app is created:

| Setting | Value |
|---------|-------|
| Source | This repository's `Dockerfile` (or the published `ghcr.io/markrai/scrumboy:latest` image) |
| Port | `8080` (`BIND_ADDR=:8080`, already the image default) |
| Persistent storage | Mounted at `/data` |
| Instances | One. Scrumboy stores state in SQLite under `/data`, so do not run multiple replicas against the same data directory |

Once the deploy finishes, open the app URL Floo assigns and complete the
first-user bootstrap (Full Mode is the default).

## Persistent data

The image sets:

- `DATA_DIR=/data`
- `SQLITE_PATH=/data/app.db`

The persistent storage mounted at `/data` is what makes data survive
redeploys. That path holds the SQLite database, any WAL/SHM sidecars while
the server is running, file-backed uploads such as `user-wallpapers/` and
note images in `assets/`, and the protected guided GitHub App credential
bundle under `.scrumboy-github-app/` when that setup path is used. Without
the mount, every redeploy starts from an empty instance.

## Configuration

A fresh Scrumboy install needs no environment variables. Set them as Floo
app environment variables / secrets when you want to change defaults or turn
on optional features; Scrumboy does not load `.env` files. The ones most
deployments set:

| Variable | Value | Notes |
|----------|-------|-------|
| `SCRUMBOY_MODE` | `full` | Default; `anonymous` for a no-auth board |
| `SCRUMBOY_PUBLIC_BASE_URL` | `https://<your-app-url>` | Canonical public origin; required for password-reset email and OAuth discovery |
| `SCRUMBOY_ENCRYPTION_KEY` | Base64 32-byte key, as a secret | Required for 2FA, password-reset tokens and Agenda calendar feeds. Generate with `openssl rand -base64 32`, and back it up with the `/data` storage; do not casually replace it once encrypted data exists |
| `SCRUMBOY_TRUST_PROXY` | `1` | Only when the proxy in front of the app overwrites client-supplied forwarded headers; see [environment-variables.md](environment-variables.md) |

Everything else (SMTP, OIDC, VAPID/Web Push, GitHub App, public boards)
works the same as in the Docker guide: supply the variables through the
app's environment configuration. Full reference:
[environment-variables.md](environment-variables.md).

## Backup

Where practical, back up the whole persisted `/data` storage. That keeps
SQLite state, file-backed uploads and any guided GitHub App credential
bundle together. Treat backups containing `.scrumboy-github-app/` as
secrets, and keep `SCRUMBOY_ENCRYPTION_KEY` with the backup when it is set.

JSON export/import is **not** a complete replacement for a `/data` backup.
See [backup-and-import.md](backup-and-import.md).
