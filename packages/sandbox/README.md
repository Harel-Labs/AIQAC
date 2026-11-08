# @qarth/sandbox

Boots a target's database with logical decoding enabled, so capture has
something to read. Overlay only — the target's compose is never edited.

## What it owns

| Module           | Owns                                                                       |
| ---------------- | -------------------------------------------------------------------------- |
| `outcome.ts`     | The boot failure taxonomy, written before any boot                         |
| `workspace.ts`   | A disposable copy of the target                                            |
| `compose.ts`     | The resolution ladder, and finding the database in it                      |
| `overlay.ts`     | The overlay, and the `!override` that makes it work                        |
| `env.ts`         | `.env` synthesis from the target's own examples                            |
| `diagnostics.ts` | Reading `stderr`, classifying an `up` failure, redacting paths             |
| `docker.ts`      | The `docker` calls themselves — compose, and `run` for install/migrate     |
| `guard.ts`       | The corpus-mutation guard — see below                                      |
| `migrate.ts`     | Phase A: install/migrate/verify — see below                                |
| `replica.ts`     | REPLICA IDENTITY FULL, set after migrate and verified by query — see below |
| `boot.ts`        | The stage pipeline: sequencing, teardown, the taxonomy                     |
| `rate.ts`        | The boot-success rate; `infrastructure-lost` leaves the denominator        |
| `psql.ts`        | SQL on stdin, and which database inside the container it is asked of       |
| `slot.ts`        | One replication slot's lifecycle: create, peek, consume, drop on exit      |

Every module above has unit tests except the parts of `boot.ts`/`docker.ts`
that shell out to `docker compose`/`docker run` — those need a running daemon
and stay integration-only, exercised by `qarth boot`/`qarth migrate`
themselves rather than the unit suite. The guard's wiring into `boot()` is
covered without docker: a failure that never reaches `up` (no compose file
found) still runs the full pipeline and lets `boot.test.ts` assert the guard
fired. `migrate.ts`'s query comparisons (`checkCounts`) are unit-tested against
synthetic counts; the live `psql` wiring is not yet confirmed against a real
completed migration — see `e5-review-02.html`.

## Phase A: install, migrate, verify — three more stages inside the guard

`boot()` optionally takes `install`/`migrate` command strings and a `verify`
input (expected table/enum counts, and a migration-ledger table to check row
counts against files on disk). When present, they run as three more stages
between `health` and `guard` — inside the same try block, not wrapping it, so
the guard's unconditional post-pipeline check covers them for free. `@qarth/detect`
resolves what those commands should be; this package only executes them.

Install and migrate run **containerised** — `docker run` sharing the database
container's network namespace (`--network container:<id>`, so `localhost`
always reaches the database regardless of compose's network-naming), with the
workspace bind-mounted. `node_modules` written by install persists into
migrate because both share the same host directory. Every command runs behind
`corepack enable` first — a plain `node:X-bookworm` image ships npm only, and
formbricks' own `pnpm install` fails with `pnpm: not found` without it.

Two lessons paid for in real corpus failures, not anticipated in advance:
raw command stderr routinely contains absolute paths and URLs, both of which
can crash `writeArtifact` outright (a Windows-path check matching `https://`'s
own `s:`, and a legitimate container-internal path like `/root/.npm/_logs/...`
tripping the artifact-hygiene guard by design) — `redactPaths()` degrades the
latter to `<path>` before it becomes a stored `detail`, and a classifier must
drop `npm warn` lines before pattern-matching or a benign engine warning
shadows the real fatal error underneath it.

## `!override` is load-bearing, and was verified rather than assumed

Compose merges `ports` as a **keyed sequence**, so a plain overlay entry
appends:

```
base     "54320:5432"
overlay  "0:5432"
merged   BOTH — their fixed host binding survives and still collides
```

`ports: []` does not clear it either, which means the overlay in the technical
specification would not have done what it claimed. `!override` replaces the
sequence outright. The same applies to `command`, or a target that already sets
one would get ours appended rather than substituted.

## Two rules that come from being burned

**Never write into the target.** Booting writes an overlay, `.env`,
`node_modules`, migration state — and corpus clones are pinned read-only inputs
to a reproducible census. A run that writes into one has modified the thing it
was measuring, which happened three times before the CLI started refusing it.
So the workspace is a copy, and a crashed run can leave it dirty without
consequence.

The copy is trusted but not merely trusted: `boot()` snapshots the origin
before `createWorkspace` runs and re-reads it once the pipeline is done —
whether it succeeded or threw — via `guard.ts`. Any drift reports
`corpus-mutated` and overrides whatever the pipeline itself concluded, on the
theory that a mutated corpus makes every other field in the artifact suspect.
It compares raw `git status --porcelain` text rather than a collapsed `dirty`
boolean specifically so a transient git failure (a concurrent `gc`, a held
`index.lock`) can't be mistaken for an actual mutation and poison the dataset
with a false positive.

**Never read our own output as an input.** Generated compose carries an
`x-qarth-generated` marker and rung 1 skips anything bearing it. Without that,
run two detects run one's output and the boot-success rate climbs silently
across reruns.

## No assumed image

The corpus already disagrees: documenso runs `postgres:15`, formbricks runs
`pgvector/pgvector:pg18`. An overlay that assumed a base image would have worked
on the first target and failed on the second — the same overfitting that made
the Prisma adapter blind until a second repository arrived.

## Replica identity is set, then measured

Logical decoding sends a before-image only for tables whose replica identity is
`FULL`. Under the default an UPDATE decodes with just its new row and a DELETE
with just its key — measured on PG 14 with `test_decoding` — so capture could not
tell "unchanged" from "unseen". After `migrate` (and `verify`, when present) the
`replica-identity` stage sets `FULL` on every ordinary table in `public`, then
counts the ones that still are not. Anything but zero is `replica-identity-wrong`,
and an unreadable count is not zero.

The SQL travels through `sh -c`, so `assertShellSafeSql` refuses `$`, `"`,
backticks and backslashes: a dollar-quoted DO block would otherwise reach psql
with the shell's PID spliced into it. Known limit: tables a test suite creates at
runtime are not covered, so capture has to re-check when it starts.

## What it must not do

- **No editing the target's files.** Overlay beside, never in place.
- **No leaked replication slots.** Teardown is guaranteed, including on SIGINT,
  and runs `down -v` — a pinned slot can wedge a host's disk, and `tmpfs` bounds
  persistence across runs rather than growth within one.
- **No database name the shell could read as something else.** A slot belongs to
  one database, and a suite that provisions its own — formbricks clones one per
  run — is a different target from the compose default. The psql line stays a
  constant with a single identifier spliced in, and a name outside
  `[A-Za-z0-9_$-]` is refused rather than quoted around. Asking the wrong
  database is the quiet failure here: it answers with an empty catalog, not an
  error.
- **No free-text failures.** Every outcome is a taxonomy value, because
  free-text modes across thirty repositories do not aggregate and this enum is
  also the doctor's data model.
- **No model, ever.** I/O tier, allowlisted to `@qarth/core` only.
