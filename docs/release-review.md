# Release review, 22 December 2026

Security, production readiness and performance review of `main` at `a583ddc` plus the uncommitted fixes described here.
Everything ran against local source and a throwaway local PostgreSQL 16. No live system, paid AI call, Docker stack, RabbitMQ or
real mailbox was used.

## Before you deploy

1. **Migration 0018 cannot be undone.** It removes password hashes from old audit rows. Take a backup first. That backup, and any
   older backup or audit export, still contains the hashes.
2. **Change the passwords of accounts created or edited in Settings before this release.** Their bcrypt hashes were readable by
   anyone with `history.view`, and the chat tool `list_audit_history` could send them to the AI provider.
3. Migration 0019 adds eight indexes. It took 6 seconds with 0018 on 200,000 audit rows. Writes to those tables wait meanwhile.
4. Everyone must log in again once, because old login tokens have no password stamp.
5. New passwords need at least 10 characters and at most 72 bytes. Existing passwords keep working.
6. `/docs` and `/openapi.json` now answer only when `APP_MODE=demo`.

## Fixed

Each fix marked T has a regression test; those in `test_release_hardening.py` from the first round were also run on the original
code and failed there.

| Severity | Problem | Fix |
|---|---|---|
| High | Password hashes stored in the audit log, its CSV export and AI chat context (T) | Not recorded; 0018 cleans old rows |
| High | Anyone could fill the memory: request bodies without a limit, read before login, and a login limiter that never forgot (T) | 2 MB limit (21 MB for uploads), bounded limiter |
| High | Login limit bypassed by guessing in parallel (T) | Attempt counted before the check |
| High | `/orders/upload` accepted zip bombs and files that were not what their name said (T) | Content, name and size checks |
| High | One audit export used about 506 MB, enough to stop a 512 MB server (T) | Streamed |
| High | Planner returned no plan after its 30 s limit on a 30-day, 12-machine, 4-line case (T) | Short window first |
| Medium | A password change left old sessions valid (T) | Token carries a password stamp |
| Medium | A failed RabbitMQ setup left a half-open connection that looked healthy (T) | Published only after full setup |
| Medium | A bundle decision used stale proposals after a commit part-way (T) | Locked and read again |
| Medium | Database deadlocks were treated as permanent, so the task went to the dead-letter queue (T) | Retried |
| Medium | Login: 500 on long or null-byte passwords, timing revealed which emails exist, hashing blocked every other request (T for the 500) | Fixed in `auth.py` and `security.py` |
| Medium | On Render all users share the proxy address, so 20 wrong passwords locked everybody out | `--forwarded-allow-ips` in `start.sh` |
| Medium | Server accepted any new password; only the desktop checked (T) | Checked by the server |
| Low | 22 routes answered 500 to values such as null bytes, `Infinity` or huge numbers (T) | One shared 422 answer |
| Low | Events written in the same clock tick could be sent in the wrong order (T) | Strictly increasing times |
| Low | API description public in production (T), no `nosniff` header, Electron granted browser permissions by default | Closed |
| Low | `cross-spawn` (critical) and `tar` advisories in build tools | Lockfile updated; `tar` is still reported as high |

## Performance

Same laptop, same scripts, a year-sized database (5,106 orders, 200,000 audit rows, 200,000 agent messages). The laptop was in use,
so treat differences below about 1.3x as noise.

| Measured | Before | After | Factor |
|---|---|---|---|
| Audit export, extra peak memory | 506 MB | about 2 MB | about 250x |
| Audit export, first byte | 10.6 s | under 0.01 s | over 1000x |
| Audit export, whole file (runs varied) | 10.7 to 20.2 s | 3.3 to 8.2 s | 2.5x to 3x |
| Audit export, bytes sent | 44.6 MB | 9.6 MB | 4.7x |
| Planner, 30 days, 12 machines, 4 lines | 30 s, no plan | 0.75 s, proven best | at least 40x |
| Planner, 60 days, same work | 8.2 s | 0.94 s | 9x |
| 51 other GET routes added together | 3.7 s | 2.2 s | 1.6x |
| `/dashboard/ai-impact` | 161 ms | 18 ms | 8.7x |
| `/agents` | 162 ms | 28 ms | 5.7x |
| `/dashboard/kpis` | 333 ms, 42 queries | 74 ms, 14 queries | 4.5x |
| Orders list | 214 ms | 106 ms | 2x |
| Longest `/health` wait during 12 logins at once | 6.0 to 6.7 s | 0.6 to 0.7 s | about 10x |
| Desktop scripts and styles sent by the server | 1,569 KB | 489 KB | 3.2x |

