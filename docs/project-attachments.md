# Project attachments architecture

Project attachments are a project-owned repository exposed from the existing story dialog as a
top-level **Details | Attachments | References** tab. Notes remains directly within Details and stays
mounted while the Attachments tab is open, preserving unsaved text, selection and undo history. There is no Wall integration,
project navigation entry, MCP/CLI command or service-account binary endpoint.

## Locked model

- Attachments belong to exactly one durable project. There is no story foreign key or attachment
  reference table. Deleting or archiving a story, or removing a Markdown link, never deletes a file.
- `project_attachments` stores a server-generated canonical UUIDv4, immutable byte count and SHA-256,
  immutable accepted classification, a renameable safe filename, timestamps, and historical uploader
  public-ID/name snapshots. Deleting the uploader only nulls the live user foreign key.
- Exact accepted bytes are stored at `DATA_DIR/attachments/{uuid[0:2]}/{uuid}`. Physical names are
  extensionless and never contain client filename input. Validation is read-only: attachments are not
  recompressed, stripped, rewritten, converted, or otherwise sanitized.
- The initial maximum is 10 MiB per file. `SCRUMBOY_ATTACHMENT_MAX_MB` may select 1–100 MiB; parser
  work limits remain bounded internal safety controls. Empty files are rejected.
- `SCRUMBOY_ASSET_PROJECT_BUDGET_MB` and `SCRUMBOY_ASSET_INSTANCE_BUDGET_MB` retain their names and
  defaults (1 GiB/project and 10 GiB/instance), but transactionally count both inline-image and
  attachment bytes. Lowering a budget prevents new allocation; it does not remove stored data.
- Logical `.sbz` resource ceilings do not impose a storage quota. In particular,
  `SCRUMBOY_ASSET_PROJECT_BUDGET_MB=0` retains its historical meaning: the operator project budget is
  disabled. A project whose data exceeds logical archive capacity can continue ordinary work within
  its configured storage budgets, but must use full-instance disaster recovery.
- Attachment counts are capped internally at 1,000 per project and 100,000 per instance. The internal
  service bounds concurrent body writes to 8 and structural validations to 2 per process. HTTP
  transport also applies global/per-user concurrency limits and per-user request rates before
  expensive work.
- Within a project, filenames must be unique after NFC normalization and Unicode case folding, and
  exact-content SHA-256 hashes must be unique. Uploads and renames that conflict are rejected without
  replacing existing files or changing their UUIDs. Other projects may contain the same names and
  bytes. The same invariants apply to archive imports.
- Attachments persist until a Maintainer explicitly deletes them or their owning project is deleted.
  Project deletion captures blob identities inside the deleting transaction and removes files only
  after commit. A 24-hour orphan sweep recovers files left by crashes or failed post-commit cleanup.

## Authorization boundary

The store repeats upload authorization inside the serialized write transaction. Upload requires an
interactive project member and a saved, active story in the same project. Maintainers qualify;
Contributors qualify only when assigned to that story. Viewers, unassigned Contributors, guests,
service identities, nonmembers, anonymous users, and system Owners/Admins without membership do not.
Rename and delete require project Maintainer membership. Uploader attribution grants no permission.
Temporary, anonymous, import-staging, and archived-story mutation paths fail closed.

## Interactive master switch

`SCRUMBOY_ATTACHMENTS_ENABLED` is enabled by default. In Full Mode, setting it to `0`, `false`, `off`
or `no` and restarting removes the Attachments tab and controls, prevents
browser attachment requests, and makes every interactive attachment route unavailable. This includes
list, upload, rename, delete, API download and stable `/attachments/{uuid}` links. Unset/empty and the
explicit values `1`, `true`, `on` and `yes` enable the capability. An invalid value disables it and
emits the established startup warning. `SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES` never overrides a disabled
master switch. Anonymous mode remains ineligible regardless of the switch.

This is an interaction switch, not a retention or disaster-recovery switch. Disabling it does not
delete or rewrite database rows, blobs, UUIDs, Markdown links, hashes, classifications or audit history.
Shared quota accounting, project-deletion cleanup, crash cleanup and orphan protection remain active.
Authorized `.sbz` and full-instance backup/export/import/restore paths continue to preserve attachment
metadata and exact bytes even when both inline images and interactive attachments are disabled. Current
interactive admission policy is not applied to archive restoration. The switch is startup-only; the browser
does not poll or monitor it. When the normal application lifecycle refreshes a disabled capability, any
dialog-scoped attachment state is discarded and the open story dialog returns to Details. Re-enabling the switch and restarting
restores list, download and management access to retained files under their existing authorization rules.
Inline images, drawings, Notes, the Wall and their feature switches remain independent.

