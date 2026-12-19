# Persistent catalogue index

## State and boundaries

- The index path is opt-in with `CATALOG_INDEX_ENABLED=1`. Keep it unset until a complete snapshot has been imported and accepted.
- Neon connection: `CATALOG_DATABASE_URL` (preferred), with Vercel Neon integration fallbacks `CATALOG_POSTGRES_URL_NON_POOLING` and `CATALOG_POSTGRES_URL`; server-only. Local configuration belongs in ignored `.env.catalog.local`. Never copy it into a browser bundle, log or commit.
- Only public film metadata is stored. Video streams, login credentials, playback history and user collections are not stored here.
- Detail, related films, playback-source lookup and Turnstile retain their existing endpoints and protections.
- Exact totals describe the published, policy-filtered OpenStream catalogue, not every record held by TMDB and not guaranteed playable sources.

## Import and acceptance

```sh
npm run catalog:migrate
npm run catalog:sync -- batches=1 requests=40
npm run catalog:status
```

Each invocation resumes the single draft, with a bounded request and wall-time budget. Each batch allows at most 200 upstream requests. At most four requests execute together. Live database jobs use four starts per second. Only the detached local rebuild may start up to eight per second, slowing on timeouts, server errors or rate limits; it still uses a single writer. Transient failures retain progress and retry at most three consecutive times with backoff (at least 60 seconds for 429); persistent failures stop explicitly. No user request starts an import.

For initial maintenance imports, `batches=10000 requests=200 minutes=360` allows at most six hours and stops earlier if complete or on error. The ignored `.catalog-sync-status.local` records progress without secrets. The process does not publish or deploy automatically. Normal invocations still default to a single batch. Do not run competing import processes.

The initial import scans movie and TV releases from 1990 to the current date, matching the Explore year options. Windows above TMDB's 500-page cap split into smaller non-overlapping date ranges. A single-day overflow fails explicitly. This initial operation is substantial; do not represent a partial import as a complete catalogue. Country information is obtained from film metadata, not inferred from title language. Regional Chinese names are checked before exclusion.

To narrow an older draft, first stop its worker, then run `node scripts/catalog-index.mjs narrow revision=1 from=1990` and resume sync. This CAS-protected operation preserves imported rows and scan progress; it refuses to change coverage if stored rows fall outside the new range. It does not delete data. A terminated batch can be replayed safely from its last checkpoint. Publishing still requires every in-range window to be complete.

Publishing is explicit:

```sh
npm run catalog:publish -- revision=REVISION_ID
```

Publishing requires complete queues, nonempty contents and full year coverage. Validate year 2005 and 2006 independently, film/TV/documentary and country filters, rating thresholds, first/middle/final pages, no duplicate IDs, and actual database query latency before enabling the flag in Vercel. Local PostgreSQL-engine fixture tests are not a substitute for Neon acceptance.

Readers see only `ready` snapshots. A browser pins its snapshot for pagination. Cached queries share canonical filter keys rather than random visitor IDs. Counts and rows execute in one SQL statement against the same revision. Unknown or unavailable snapshots return an error rather than zero results.

## Refresh, quotas and rollback

The first full import still requires explicit publication. Legacy daily updates use `npm run catalog:refresh -- batches=10000 requests=200 minutes=120`. They clone the last ready snapshot, consume TMDB movie/TV changes plus newly released titles, and revisit one thirtieth of existing records to refresh ratings/popularity even when absent from the change feed. Detail responses include translations, so previously excluded titles can enter once their Chinese title or score changes. Removed and newly disqualified entries disappear only in the new snapshot. Readers and the previous snapshot are never modified. The current UTC day remains open; fully processed days form the next watermark. A gap over the upstream 14-day change window stops explicitly instead of silently omitting updates.

`.github/workflows/catalog-refresh.yml` schedules the bounded job daily on the public repository's GitHub-hosted runner, not inside a long-lived Vercel request. It requires repository variable `CATALOG_REFRESH_ENABLED=1` and server-only Actions secrets `CATALOG_DATABASE_URL` and `TMDB_READ_ACCESS_TOKEN`. No pull-request trigger can access these secrets. The production UI/API remains on Vercel. Keep this switch off until the initial snapshot and a real workflow run have been accepted. A budget-exhausted run retains its draft and fails visibly; the next run resumes it. Only a complete refresh publishes automatically. A manual workflow dispatch can recover without waiting for the next schedule. Do not claim the schedule is operational merely because the workflow exists.

The worker stops at 350 MiB database size, below the provisioned free 0.5 GB allowance. Snapshot creation also checks space before copying, using observed database growth plus headroom. These guards do not guarantee all provider resource limits. Monitor compute usage and workflow runtime separately. Daily refreshes retain the latest two published snapshots (active plus one rollback generation), any running draft's base, and do not remove a snapshot younger than two hours. This protects pinned pagination sessions, but three full copies no longer fit the measured production budget. Do not raise the guard to force a refresh. No daily full rescan is scheduled.

