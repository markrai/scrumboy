# Attachment footprint qualification

This qualification compares the attachment feature against historical and current baselines without
switching, resetting or stashing the active checkout. `scripts/qualify-attachment-footprint.ps1` creates
temporary detached worktrees only for committed historical revisions, builds all binaries with the same
Go toolchain and `-trimpath`, and runs every instance with a clean child environment, disposable SQLite
database and disposable blob roots. Expanded-admission and current dirty sources must be supplied as
filtered snapshots that do not contain `.git`, `.tmp`, application data or `node_modules`.

## Comparison points

| Point | Source | Meaning |
| --- | --- | --- |
| A | `d36b5393c78d7f82ec03048da34fb2aad55ace85` | Last revision before project attachments |
| B | `91f548e2cdea6123d58317403d51aba028be584e` | Completed attachment foundation before expanded admission |
| C | Base `406f743524b81a9f75fd848ac279bb095f601ed8`, dirty pre-master snapshot | Expanded admission before the master switch |
| D | Same base, current Phase 6 snapshot, `SCRUMBOY_ATTACHMENTS_ENABLED=true` | Master-switch build enabled |
| E | Same binary and snapshot as D, `SCRUMBOY_ATTACHMENTS_ENABLED=false` | Master-switch build disabled |

The 2026-12-03 C snapshot contained 4,371 files. Its source manifest SHA-256 was
`7557A2F936A313855CDB1C02C7807DC3D04B00B3F2A50357DB259C1D2426DAEA`; the binary diff SHA-256 against
the base revision was `9227B6C5A52A82460ED98F30A9AC2483EBB39602C4869C5132F2CCD27F301DD7`. The D/E snapshot contained
4,372 files and had source manifest SHA-256
`65F9E29B722B67226F921C1DCB9BC6D4B0517CE096218953BDADE9B1A6264F62`. These hashes identify the exact
inputs used for the recorded comparison; later documentation-only edits do not change the measured
binary.

## Windows method and results

The run used Windows NT 10.0.26300.0, 24 logical processors and Go 1.26.11 windows/amd64. Each point
used five cold starts with a fresh database, five warm starts against the migrated database, a
deterministic durable project with 24 stories, 30 warmed board reads, 30 warmed single-story reads,
a recursive initial frontend module-graph fetch, and a repeated conditional fetch. After 30 seconds of
warmup, process metrics were sampled once per second for 660 seconds. That duration covers the
one-minute asset reconciliation and ten-minute combined asset/attachment orphan sweep. CPU is reported
as a percentage of one logical core, not as a percentage divided by processor count.

The exact command was:

```powershell
pwsh -NoProfile -File scripts/qualify-attachment-footprint.ps1 `
  -ExpandedAdmissionSnapshot .tmp/phase6-baseline-C `
  -CurrentSnapshot .tmp/phase6-current-DE `
  -OutputDirectory .tmp/attachment-footprint-final `
  -StartupIterations 5 -LatencyIterations 30 `
  -IdleWarmupSeconds 30 -IdleObservationSeconds 660 `
  -SampleIntervalMilliseconds 1000
```

Values are median / p95 unless stated otherwise.

| Point | Binary MiB | Cold start ms | Warm start ms | Steady working set MiB | Steady private MiB | Threads | Handles | Board ms | Story ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 44.02 | 518.045 / 545.600 | 504.772 / 509.172 | 32.121 / 34.695 | 59.359 / 62.129 | 16 / 18 | 214 / 214 | 1.939 / 2.335 | 2.011 / 2.906 |
| B | 44.67 | 506.762 / 514.792 | 514.294 / 518.586 | 32.766 / 35.254 | 60.066 / 62.793 | 16 / 18 | 218 / 218 | 2.188 / 2.507 | 2.037 / 2.976 |
| C | 44.69 | 505.879 / 515.205 | 506.645 / 512.801 | 32.906 / 35.262 | 60.473 / 63.066 | 16 / 17 | 217 / 217 | 2.055 / 2.506 | 2.754 / 4.475 |
| D | 44.70 | 507.070 / 515.897 | 508.064 / 513.682 | 32.883 / 35.445 | 60.414 / 63.539 | 15 / 16 | 206 / 206 | 1.899 / 2.367 | 1.970 / 3.408 |
| E | 44.70 | 505.628 / 506.505 | 509.952 / 512.693 | 32.508 / 34.762 | 59.590 / 61.992 | 15 / 16 | 210 / 210 | 1.875 / 2.380 | 2.636 / 3.780 |

