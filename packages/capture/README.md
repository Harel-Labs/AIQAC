# @qarth/capture

Turns decoded row changes into element-level transitions — `transitions.json`.

This package has the schema and the pure evaluators only. There is no decoder,
no replication slot, no runner markers and no attribution yet. E4 has not shown
that decoding survives the ORM, and the milestone order puts the runtime after
it. So the evaluators take a decoder-agnostic `RowChange`, and whichever plugin
E4 settles on cannot leak into them.

## What it owns

| File               | Owns                                                                        |
| ------------------ | --------------------------------------------------------------------------- |
| `row.ts`           | `RowChange`, and refusing an image that cannot support a reading            |
| `vocabulary.ts`    | The element shapes capture reads, declared structurally; instance identity   |
| `columnar.ts`      | A row's value for enum, boolean, nullable-FK and enum-set elements           |
| `invariant.ts`     | `check_xor` from column null-ness; other invariants report `unknown`         |
| `relational.ts`    | Child-row counts per parent, seeded from a baseline, moved by the stream     |
| `mirror.ts`        | The last-known row of every instance, for parents no write touched          |
| `fold.ts`          | One transaction's changes folded per row and per parent                      |
| `valuation.ts`     | Reading every element anchored on one instance, before and after             |
| `derive.ts`        | One transaction → one transition per touched instance                        |
| `transitions.ts`   | `qarth.dev/transitions/1`, with sort keys enforced by the schema; `deltasOf` |
| `unexpressible.ts` | Writes no element describes — E3's R4 list                                   |

## Transitions are element-level, not node-level

The technical specification's observed arm diffs resource valuations before and
after, and capture (stage 04) runs upstream of states (stage 05). A transition
therefore records elements on an instance and never names a state. Which states
were entered or exited is a projection computed at diff time, in `@qarth/graph`.
There are no node ids to key on in any case: identity is assigned at
ratification, and v0.0.01 has none.

## A transition carries the whole instance, not only what changed

A state is a predicate over several elements. "Envelope PENDING with many
recipients" needs `status` even when only the recipient count moved, so every
transition carries **every evaluable element anchored on its instance**, before
and after, unchanged ones included. `deltasOf` recovers what moved.

The first version carried only the changed elements, which made state projection
impossible: a parent reached only through a child insert had no row image at
all. That was found while designing the diff, before any transitions artifact
had been written, so the schema is still version 1.

For those parents the row comes from `InstanceMirror`: seeded from the rows
present at slot creation, updated after every transaction. An instance the
mirror never saw throws `UnseededInstanceError` rather than reading as an empty
row.

## Relational deltas land on the parent

`rel:Envelope.id<-Recipient.envelopeId:cardinality` is a fact about an Envelope.
A Recipient insert changes it though no Envelope row was written. `derive.ts`
attributes the move to the parent instance and merges it with any row change to
that instance in the same transaction.

Counts are derived from the stream, not queried per action; the experimentation
protocol rejected per-action snapshots. That needs a starting count taken at slot
creation while nothing is writing. A count that goes negative throws
`BaselineMismatchError` rather than clamping to zero.

## What it must not do

- **No evaluating a partial image.** An update or delete without a before-image,
  or an image missing a column an element reads, throws. Under Postgres' default
  replica identity neither is sent; `@qarth/sandbox` sets `FULL` and verifies it.
- **No reading an unseen instance as empty.** A parent missing from the mirror
  throws. "Never seen" is not "no value".
- **No node ids.** A transition never references `states.json`.
- **No importing `@qarth/alphabet` or `@qarth/states`.** I/O tier, allowlisted to
  `@qarth/core`. The vocabulary is structural and the CLI adapts.
- **No `direct` attribution.** Attribution is an interval between two markers
  (`bounded`) or a heuristic (`inferred`); the schema makes `direct` a parse error.
- **No dropping what cannot be expressed.** Out-of-vocabulary values and
  unexpressible writes are reported, never filtered.
- **No amending the vocabulary from what was observed.** Settled, permanently.
- **No guessing numeric or `check_expr` values.** Reported `unevaluated` or
  `unknown` until something declares how to read them.