Rollback: remove `CATALOG_INDEX_ENABLED` and redeploy to use the existing catalogue path; disable `CATALOG_REFRESH_ENABLED` to stop scheduled writes. Do not delete the database. The current snapshot and one previous complete snapshot remain available; active page pins remain valid for their two-hour lifetime.

## Checks

```sh
npm run test:catalog-index
node --test scripts/test-tmdb-catalog.mjs scripts/test-filtered-catalog.mjs
npm run quality:new-ui
```

SQL tests use PGlite (the PostgreSQL engine) with disposable in-memory fixtures, not a mock SQL parser. They cover exact counts, final pages, stable snapshots, concurrent writer compare-and-swap, SQL parameter validation, cache coalescing, partial-import rejection and upstream failure recovery.


## Detached recovery and cutover gates

Use Node 22 with development dependencies for the detached work. `node scripts/catalog-index.mjs stage batches=10000 requests=200 minutes=360` builds or resumes the full 1990–today scan in the private, ignored `.catalog-stage.local` directory. It reads TMDB only. The status file is `.catalog-stage-status.local`. Run a single worker; after an unclean shutdown verify its recorded PID is gone before removing a stale lock. A bounded stop is resumable. Detached runs allow up to 1,080 minutes at the detached rate; transient upstream failures use at most eight spaced retries (up to 30 minutes between attempts; respect any longer Retry-After). Hard validation or authorization failures stop. At completion, the worker verifies the private draft and records its digest and measured size as `verified-unpublished`. It does not run an import or change the live read flag. Never move the watermark past days that were not scanned. On macOS, run a long detached rebuild in a one-shot user job, not a chat-bound shell: single writer, no KeepAlive, no scheduled triggers, no saved login item, and no tokens in arguments or logs. A status file saying “running” is not proof of liveness: corroborate its PID, lock and advancing database checkpoints before resuming. Reclaim any inactive job registration after verification. The hourly chat check is independent of the worker's speed.

`verify-stage` rejects incomplete or stale queues and checks every movie/TV year. `import-stage` is an explicitly separate operation: it checks space for the existing and new catalogues plus headroom **before** initializing the private `catalog_v2` schema in the same database. Transfer checkpoints are atomic and retryable; counts and per-year field digests must match before the target revision becomes ready. Target rows are not read by the application until cutover. An estimate is a guard, not permission to prune either old generation. If it does not fit, stop and obtain a separate maintenance decision.

To rehearse a rollback, pass an absolute destination and the two published revision IDs to `node scripts/check-catalog-archive.mjs` (local configuration path via `CATALOG_CONFIG_FILE`). It reads only the two catalogue tables and their sequence from Neon, reconstructs both revisions in an isolated PostgreSQL 18 container and reopens a standard custom-format dump in a second empty database. It compares all rows, revision metadata, sequence, schema/index/constraint contracts and pinned pages with the source. The file becomes available only after this comparison. An existing archive is re-verified, never overwritten. No user tables are copied. Retain the archive independently of the worktree.

Once a **real** complete shadow revision, rollback capacity, filter parity and timings have been accepted, opt into `CATALOG_INTERVAL_ENABLED=1` in the application. Keep the legacy scheduled writer paused (`CATALOG_REFRESH_ENABLED=0`): it calls `refresh`, not `refresh-next`. Run `node scripts/catalog-index.mjs refresh-next batches=10000 requests=200 minutes=120` from a single authorized Node 22 worker with the catalogue and TMDB credentials. The v2 writer resumes changed rows, not a clone of the entire revision. New entries have revision IDs in a disjoint range; existing legacy page pins stay in the legacy schema. Pruning keeps the two latest snapshots and recent readers, including the base of a running draft. A rollback of the read flag restores the legacy source while it still exists. A read-flag rollback does not stop a running writer. Verify the published coverage separately from worker exit status.

The public homepage uses a separately cached daily TMDB selection (UTC); it is not a freshness signal for the full Explore index. Returning to the homepage requests the current edition; a tab left open does not poll or replace its ribbon. During an upstream outage an earlier shelf or the published catalogue may be displayed temporarily, never recorded as a fresh daily selection.

### Same-database rehearsal (2026-12-10; not a production cutover)

Using the verified revisions 11/12 archive in an isolated PostgreSQL 18 database, revision 12 provided a 150,305-row **size proxy**, not a new catalogue. A compact copy retaining its primary key and revision metadata occupied 71.0 MiB before rebuilding secondary indexes. Its digest matched before and after a transactional table swap in the disposable database. With the indexed rollback and a v2 candidate of that scale, the local database occupied 209.8 MiB; reads switched back to revision 12 returned the same sampled pages. Revision 11 remained recoverable from the archive. The real rebuilt candidate can differ.

