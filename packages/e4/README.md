# @qarth/e4

E4's evaluation: does logical decoding hand back what an ORM wrote, grouped the
way it wrote it? This package takes the decoded stream, what a probe says it
wrote, and the database's own counts, and returns the per-target result and zone
that go into `e4.json`. The protocol it implements is
[`e4-decoding-protocol.html`](../../Plans/Tech/experiments/stategraphs/e4-decoding-protocol.html),
written before any of this code existed.

It is an experiment's package, like `@qarth/states` is for E2. Deterministic
tier, allowlisted to `@qarth/core` and `@qarth/capture`.

## What it owns

| File              | Owns                                                                           |
| ----------------- | ------------------------------------------------------------------------------ |
| `known-writes.ts` | §04's W1–W12 expectations as data, and the schemas a probe's report must meet  |
| `tags.ts`         | `qarth-e4:<group>:<n>` run tags, and indexing decoded changes by them          |
| `operations.ts`   | A verdict per known write: match, split, merged, lost, decoded-aborted, …      |
| `images.ts`       | Prior rows against the row as last known, from the baseline or the stream      |
| `concurrency.ts`  | §05: split, merged, lost, phantom, worker order, row totals against `count(*)` |
| `lag.ts`          | §06: retained bytes per thousand writes, and whether retention fell            |
| `capture-pass.ts` | §08: the stream through `deriveTransitions`, compared with the database        |
| `zone.ts`         | §10's zones as a function, and the worse-of-two verdict                        |
| `result.ts`       | `qarth.dev/e4/1`                                                               |

The probes that write through each target's ORM are not TypeScript in this
workspace. They run inside a node container against the target's generated
client, from `probe/` — see below.

## Matching is by value, never by timing

Every row a probe writes carries a run tag in a text column. A decoded change is
assigned to an operation by the tag in its images. Timing is the thing under
test: a unit of work split across two xids and two adjacent transactions look
identical to a clock.

## Complete-by-construction is not evidence

`test_decoding` leaves NULL columns out of a prior row, so capture's decoder
fills them back under REPLICA IDENTITY FULL. That makes "every column present"
true by construction. `images.ts` therefore checks each prior row against an
independent source — the baseline `SELECT` taken before the phase, or the
stream's own earlier after-image of that row. A column decoding dropped arrives
as a filled NULL, and disagrees with the value that was really there.

## One gap in the protocol, resolved before data

§10 makes "retention falls once consumed" and "the slot is dropped on SIGINT"
conditions of `clean`, and assigns their failure to no other zone. Neither says
anything about decoding. So either failing assigns **no zone**, with its reason,
rather than a zone the protocol does not name. An operation that did not run does
the same. `unreliable` still wins over both.

## `probe/`

| File                    | What                                                                     |
| ----------------------- | ------------------------------------------------------------------------ |
| `main.mjs`              | Phases: `setup`, `writes`, `concurrency <rounds>`, `bulk <batch> <rows>` |
| `harness.mjs`           | Tags, operation outcomes, pinned-version reading                         |
| `documenso.mjs`         | Prisma 6.19 engine client, their Kysely extension wiring, W1–W12         |
| `formbricks.mjs`        | Prisma 7.8 over `@prisma/adapter-pg`, their pool options, W1–W12         |
| `<target>.package.json` | The lockfile-pinned versions (§02) the probe installs                    |

Each reproduces the target's own client construction where the protocol says
so, and nothing else of the application.

## What it must not do

- **No model.** The verdict on decoding is a scoring path.
- **No adjusting an expectation to a result.** `known-writes.ts` is the protocol;
  a mismatch is a finding, and a changed expectation is a new review.
- **No byte-identity claim.** `e4.json` is run-tier: retained bytes, xids and pool
  sizes vary between runs. The determinism gate does not apply to it.
- **No attribution.** Which test a transaction belongs to is M05's question.
- **No zone from a failed setup.** §03 reports it as setup.