The D and E binaries are byte-for-byte the same size. D minus E was +1.442 ms cold-start median,
-1.888 ms warm-start median, +0.375 MiB working-set median, +0.824 MiB private-memory median, zero
median threads, -4 median handles, +0.024 ms board median and -0.666 ms story median. Direction changes
across metrics and the small magnitudes indicate ordinary run noise rather than a systematic disabled-mode
cost. The attachment foundation added 678,400 binary bytes from A to B; expanded admission added 23,552
bytes from B to C; the master-switch integration added 9,216 bytes from C to D/E.

Idle CPU median, p95 and maximum were all below the one-second Windows process-time measurement
resolution for every point, including the reconcile and orphan-sweep windows. Process I/O counters
reported zero idle reads, writes and operations for all five points. Reconcile-window working-set p95s
were 34.695, 35.254, 35.239, 35.445 and 34.762 MiB for A through E; orphan-sweep-window p95s were
32.074, 32.438, 32.914, 32.785 and 32.504 MiB. Retaining the recovery janitor while interactive
attachments are disabled did not produce observable idle CPU or disk activity on an empty blob root.

The initial resource graph contained 218 resources / 3,107,317 bytes for A, 219 / 3,133,019 for B,
and 219 / 3,089,205 for C, D and E. The embedded server returned no ETag or Last-Modified validators for
these resources, so the repeated warm conditional fetch transferred the same body bytes and produced
zero `304` responses. Real-browser service-worker caching is qualified separately; this HTTP result
must not be described as a browser-cache hit. Go heap and goroutine counts were not obtainable without
adding a production diagnostic surface, so none was added.

Raw evidence is written as `results.json`, `summary.csv`, `samples.csv` and per-process logs under the
selected output directory. The script rejects snapshots containing `internal/httpapi/web/node_modules`:
the broad embedded-web pattern would otherwise measure local development dependencies rather than a
production source tree.

## Linux follow-up on VEGA

Use an otherwise idle amd64 VEGA host with Go 1.26.11 and the same C and D/E source snapshots. Do not
reuse a live application data directory. The Windows script uses `GetProcessIoCounters`, so reproduce
its workload and sampling on Linux rather than treating the PowerShell results as cross-platform.

1. Create disposable sources and binaries without changing the active checkout:

   ```bash
   export QUAL_ROOT="$(mktemp -d /tmp/scrumboy-attachment-footprint.XXXXXX)"
   git worktree add --detach "$QUAL_ROOT/A" d36b5393c78d7f82ec03048da34fb2aad55ace85
   git worktree add --detach "$QUAL_ROOT/B" 91f548e2cdea6123d58317403d51aba028be584e
   mkdir -p "$QUAL_ROOT/bin"
   (cd "$QUAL_ROOT/A" && go build -trimpath -o "$QUAL_ROOT/bin/A" ./cmd/scrumboy)
   (cd "$QUAL_ROOT/B" && go build -trimpath -o "$QUAL_ROOT/bin/B" ./cmd/scrumboy)
   (cd /path/to/frozen-C && go build -trimpath -o "$QUAL_ROOT/bin/C" ./cmd/scrumboy)
   (cd /path/to/frozen-DE && go build -trimpath -o "$QUAL_ROOT/bin/current" ./cmd/scrumboy)
   git worktree remove --force "$QUAL_ROOT/A"
   git worktree remove --force "$QUAL_ROOT/B"
   ```

2. For A, B, C, D and E in sequence, use a unique loopback port and data directory. Start with
   `env -i`, retaining only `PATH`, `HOME`, `TMPDIR`, `LANG=C`, `TZ=UTC`, and set
   `SCRUMBOY_MODE=full`, `SCRUMBOY_MARKDOWN_NOTES_ENABLED=1`,
   `SCRUMBOY_INLINE_IMAGES_ENABLED=0`, `DATA_DIR`, `SQLITE_PATH`, `BIND_ADDR`, and nonexistent TLS
   certificate/key paths. Set `SCRUMBOY_ATTACHMENTS_ENABLED=true` for A-D and `false` for E. A-C ignore
   the unknown variable. Leave `SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES=false` throughout.