At the time of the rehearsal the live database occupied 324.5 MiB (25.5 MiB to the application guard). Direct side-by-side import was rejected in the capacity calculation. Rebuilding nonunique catalogue indexes and retaining only revision 12 online is a potential **separately approved** maintenance operation, not part of the stage command. In the modeled transition, reclaiming 95.1 MiB of derived indexes before making the compact rollback copy yields a 331.7 MiB projected peak including the 30% copy margin and 10 MiB reserve. Do not count a DELETE as reclaimed storage. Validate actual freed space, provider storage/WAL limits, DDL locks, dependencies, grants, row policies, sequence state, query performance without the secondary indexes, and actual staged size before proposing any live swap. Recheck and retain the verified archive and compare full row digests. Abort if any precondition changes. No production objects were altered in the rehearsal.

### v2 bounded worker on Vercel

Use one writer only. The interval index does not require an always-on host. For a single bounded invocation run `node scripts/catalog-index.mjs refresh-slice day=YYYY-MM-DD` with the UTC invocation date. It covers completed days only. Keep the same date for continuations across midnight. Exit 2 with `next` means more work (including a separate pre-publication validation step); exit 0 is terminal. Exit 1 means inspect the failure. Never run the CLI alongside a deployed writer.

For Vercel Hobby with Fluid Compute, use one [daily producer](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) and a [durable queue](https://vercel.com/docs/queues/sdk), not one long cron function or a chain of public HTTP calls. `server/catalog-vercel.mjs` binds the Node handlers in `server/catalog-queue.mjs` to the queue client in iad1. Preview deployments do not accept deliveries.

The only catalogue schedule is `15 1 * * *` in `vercel.json`. On Hobby the production trigger can arrive anywhere in the 01:00–01:59 UTC hour. It targets the previous complete UTC date. The trigger time is not a publication deadline: Explore keeps serving its current snapshot until validation and publication finish. A reader already paging through a pinned revision can keep that revision.

- Activation prerequisites: check there is no current writer, validate a restorable revision, write access to the interval schema, upstream access and the compute, queue and database quotas. Keep legacy Actions disabled. Configure a random production-only `CRON_SECRET` of at least 32 characters and both index flags; do not put credentials in messages or logs.
- `GET /api/catalog/refresh` requires production bearer authentication. `api/catalog/refresh-worker.mjs` consumes `queue/v2beta` topic `catalog-delta-v2` with concurrency one and a 300 s function limit. First test a single authenticated delivery **without a schedule**. A 202 only means enqueued. Follow `catalog-enqueued`, `catalog-slice` and `catalog-retry` through publication. Inspect the published date, test redelivery, then check the previous page pin. Enable only one daily trigger after acceptance.
- Each signed part has a stable deduplication key for 24 hours. The worker durably hands off to the next part before acknowledging, and retries transient failures with bounded backoff, including Retry-After. Its database lease expires after 330 s. A validation error, capacity stop or a missed 14-day window leaves the ready version in place; check `catalog-delivery-stopped` and the database watermark, not the producer's status code. Verify two consecutive completed UTC days before treating scheduled refresh as healthy.
- To stop future runs, disable the producer first (remove the catalogue cron entry and deploy, or pause it in Vercel). Check the effective production definitions after a rollback. Drain or suspend pending callbacks before switching writers or rotating the secret. Do not delete the draft. When the lease has expired and no consumer is active, a one-off `refresh-slice` can resume it.

### Alternative: single-host worker and independent health check

Use exactly one approved Node 22 host if choosing this alternative. Run as an unprivileged service account from the pinned release directory. Inject catalogue credentials and the TMDB token from the host secret store; the observer only needs catalogue read access. Keep private state outside the checkout. On Linux, the scheduler commands are:

- Daily 01:15 UTC, persistent on boot, hard deadline 130 minutes:
  `flock -n /var/lib/openstream/refresh.lock timeout -k 30s 130m node scripts/catalog-index.mjs refresh-next batches=10000 requests=200 minutes=120`
- Independent of the writer, every 15 minutes:
  `flock -n /var/lib/openstream/observer.lock node scripts/catalog-health.mjs`

Set CATALOG_STATUS_PATH to the same absolute job-state path for both tasks, and CATALOG_HEALTH_PATH to a separate private file for the observer. Monitor nonzero worker exits even before a checkpoint is created. The health command emits one JSON event per incident and one on recovery; persist stdout in a reliable host notification queue. Exit 1 means unhealthy, not necessarily a new incident. Exit 2 means observer state is inaccessible. Alert separately on missing observer runs. Check delivery before enabling the schedule; these commands do not install timers or send messages by themselves.

On failure leave the last ready revision in service. Retry the same bounded command only after the previous worker exits. Never start the legacy copier or rebuild automatically. A 409, a missed change window or a 507 requires operator review. Stop the writer before rollback. After cache expiry compare the public discover response (revision, coverage.through, first/middle/last page and a year filter) against the new ready pin. Retain evidence across two real UTC transitions, separately from isolated test runs.
