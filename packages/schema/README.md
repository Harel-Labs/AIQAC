# @qarth/schema

`SchemaFacts` — the stack-neutral IR every alphabet is built from — plus the
adapters that produce it.

## What it owns

| Module      | Owns                                                        |
| ----------- | ----------------------------------------------------------- |
| `facts.ts`  | The IR: tables, columns, enums, constraints, and `unparsed` |
| `prisma.ts` | Prisma schema adapter                                       |
| `sql.ts`    | CHECK constraints, recovered by **replaying** migration SQL |
| `load.ts`   | Discovery on disk, with input recording                     |

## Two sources, because one is not enough

Prisma's schema language **cannot express CHECK constraints**. On the first real
target, both live constraints existed only in raw migration SQL — so parsing
`schema.prisma` alone reports zero and is wrong.

`sql.ts` replays rather than greps, for the same class of reason: documenso adds
three CHECK constraints across its history and drops one. A grep reports three
and describes a schema that does not exist.

Identifier folding is the subtle part. Postgres lowercases unquoted identifiers,
so a constraint created as `teamId_or_userId_check` is dropped as
`"teamid_or_userid_check"`, and a naive match never pairs them.

## `unparsed` is not diagnostics

Every line the parser cannot account for is recorded and travels in the artifact.

> "The schema has no CHECK constraints" and "our parser cannot see CHECK
> constraints" must never look the same in the output.

That is the unexpressible discipline applied one layer down, and it is the only
way the census can be trusted as a measurement of the world rather than of the
parser.

## What it must not do

- **No model, ever.** This is deterministic tier — the output _is_ the dataset,
  and a model here measures the prompt instead of the world. Enforced by
  [`verify-layers`](../../scripts/verify-layers.ts).
- **No filtering or judgement.** Facts only. Deciding what enters the alphabet is
  [`@qarth/alphabet`](../alphabet)'s job, and keeping the two separate is what
  lets a filter change be diffed against an unchanged fact set.
- **No silent drops.** Anything not understood goes in `unparsed`.
- **Discovery moves out.** `load.ts` is on loan from `@qarth/detect` until M01;
  the input-recording contract moves with it.
