# Scrumboy 3.46.0 attachment release qualification

## Evidence already collected

These are historical results for the attachment implementation before per-project
uniqueness was added. They must not be represented as a pass for the final candidate.

| Gate | Result and scope |
| --- | --- |
| TITAN ordinary Go suite | Reported PASS, 24m17.8s, admission/master-switch integration through `5082131` |
| TITAN Go vet | Reported PASS on the same working tree |
| TITAN frontend | Reported PASS, 227 files and 3,479 tests with four workers |
| TITAN browser | Reported PASS, nine attachment Chromium cases; later layout/conflict assertions not covered |
| TITAN backup resource harness | Reported PASS, two slots, modeled 2 GiB process budget; Metadata 549.45 MiB, Aggregate 620.97 MiB, DefaultBudget 52.75 MiB |
| VEGA exhaustive race suite | TIMEOUT, 90 minutes; not a race-detection pass |
| VEGA targeted race suite | PASS at `5082131`: HTTP 187.520s, store 128.995s, validation 1.543s, backup archive 1.044s; no reported races |
| VEGA race completion | PASS at `5082131`: blobstore three tests, application attachment six tests |
| Windows/Linux footprint | Historical measurements recorded in [attachment-footprint-qualification.md](attachment-footprint-qualification.md) |

The Windows resource run and footprint comparison predate uniqueness. The Linux comparison
also predates the UI correction. No new footprint run is required absent a measured regression,
but the manifest-validation resource workload must be rerun because its fixtures and checks changed.

## Uniqueness and UI correction CI

GitHub Actions CI [47442483948](https://github.com/markrai/scrumboy/actions/runs/47442483948)
reported PASS for commit `764e4e94422492e7b49767d24949ed1ec435d91d`: all seven jobs completed
successfully, including ordinary Go tests, vet, targeted race, frontend build/parity and browser
acceptance. This predates the compact repository/search redesign and does not qualify that redesign.

## Candidate release gates

Run against the exact final PR #392 head, with disposable data and a freshly rebuilt server.
Record commit, environment, results and failures. Do not accept an older running executable or
the base feature branch as evidence of duplicate rejection.

- [ ] Focused attachment, migration, archive, HTTP and store regressions.
- [ ] Complete ordinary Go suite and Go vet.
- [ ] Focused race tests for uniqueness and the new migration/HTTP/archive paths.
- [ ] Frontend suite, all 24 locale catalogs, production build and generated-file parity.
- [ ] Attachment Playwright acceptance with duplicate errors, lazy tab activation, server query
  parameters, scroll pagination, single selection toolbar, timestamp tooltip, copy details and
  responsive desktop/mobile layout.
- [ ] Two-slot backup resource qualification with unique fixture payloads.
- [ ] Manual desktop/mobile acceptance: repeat upload, same bytes under another name, same
  normalized name with different bytes, conflicting rename, case-only rename, same file in
  another project, UUID stability, copy/insert/download, and enabled/disabled modes.
- [ ] Live OIDC download continuation (existing automated coverage does not prove a live provider works).
- [ ] Release review and merge of PR #392 into the attachment feature branch, then the ordinary
  release PR into main. No release tag or publication until the release gate is accepted.

### TITAN

From the repository root, use the installed Go toolchain and dependencies.

```powershell
go test ./internal/migrate ./internal/store ./internal/httpapi ./internal/backuparchive -run 'Test.*(Attachment|Migration103)|TestEveryEmittedReasonHasEnglishMessage' -count=1 -timeout=30m
go test ./... -count=1 -timeout=30m
go vet ./...
pwsh -NoProfile -File scripts/qualify-backup-resources.ps1 -Workload All -ConcurrentSlots 2 -TargetHostMemoryMiB 4096 -ReservedMemoryMiB 2048
```

Use sufficient temporary disk space for the two archive workloads. From `internal/httpapi/web`:

```powershell
npm test -- --maxWorkers=4
npm run build
npm run test:attachments
git diff --exit-code -- dist vendor
```

### VEGA (isolated source checkout, never a live deployment)

```bash
CGO_ENABLED=1 go test -race -v -p 2 ./internal/migrate ./internal/store ./internal/httpapi ./internal/backuparchive -run 'Test.*(AttachmentUniqueness|ConcurrentDuplicateUploads|DuplicateUploads|Migration103|DuplicateAttachment|AttachmentSearch)' -count=1 -timeout=30m
```

Do not repeat the exhaustive race suite merely to replace its timeout label.
The version metadata for this candidate is 3.46.0; it is not a published release.