## Admission policy versus mandatory controls

The format-admission interface has two startup-selected policies. Restricted admission is the default.
While the interactive master switch is enabled, setting `SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES=true` opts
the instance into unrestricted admission;
unset, empty, explicit false values, and invalid values select restricted admission. Invalid values
also produce a startup warning. Changing the setting requires a restart.

The restricted policy accepts:

- PNG, JPEG, and GIF after the existing bounded image decoder validates their bytes. Its sanitized
  output is deliberately discarded; the original attachment bytes and their SHA-256 are retained.
- UTF-8 plain text and Markdown with bounded line length and no NUL/unsupported control bytes.
- UTF-8 CSV through the standard CSV parser with row and field-count ceilings.
- A conservative DOCX/XLSX/PPTX OOXML subset: canonical bounded ZIP entries, bounded expansion,
  well-formed XML without DTD/entities, matching package type and required main part, no encryption,
  macros, ActiveX, embedded objects/executables, custom UI, executable/script parts, or external
  relationships.
- PDF and ordinary ZIP files through bounded signature identification only. PDF active content is not
  inspected. Ordinary attachment ZIP identification is independent from the stricter canonical ZIP
  admission used for `.sbz` backup imports.

The unrestricted policy accepts arbitrary non-empty regular files as opaque bytes, including scripts,
HTML, SVG, executable formats, unknown extensions, extensionless names, and files that would fail the
restricted parsers. It reads at most the standard MIME-sniff prefix for informational metadata and does
not invoke the restricted content validators. Mixed-case and multiple-dot names retain their safe
canonical filename while recording the lowercased final extension. Migration 102 expands extension
metadata to the same 255-byte bound as the safe filename so long extensions are preserved rather than
truncated.

Migration 102 is forward-only operationally. It preserves every existing attachment row while replacing
the migration 101 extension constraint of 32 bytes with the filename-wide 255-byte bound. The `.sbz`
manifest shape does not change, so archive format 1.5 remains correct and no format bump is required.
However, an archive containing an extension longer than 32 bytes is not guaranteed to import on a build
that predates migration 102: its application validator or migration 101 database constraint may reject
the metadata. Such an older build can also fail to export a migrated database after a long-extension row
exists. Downgrading an application binary against a newer database is unsupported; take a coordinated
database and blob-root backup before any rollback and use the current or a newer compatible build to
export or restore long-extension attachments.

Migration 103 stores a normalized filename key and adds project-scoped unique filename and SHA-256
indexes. It preserves UUIDs and metadata for nonconflicting rows. An unreleased development database
containing duplicates must be resolved or reset before migration; no files are silently deleted or
merged. The filename key is internal database metadata, not an archive-format field.

Filename safety, authorization, size/concurrency limits, shared quotas, UUID generation, exact-byte
hashing, exclusive blob creation, audit, retention, and cleanup are outside both policies. The database
and blob store do not encode the restricted allowlist. Files accepted in unrestricted mode remain
listable, downloadable, renameable within their original extension identity, linkable, deletable, and
backup-compatible after the operator returns to restricted mode.

Neither policy proves that a file is malware-free. Scrumboy performs no antivirus or content
disarm-and-reconstruction scan, and no document is sent to a third party. Downloadable attachments may
retain embedded metadata and active document semantics that sanitized inline images do not. Serving
always uses `application/octet-stream` and `Content-Disposition: attachment`; files are never rendered
inline within Scrumboy's origin.

## Authenticated transport and UI

