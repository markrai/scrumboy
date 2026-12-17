# Backup, export, and import

Scrumboy can export and import **project data as JSON** from Settings → Backup (and the matching HTTP APIs). Use this for moving or restoring boards, todos, tags, links, and related project content between instances or as a logical backup.

This path is **separate** from a full instance disaster-recovery backup of the server’s data directory.

## JSON export is not a full disaster-recovery backup

JSON export/import covers Scrumboy **project** data in a portable backup file. It is **not** a complete `DATA_DIR` disaster-recovery backup.

JSON export does **not** include:

- Uploaded wallpaper files under `DATA_DIR/user-wallpapers/`
- Images in story notes under `DATA_DIR/assets/` - project exports with images use the `.sbz` archive format below instead of JSON, so they *do* carry the images of exported stories
- Project attachments under `DATA_DIR/attachments/` - project exports with attachments use `.sbz` 1.5 and carry every attachment in the selected project
- `audit_events`
- General user preferences as a full restore unit
- Other file-backed instance state outside the scoped project export

For whole-instance backup and restore (SQLite, WAL/SHM, wallpapers, note images, project attachments, encryption key when used), see [recovery.md](recovery.md#instance-backup-and-restore) and [diagrams/scrumboy_deployment_ops.md](diagrams/scrumboy_deployment_ops.md).

## Export scope

JSON export is **scoped**. Choose Full or Single-project in Full mode deployments.

### Full

In Full mode, Full export includes:

- Durable projects where the current user is a **Maintainer**
- Temporary/expiring boards created by the current user

Viewer or Contributor membership alone does **not** include a durable project in Full export.

### Single project

Single-project export contains one selected board/project only.

### Anonymous mode

In Anonymous Mode, open an anonymous board and choose **Settings → Backup → Export Backup** to download that board. The backup requires the slug of an unexpired, creator-less anonymous board.

API clients must include `projectSlug` in the export request. After a server upgrade, reload any open browser tabs or update a native app with a bundled web UI that still sends requests without the slug.

## Import modes

When importing a backup JSON, choose how it is applied.

### Replace

Replace is the destructive “make this scope match the backup” option:

- Deletes every project in your **current export scope** (the same set Full or Single export would cover for you)
- Creates projects from the backup so that scope matches the file
- Requires typing the confirmation **`REPLACE`**
- **Not available** in Anonymous mode

### Merge

In Full mode, Merge matches each backup project by **slug**:

- If a project with that slug already exists and you are a **Maintainer** on it, Scrumboy updates that project’s imported data (including todos, tags, and links) to match the backup
  - Stories are matched by their project-local ID; stories that are not in the backup are kept
  - The project's links are **replaced** by the backup's, so links the backup does not contain (including links between kept stories) are removed, even when the backup has no links at all
  - When the backup has a `wall` field, the project's wall (notes, edges and story placements) is replaced by it; a backup without that field leaves the wall unchanged
- Otherwise Scrumboy creates a new project where appropriate

Anonymous-mode Merge behavior is described below (it does not match durable projects the same way).

### Create copy

Create copy always creates **new** projects for every project in the backup:

- Existing projects are not overwritten
- Slugs are made unique when needed (for example `name-imported-2`, `name-imported-3`)

## Anonymous-mode import behavior

In Anonymous mode:

- **Full-scope** import is not allowed
- Import targets the **current board**: todos and tags from the backup are added to that board
- **Replace** is not available
- **Merge** does not match existing durable projects; when Merge would otherwise create or update projects by slug, Anonymous mode treats imported projects as **new** (same outcome as Create copy)

## Publication state is not transferred

Portable JSON exports never carry board publication state: the export
format has no publication field, so an export cannot leak a public board
into another instance as public.

- **Create copy** and **Replace** create new projects, which always start
  private (`public_view_enabled` defaults to off).
- **Merge** into an existing project leaves that project's publication state
  untouched. Importing a backup can neither publish nor unpublish the merge
  target; re-publish explicitly after import if needed.

A full /data backup (the SQLite file) preserves the state like any other
database column. See [public-boards.md](public-boards.md).

## Backup format compatibility

New exports are written as format **1.2**, which adds additive story archival state. Imports
accept both **1.1** and **1.2**; any other version string is rejected. Older applications that
only understand 1.1 should reject 1.2 files rather than silently dropping archive state, so
export a backup from the older version before downgrading.

A payload labeled 1.1 that contains `archivedAt` is rejected as mislabeled newer data;
format 1.1 never acquires archival semantics from an unknown field.

`archivedAt` values are validated before anything is written: a negative timestamp is rejected
(it would otherwise create a story the archive cursor could never page past), and so is one
implausibly far in the future, which is the shape a seconds- or nanoseconds-instead-of-
milliseconds mistake takes. A small allowance covers ordinary clock skew between the
exporting and importing machines.

New exports explicitly include:

- Project `priorityTiers` — `[]` means the canonical/default priority tiers
- Todo `priorityKey` — `null` means no priority assigned
- Todo `archivedAt` — a Unix-millisecond timestamp for archived stories, or explicit `null` for active stories
- Todo `dueAt` — a Unix-millisecond due date, **omitted** when the story has none (so exports that use no due dates are unchanged); an importing server that predates due dates rejects the unknown field. `dueAt` must be after the epoch and before year 2100
- Project `customFields` (definitions: `key`, `name`, `type` of `text`/`url`/`number`, `position`) and todo `customFields` (key → string or number) — both **omitted** when unused. Import matches definitions by key (an existing key with a different type is rejected), validates every value against its definition, and rejects a value for an undefined field; preview reports the same errors before anything is written. An absent todo `customFields` preserves that todo’s existing values on merge.

During **matched-project merge**:

- **Absent** legacy priority fields preserve the target project’s existing tier definitions or todo assignments
- An explicit todo `priorityKey` of `null` **clears** that todo’s assignment
- An absent `archivedAt` preserves the target story’s archive state; explicit `null` clears it, and a timestamp sets it
- An absent `dueAt` preserves the target story’s due date; a value replaces it and starts a new reminder cycle (there is no explicit-`null` clear on merge)
- Explicit `priorityTiers` arrays replace definitions; a string `priorityKey` assigns against the effective project tier set

Outside matched-project merge — **Create copy**, **Replace**, import into an existing
anonymous board, and merge branches that create a new story — there is no target state to
preserve, so an absent `archivedAt` simply creates an **active** story. A 1.1 payload
therefore always imports as active, exactly as it did before archival existed.

Import commits only when every non-null todo priority key resolves to a tier in the same project.

## Backups with uploaded files and drawings (`.sbz`)

An export that needs archive-only content, including embedded note images, project attachments, Story/Wall drawings, or Notes ink, downloads as a **`.sbz`** archive instead of plain JSON. Compatible exports without those fields stay JSON format 1.2. `GET /api/backup/export?projectSlug={slug}` creates a bounded project-scoped export; aggregate exports remain available within the documented archive and import-work limits.

A `.sbz` file is a ZIP containing:

- `manifest.json` - project backup data in archive format **1.5**, including uploaded-file metadata and portable Story/Wall drawing and Notes-ink state
- `assets/<id>.png|jpg|gif` - image bytes for exported story notes
- `attachments/<id>` - exact, extensionless project attachment bytes

Archive formats 1.3 and 1.4 remain accepted. Drawing and Notes-ink data require 1.4 or newer; project attachments require 1.5.

Migration 102 does not change the 1.5 manifest or attachment entry layout, so the archive version remains
1.5. It expands stored attachment-extension metadata from 32 bytes to 255 bytes. Archives containing an
extension longer than 32 bytes require a migration-102-aware build; older implementations may reject
them during archive validation or database insertion and may be unable to export a newer database that
already contains such a row. Use the current or a newer compatible build for those archives and take a
coordinated database plus blob-root backup before any unsupported application downgrade.

Only images embedded by an exported story (active or archived) are included; unsaved image drafts are not. In contrast, **every** project attachment is exported, including unreferenced attachments. Files are checked before streaming, and exact byte count/SHA-256 is checked while writing, so missing or changed data cannot produce a valid complete archive. In the rare case that a story changes during export, the export fails and can simply be repeated.

Importing a `.sbz` (Settings → Backup accepts `.json` and `.sbz`):

- Works in **Replace**, **Merge** and **Create copy** with the same rules and confirmation as JSON imports. The preview shows image and attachment counts/bytes.
- The archive is uploaded twice: once for the preview and once for the import.
- Imported images always get **new ids**. Note text is rewritten only where an image is embedded. Prose, code and ordinary links that mention an image URL are left unchanged, so such links keep the old id and will not resolve after **Create copy** or **Replace**.
- **Merge** reuses an existing image of the target project when the bytes are identical, so merging a project's own backup does not duplicate images.
- Image bytes are re-validated and must match the manifest checksums. Attachments are restored as opaque exact bytes after archive structure, metadata, size and checksum validation; restore does not depend on the active interactive admission policy. A failed import leaves existing projects and uploaded files unchanged.
- Attachment filenames (Unicode-normalized and case-folded) and SHA-256 hashes must be unique within each project. Archives containing duplicate attachments are rejected; Merge also rejects conflicts with attachments already in the target project. Use Create copy or resolve the conflicts before retrying. No attachments are silently overwritten or merged.
- Imported attachments always get **new ids**. Only canonical relative ordinary Markdown links such as `[file](/attachments/{id})` are remapped. Code, prose, images and absolute copied URLs are unchanged. Historical uploader public-ID/name snapshots are preserved without trusting cross-instance numeric user ids.
- Every image a story embeds must be restored. If any cannot be, the preview and the import fail before anything is written, including in **Replace**. This happens for some hand-edited archives, for a note over 1 MiB that embeds an image, and for a reference-style image whose definition is also used by an ordinary link (for example `![Shot][a]` and `[Open][a]` sharing `[a]: /api/assets/…`), because rewriting it would retarget the link. Give the link its own definition and export again.
- One archive per user is processed at a time, two across the server, and each user may send 10 archive previews or imports per 10 minutes. Busy requests are refused before the upload is stored; retry shortly.
- Shared image/attachment storage budgets and attachment counts are rechecked in authoritative write transactions. **Replace** receives credit only for the exact projects removed by its successful final swap; copy/merge never receive replacement credit.
- Archive limits are configuration-aware, streaming and finite: 64 MiB manifest, 500,000 entries, a 64 MiB ZIP central directory, 10 MiB per image, 100 MiB per restored attachment, and a 10 GiB logical project payload ceiling. Entry counts and central-directory bounds are checked in a bounded pass before Go's ZIP reader allocates entry metadata. Logical imports accept the canonical single-disk classic/ZIP64 layout emitted by Scrumboy: contradictory offsets, sizes, counts, disk fields, ZIP64 placement or trailing epilogues are rejected before metadata allocation. Go's ZIP reader remains authoritative for entries and CRCs. This ceiling is not a storage quota. The exact byte, metadata-memory qualification and temporary-disk calculations are in [project-attachments.md](project-attachments.md#capacity-calculation). There is no compression-ratio rule.
- Backup import is an authorized administrative trust boundary: structural checks and SHA-256 establish archive integrity, not that a trusted instance previously admitted the file. An importer can introduce arbitrary attachment bytes independent of the interactive admission policy; restored files remain project-isolated and forced-download-only.
- Oversized aggregate exports fail explicitly. Use project-scoped exports or the supported full-instance disaster-recovery procedure; exports never truncate or omit data.
- A plain JSON file labeled with an archive-only version, or a 1.1/1.2 JSON file listing archive assets, is rejected: import the `.sbz` instead.

A Replace import interrupted by a crash leaves invisible staging data. Scrumboy reaps its rows after restart; image and attachment staging is protected while active and failed/orphan files are reclaimed through the existing post-commit and grace-period cleanup paths.

In the Android app, `.sbz` backups cannot be exported or imported. The app shows a message instead, and JSON backups over 8 MB are refused there too. Use a web browser for these backups.
