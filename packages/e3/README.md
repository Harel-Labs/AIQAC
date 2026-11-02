# @qarth/e3

The emitter side of E3's per-test boundaries: `pg_logical_emit_message` around
each test, written into the same ordered stream as the writes it bounds.

`@qarth/capture` reads these markers (`spans.ts`); this package writes them.
They are two implementations of one grammar, and `markers.test.ts` is where they
meet — it renders here and parses there, so neither side can drift alone.

## What it owns

| File               | Owns                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `inject.ts`        | How the hook reaches a target: what is copied, the generated vitest config, the two environment variables |
| `hook/markers.ts`  | The grammar, the statement that carries it, and the emitter's connection                                  |
| `hook/wire.ts`     | Connecting, authenticating, and one simple query at a time                                                |
| `hook/protocol.ts` | Postgres v3 messages as bytes — pure, so the framing is testable without a server                         |
| `hook/scram.ts`    | SCRAM-SHA-256 and md5, checked against RFC 7677's published vector                                        |
| `hook/vitest.mjs`  | The vitest runner that calls the emitter at the four span boundaries                                      |

## `src/hook/` is code that leaves

Everything under `hook/` is copied into the target's workspace and loaded by the
target's own test runner. Nothing that resolves through this repository resolves
there — not `@qarth/*`, not `#src/*` — so those imports are refused by
`verify:conventions` (`hook-isolation`) rather than left to fail inside someone
else's suite.

It also means the hook brings **no dependencies**. Adding `pg` to the target's
tree would change the tree the suite runs against, and R8 says the suite runs
unmodified; so the hook speaks the wire protocol itself, over the connection
string the suite is already configured with.

## Why a runner and not a setup file

A setup file can only register `beforeEach`/`afterEach`, and a root-level hook
runs _first_ among the beforeEach hooks and _last_ among the afterEach ones.
That brackets setup, body and teardown as a single span — and R7 counts body
writes only, because fixture construction crosses boundaries constantly and says
nothing about the assertion. So the requirement is unsatisfiable from a setup
file. vitest's runner interface straddles the suite's own hooks at four points,
which is exactly the four boundaries:

```
onBeforeTryTask   → begin:setup
  (the suite's beforeEach hooks)
runTask           → end:setup, begin:body, the test, end:body, begin:teardown
  (the suite's afterEach hooks)
onAfterRunTask    → end:teardown
```

Known limit, recorded before the pilot: this extends `VitestTestRunner` from
`vitest/runners`, which is vitest 1–4. Vitest 5 moved the base class out of its
exports map and needs a hook of its own. A runner that is not vitest needs one
too — the grammar is framework-agnostic, the four boundaries are not.

## What it must not do

- **No marker without a round trip.** Every emit is awaited before the test
  proceeds. That is what makes the ordering a fact: the marker's commit precedes
  the first write of the span it opens, because the statement returned before
  that write was issued. Fire-and-forget would make attribution a race and the
  provenance `inferred`.
- **No borrowing the suite's connection.** The emitter opens its own session. A
  marker on a pooled connection lands inside whatever transaction that
  connection was in the middle of.
- **No running in parallel.** The generated config sets `fileParallelism: false`
  and the hook checks it again at runtime, because a config can be overridden on
  the command line. Interleaved workers cannot be unpicked by any marker, and
  §04 says E3 runs serially or produces a diagnostic rather than a result.
- **No editing the target's config.** Ours imports theirs and merges.
- **No silent auth downgrade.** A method the hook cannot perform is refused by
  name. TLS is not implemented, so a target that requires it is refused rather
  than connected to in the clear.
- **No marker the reader cannot read.** An empty or NUL-bearing test id throws
  at the emitter rather than producing a boundary `parseMarker` will drop.