- `GET /api/board/{slug}/attachments` returns bounded cursor pages (newest first by default).
  Optional `search` matches a literal Unicode-normalized case-folded filename substring across the
  entire project; `type` accepts images, documents, archives or other based on stored extension,
  and `sort` accepts newest or oldest. Each page is independently authorized. The browser starts
  with 25 metadata-only rows on first Attachments-tab activation, never on opening the story dialog.
  It requests later pages only when scrolling near the end. A bounded, dialog-scoped metadata and
  query cache reuses fetched pages with query-specific cursors. Once the unfiltered repository is complete,
  type filtering and deterministic ordering are local, as is ASCII search when exact backend-equivalent
  matching can be guaranteed. Otherwise the browser immediately shows cached candidates while running a
  debounced authoritative search, and never presents incomplete candidates as exhaustive. Clearing search
  restores a cached unfiltered result without refetching. Every query entry retains its own authoritative
  cursor and is valid only while all referenced metadata remains cached; metadata eviction invalidates its
  dependent queries. Only an authoritative null cursor marks a complete repository. Repeated or non-progressing
  cursors stop pagination without claiming completeness and expose an authoritative restart. Stale responses are
  discarded; uploads, renames and deletes update safe cached views, retain usable cursors after failures,
  and reconcile searches or incomplete oldest-first ordering when local updates cannot be exact. Authoritative
  responses invalidate cached search/type membership when observed metadata changes, and a newly observed ID
  invalidates an older complete-repository claim; unobserved external changes retain ordinary snapshot semantics.
  After deletion, a bounded continuation keeps later pages reachable if the remaining list is too short to scroll.
  Data is discarded when the dialog closes
  or its security context changes; there is no persistent cross-session cache. The response includes the effective
  `admissionPolicy` and backend-owned `supportedExtensions` capability. The browser derives its file
  picker restrictions from those values without displaying a format list in the compact header.
  Absent or malformed capability metadata disables upload and never assumes unrestricted admission,
  preserving cached-client compatibility with older servers. Backend admission remains authoritative. `POST` to the
  same route accepts exactly one multipart `file` and requires a saved, active eligible story through the
  `todo` query parameter. Upload parsing uses raw multipart parts: any `Content-Transfer-Encoding`
  header is rejected so the staged bytes are exactly the transmitted file-part bytes. The request
  must end at the first closing delimiter (an optional terminal CRLF is allowed); MIME epilogues,
  including repeated closing delimiters, are rejected. `PATCH`/`DELETE /api/attachments/{uuid}` are
  Maintainer operations.
- `GET`/`HEAD /api/attachments/{uuid}/download` and `/attachments/{uuid}` reauthorize project
  membership on every request. The latter uses the normal fixed-path login continuation. Unknown,
  deleted and unauthorized resources all return the same not-found response after authentication.
  Password login and 2FA completion use a full document navigation to the continuation. OIDC carries
  the same server-sanitized relative destination through its callback, and an already-authenticated
  visit to the login continuation also performs a document navigation for an attachment
  path. Attachment destinations are never handed to ordinary SPA route resolution.
- Downloads are streamed after verifying the regular blob and expected size. They support HEAD and
  one byte range, reject multi-range requests, and set forced-download, `nosniff`, restrictive CSP,
  same-origin resource, no-referrer and private/no-store headers. Public-board visibility never grants
  attachment access. The service worker bypasses both attachment namespaces completely.
- The internal server option defaults disabled and activates only in Full mode with both attachment
  storage dependencies. The shipped server explicitly enables it after constructing those dependencies.
  Native Capacitor binary transfers remain capability-gated off; the UI directs users to a browser
  rather than buffering whole files as ArrayBuffer/base64.
- Archived story dialogs may list, download and copy links only. Unsaved new-story dialogs may also
  insert an existing link into editable Notes, but cannot upload or manage files. Upload/rename/delete
  are immediate project operations and are not rolled back by story Cancel; inserted Markdown follows
  the ordinary story dirty-state and Save/Cancel lifecycle. The rename dialog edits only the filename
  stem and renders the existing final extension, with its original spelling and capitalization, as an
  attached non-editable suffix. It reconstructs the complete filename for the unchanged PATCH contract;
  extensionless names have no suffix, and the final-dot behavior matches the backend for multi-dot names.
  Empty, unchanged, unsafe, or overlong reconstructed names cannot be submitted.
- Upload is exposed through a native button that opens the hidden file picker, preserving standard
  keyboard focus and activation behavior. Attachment strings are localized in every shipped catalog;
  the list, actions, status updates and confirmation remain usable with RTL and responsive layouts.
  Rows start collapsed. Activating one row expands the single selected-file action toolbar immediately
  underneath it inside the scrolling list; activating it again collapses the toolbar, and selecting another
  row relocates it. Keyboard activation leaves focus on the row so the next Tab reaches its actions. At narrow container
  widths, search spans the available width, filters sit below it, and rows show filename above
  metadata. Hovering the date reveals the full local date/time with seconds, 12-hour clock and
  timezone. The inline metadata also displays this timestamp, including on touchscreens
  where hover is unavailable. Right-click or the row's touch/keyboard-operable ellipsis opens Copy details, which
  copies localized filename, size, timestamp and uploader labels as plain text.
- Insert in Notes switches back to Details, inserts the Markdown link into the mounted Notes editor,
  and focuses it without discarding any unsaved story fields.