3. Repeat five fresh-database startups and five restarts, timing readiness at `/api/auth/status`.
   Bootstrap the same fixed user, create one durable project and 24 deterministic stories. Warm with
   five reads, then time 30 `GET /api/board/{slug}` and 30
   `GET /api/board/{slug}/todos/1` requests. Fetch `/`, every local `src`/`href`, and the recursive JS
   import graph once cold and once with any returned validators.

4. After 30 seconds of warmup, sample for 660 seconds at one-second intervals. Derive one-core CPU from
   successive `/proc/{pid}/stat` `utime+stime` deltas and `getconf CLK_TCK`; read `VmRSS` and
   `RssAnon` from `/proc/{pid}/status`; count `/proc/{pid}/task` and `/proc/{pid}/fd`; and record deltas
   from `/proc/{pid}/io`. Report median and p95 for the complete run, steady state excluding process
   uptime 50–80 and 580–630 seconds, the reconcile window at 50–80 seconds, and the orphan-sweep
   window at 580–630 seconds. Preserve raw samples and calculate D/E deltas before deleting the
   disposable root.

## Linux results recorded 2026-12-04

The completed VEGA run compared only D/E on the same binary from commit
`50821311f689a05d44f07ac5821330926aae6c2e`. Historical A-C Linux rebuilds and frontend
transfer measurements were not repeated. The isolated checkout was under a RAM-backed
temporary directory, with clean child environments, separate databases and loopback ports.
Each configuration used five fresh starts, five warm restarts, 30 warmed board and story
reads, and 660 one-second idle observations after the warmup. D used restricted admission;
E disabled interactive attachments. The harness verified the capability endpoint accordingly.

Binary size: 47,217,680 bytes in both modes. SHA-256:
`6bd455f41f3600f68d648e4bc069be82e142a9ace2230496c5ff4a8962bb9607`.

| Metric | D enabled | E disabled |
| --- | ---: | ---: |
| Cold startup ms | 162.6529 / 175.0113 | 174.6974 / 226.2805 |
| Warm startup ms | 59.4193 / 60.8572 | 60.5052 / 73.9336 |
| Board read ms | 2.4269 / 5.6646 | 5.2796 / 6.2963 |
| Story read ms | 1.7300 / 4.2621 | 4.1099 / 4.2084 |
| Steady RSS MiB | 30.9453 / 32.6133 | 30.8242 / 32.5195 |
| Steady anonymous MiB | 10.3633 / 12.0312 | 10.4297 / 12.1250 |
| Steady one-core CPU % | 0 / 0 | 0 / 0 |
| Steady threads | 11 / 11 | 12 / 12 |
| Steady file descriptors | 10 / 10 | 10 / 10 |
| Idle read/write bytes | 0 / 0 | 0 / 0 |

Values are median / p95 except cumulative I/O. Each steady window contained 580 samples;
the reconcile and orphan-sweep windows contained 30 and 50 samples respectively. Reconcile
RSS p95 was 32.6133 / 32.5195 MiB (D/E), and orphan-sweep RSS p95 was 30.9453 / 30.6367 MiB.
CPU median and p95 were zero in both windows for both configurations; this is a sampling
resolution result, not proof of zero work.

The enabled-minus-disabled median RSS was +0.1211 MiB (about 124 KiB), consistent with
negligible observed empty-repository idle overhead. Sequential measurements on a shared
host cannot establish a causal latency improvement. Linux RSS/anonymous memory is not
equivalent to Windows working set/private memory. RAM-backed storage and empty blob
roots do not establish physical disk throughput or populated-repository sweep performance.
The evidence directory reported by the harness was
`/tmp/scrumboy-qualification.HDhiYV/results/linux-footprint-ltc0b052`; preservation outside
tmpfs is an operator responsibility.

These are pre-uniqueness measurements, not measurements of the final 3.46.0 candidate.
The two new unique indexes do not change the interactive master-switch model.

## Known non-blocking defect

Copy restoration of a project whose slug is already at the maximum length can append `-imported` and
produce a slug longer than the normal project-slug limit. This pre-existing copy-name defect is recorded
for follow-up and was not changed as part of the attachment master switch. The attachment copy tests use
ordinary valid slugs and continue to verify attachment identity regeneration, exact bytes and Markdown
link remapping.