Idle memory of the Python processes (resident / private):

| Setup | Before | After |
|---|---|---|
| Seven processes (default compose) | 861 / 1,742 MB | 718 / 568 MB |
| API plus one worker process (`docker compose up -d api workers`) | not available | 223 / 179 MB |
| Everything in one process (`EMBED_WORKERS=true`) | 183 / 500 MB | 116 / 93 MB |

**1000x overall is not reachable.** Going from the default seven processes to one process saves 7.4x resident memory. Python with
FastAPI, SQLAlchemy and pydantic needs about 90 to 115 MB per process before it does any work, so 1000x less than 861 MB would be
under 1 MB in total. Request time is mostly database queries and building objects, now tens of milliseconds.

The first plan in a fresh process takes 2 to 3 s longer than before, because OR-Tools now loads on first use. That process then grows
to about 170 MB. `OPENBLAS_NUM_THREADS=1` in the images keeps its private memory at 132 MB instead of 488 MB.

The `workers` service replaces the orchestrator and five agent services; never run both. One crash or one long task then affects all
agents, so the default stays seven services.

## Still blocks a live release

1. `render.yaml` runs `APP_MODE: demo` with `SEED_DEMO_ON_START: "true"` and keeps documents under `/tmp`, where a restart
   deletes them. A live service needs production mode, no seeding and a persistent disk.
2. The full stack was not started: Docker images, compose, real RabbitMQ and mail delivery are untested with these changes. The
   broker fix is tested with fakes only.
3. HTTPS is not part of compose. Setting `API_BIND_ADDRESS=0.0.0.0` without a TLS proxy sends passwords in clear text.
4. Backups stay on the same host. Off-site copies and a restore drill on the live host are missing.
5. The Windows installer's signing certificate, the real Gmail account and a physical PLC are unconfirmed.
6. Purchase-order senders are matched by the `From` header, which can be forged. Check `Authentication-Results` (SPF, DKIM, DMARC)
   before a known sender is trusted.
7. The proxy setting in `start.sh` is tested against uvicorn only. After deploying, check that the log shows real client addresses.

## Should follow

- Containers run as root. Existing volumes belong to root, so changing the user needs an ownership step on live volumes.
- Compose has no memory or CPU limits. Set them after measuring the real stack; a guess can kill a planning run.
- Images and GitHub Actions are pinned by tag, not digest.
- `electron-builder` and `electron-updater` advisories (6 moderate, 5 high) have no fix except a major downgrade or a later release.
- `GET /stock-movements` without a filter returns every row (391 ms, 2 MB).
- `?token=` on the WebSocket can put a login token in proxy logs. The desktop app does not use it.
- `alembic check` reports an old index name difference on `ix_machine_perf_machine_id`. It is harmless.

## Checks

- Backend: 703 passed, 23 skipped, 0 failed. Skipped tests need RabbitMQ, GreenMail, real data or paid AI calls.
- Desktop, clean install in a separate copy: typecheck passes, 279 of 279 tests pass. Under heavy load two floor tests can reach their
  5 s limit; they pass alone.
- The local `desktop/node_modules` is out of date (`electron-updater` is missing), so typecheck fails there until `npm ci` runs.
- 856 malformed requests over the API routes, except PLC, Google and demo reset: no 500 left after the final date fix, which has its
  own test.
- Every route except login and health checks refuses a request without a login.
- Read in full or in part: authentication, permissions, uploads, mail, proposals, WebSocket, Electron, configuration, backups. Not
  reviewed line by line: PLC adapter, floor layout, materials, the AI client and the chat worker. Desktop render cost was not measured.