## Logical backup and recovery

Full-instance disaster recovery must preserve the SQLite database, `DATA_DIR/assets/`, and
`DATA_DIR/attachments/` together so image and attachment UUID URLs remain stable. Both blob roots have
an independent `.removal-hold` for a consistent online copy. See [recovery.md](recovery.md).

`.sbz` 1.5 adds `attachments/{uuid}` extensionless entries and attachment metadata to each project.
The existing archive reader continues to accept 1.3 and 1.4. Attachment-free, image-free,
drawing-free exports remain JSON 1.2. Any export containing an attachment is `.sbz`; every project
attachment is included even when no story links it.

Logical imports stream each attachment into the attachment blob root, verify its exact size and
SHA-256, and mint a fresh UUID. They do not run the current interactive admission policy. An authorized
backup importer can therefore introduce arbitrary opaque bytes even if no trusted Scrumboy instance
previously accepted them; archive metadata and checksums prove integrity, not provenance or safety.
Those files still receive the same project isolation, safe filename rules, resource ceilings and
forced-download treatment. The uploader's public-ID/name snapshots
are preserved while `uploader_user_id` remains null; a numeric identity from another instance is never
trusted. Copy creates independent project-owned attachments. Merge rejects a conflicting filename or content
hash in the target project, without replacing or silently reusing attachments. Replace captures old blobs in the
authoritative swap transaction and removes them only after commit. Failed staging is cleaned
immediately where ownership can be proven; database uncertainty fails closed and leaves blobs for the
24-hour orphan sweep. The shared pending registries and `.removal-hold` files protect active staging
and operator backups.

Archive compatibility validates the stored filename and extension classification independently. New
interactive uploads must record the filename's exact lowercased final extension, and later renames must
preserve that identity with JPG/JPEG equivalence. Early 1.5 archives and restored rows could contain a
different but individually safe historical classification, including a classification on an
extensionless filename. Those records remain exportable and restorable; relaxing that historical
relationship does not relax filename safety, metadata bounds, checksum verification, archive entry
matching, authorization, quotas or forced-download handling.

Only ordinary Markdown links whose decoded destination is exactly `/attachments/{canonical-uuid}`
are remapped. The Markdown-aware pass preserves code, prose, images, raw HTML and absolute URLs.
Ambiguous shared Markdown reference definitions fail the import. The inline-image parser and Wall
state are not scanned or changed. Absolute copied links remain external and are intentionally not
rewritten.

`GET /api/backup/export?projectSlug={slug}` creates a project-scoped backup after the normal
Maintainer export authorization. Aggregate export remains supported within the same finite archive
and configured import-work ceilings. Oversized aggregate exports fail explicitly and direct the
operator to project-scoped exports or full-instance recovery; data is never truncated.

### Capacity calculation

Let `B` be the logical archive blob allowance: the larger of the configured project byte budget and
the largest current project footprint observed at startup, capped at the independent 10 GiB logical
archive ceiling. A disabled project storage budget selects 10 GiB for this calculation only; it does
not re-enable a storage quota. This preserves export capacity if an operator lowers a budget while
preventing unbounded request and temporary-disk use. Projects larger than `B` fail logical export
explicitly and use full-instance recovery.

The fixed ceilings are:

- manifest: 64 MiB;
- archive entries: 500,000;
- ZIP central directory: 64 MiB;
- attachments: 1,000 per project and 100,000 per instance/archive;
- one inline-image entry: 10 MiB; one attachment entry: 100 MiB;
- total expanded bytes: `B + 64 MiB`;
- ZIP upload/export upper bound: `A = B + 64 MiB + (64 MiB / 16) +
  (500,000 * 224 bytes) + 8 MiB`.

At the default `B = 1 GiB`, expanded data is at most 1,140,850,688 bytes and `A` is
1,265,433,600 bytes (about 1,206.81 MiB). The multipart HTTP request limit is `A + 65,536`,
or 1,265,499,136 bytes at the default budget.
With the two default staging slots, worst-case additional disk for two archive files plus two fully
staged project payloads is 4,678,350,848 bytes (about 4.36 GiB), excluding the already stored source
projects and database/WAL space. At the 10 GiB hard ceiling, `A` is 10,929,110,016 bytes and the same
two-slot calculation is 43,333,056,512 bytes (about 40.36 GiB). Operators must set reverse-proxy body,
timeout and temporary-storage limits consistently with their chosen project budget.

