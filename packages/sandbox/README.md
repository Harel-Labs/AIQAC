# @qarth/sandbox

Boots a target's database with logical decoding enabled, so capture has
something to read. Overlay only — the target's compose is never edited.

## What it owns

| Module           | Owns                                                     |
| ---------------- | --------------------------------------------------------- |
| `outcome.ts`     | The boot failure taxonomy, written before any boot         |
| `workspace.ts`   | A disposable copy of the target                            |
| `compose.ts`     | The resolution ladder, and finding the database in it      |
| `overlay.ts`     | The overlay, and the `!override` that makes it work        |
| `env.ts`         | `.env` synthesis from the target's own examples            |
| `diagnostics.ts` | Reading `stderr`, and classifying an `up` failure          |
| `docker.ts`      | The `docker compose` calls themselves — up, health, port    |
| `guard.ts`       | The corpus-mutation guard — see below                      |
| `boot.ts`        | The stage pipeline: sequencing, teardown, the taxonomy      |

Every module above has unit tests except the parts of `boot.ts` that shell out
to `docker compose up`/`exec` — those need a running daemon and stay
integration-only, exercised by `qarth boot` itself rather than the unit suite.
The guard's wiring into `boot()` is covered without docker: a failure that
never reaches `up` (no compose file found) still runs the full pipeline and
lets `boot.test.ts` assert the guard fired.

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

## What it must not do

- **No editing the target's files.** Overlay beside, never in place.
- **No leaked replication slots.** Teardown is guaranteed, including on SIGINT,
  and runs `down -v` — a pinned slot can wedge a host's disk, and `tmpfs` bounds
  persistence across runs rather than growth within one.
- **No free-text failures.** Every outcome is a taxonomy value, because
  free-text modes across thirty repositories do not aggregate and this enum is
  also the doctor's data model.
- **No model, ever.** I/O tier, allowlisted to `@qarth/core` only.