ZIP paths, regular-file type, encryption flags, compression methods, entry count, manifest schema,
resource identities, metadata, expanded byte counts, exact file size and SHA-256 are validated
independently of upload type admission. Archives with omitted, extra, duplicated or mismatched entries
are rejected. Ordinary story mutations are not coupled to backup manifest size and there is no
permanent restore enrollment.

Before Go's ZIP reader materializes entry metadata, Scrumboy performs a streaming, fixed-header
central-directory admission pass. It accepts the canonical single-disk layout produced by
Scrumboy's Go ZIP writer: the declared directory offset and size must identify the physical
directory exactly; classic and ZIP64 counts, sizes, offsets and disk fields must agree; the fixed
ZIP64 end record and locator must be adjacent; and the classic end record plus its declared comment
must terminate the file. This removes archive/zip's compatibility fallback to an alternate raw
directory offset before it can allocate entry metadata. The pass also rejects declared or actual
counts above 500,000 and directories larger than 64 MiB. Go's standard library remains authoritative
for entry parsing, decompression and CRC checks; this admission pass is not a second ZIP parser. The
500,000-entry ceiling is retained for bounded aggregate exports (including the 100,000 attachment
instance ceiling); Scrumboy's fixed archive names, timestamp metadata and worst-case ZIP64 offsets
consume less than 56 MiB of central-directory data at that count.
Project-scoped backups are normally far smaller, and oversized aggregate exports fail explicitly.

`BenchmarkOpenArchiveEntryMetadata` isolates admission and Go ZIP-reader metadata allocations; its
entries intentionally fail later Scrumboy manifest validation. `BenchmarkValidateScrumboyArchive`
instead measures successful manifest validation and exact-byte/SHA-256 streaming for both the
100,000-attachment aggregate bound and a 1 GiB default-budget project. Neither benchmark runs in the
ordinary test suite. On TITAN, run two concurrent copies through:

`pwsh -File scripts/qualify-backup-resources.ps1 -Workload All -ConcurrentSlots 2 -TargetHostMemoryMiB 4096 -ReservedMemoryMiB 2048`

The wrapper compiles the package test binary once, reports each workload's elapsed time, samples the
combined working set, and records the conservative sum of both processes' individual peak working
sets. It fails if either process fails or the conservative value exceeds the modeled 2 GiB process
budget left on a modest 4 GiB host after reserving 2 GiB for the OS, database and web process. The
Go benchmark `ns/op` and allocation columns exclude fixture construction; the wrapper's wall time and
process peaks conservatively include construction as well as validation. The benchmark archives also
require roughly 2 GiB of temporary disk when both default-budget workloads run. Release qualification
must record these modeled-host results rather than judging success from TITAN's available RAM. Any
archive-ceiling change requires the resulting measurements; the current ceilings are not changed
merely to fit a qualification host.

TITAN release qualification on 2026-12-03 passed all three workloads with two concurrent slots,
`TargetHostMemoryMiB=4096`, and `ReservedMemoryMiB=2048`. The conservative peak combined working sets
were 549.45 MiB for Metadata, 620.97 MiB for Aggregate, and 52.75 MiB for DefaultBudget. All six worker
processes exited successfully, and every measured peak remained below the modeled 2,048 MiB process
budget.

The historical A–E runtime and disabled-master-switch footprint method and Windows results are recorded
in [attachment-footprint-qualification.md](attachment-footprint-qualification.md). Those measurements
do not replace the archive resource workloads above. The uniqueness phase changes manifest
validation and the successful aggregate/default-budget fixture payloads, so rerun the two-slot
resource harness on the final candidate before release.

Real-browser acceptance on 2026-12-03 used installed Google Chrome 158.0.8127.89 and the isolated
`attachment-admission.playwright.ts` harness. All nine cases passed: restricted and unrestricted
admission, native picker constraints and localized guidance, forced exact-byte protected downloads,
service-worker bypass, restricted restart persistence, `.sbz` copy restoration and link remapping,
missing/malformed capability behavior, cached-PWA master-switch disable/re-enable, and password-login
download continuation. The harness used clean child environments and disposable database/blob roots.
The 3,479-test Vitest run is separate simulated-DOM/module evidence and is not described as real-browser
coverage. Focused Go regressions separately cover OIDC attachment return preservation and password/2FA
completion paths.

Manifest generation is staged to a bounded temporary file and serialized one project at a time, so
aggregate export does not allocate a second complete manifest. Before materialization, export also
enforces configured project/story import-work ceilings and a conservative raw large-field allowance;
the final 64 MiB serialized ceiling remains authoritative.
