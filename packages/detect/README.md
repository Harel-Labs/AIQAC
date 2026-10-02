# @qarth/detect

What install/migrate command boots an arbitrary target, and whether a
proposed one is real.

## What it owns

| Module             | Owns                                                            |
| ------------------ | --------------------------------------------------------------- |
| `deterministic.ts` | The rules-only arm: `packageManager`/lockfile/`engines`/scripts |
| `grounding.ts`     | Validates any proposed command against the repo's real state    |

## The deterministic arm is a floor, not the product

Phase A's protocol (`Plans/Tech/experiments/stategraphs/e5-phase-a-migrate-protocol.html`)
runs three arms — deterministic, model, and a hand-written fallback — and
reports `model − detected` as the headline number, never either arm alone.
This package is the deterministic arm and the gate the other two need. It is
not where the model arm's code goes — see the next section.

## Why there is no model here, and never will be

`scripts/verify-layers.ts` declares `"@qarth/detect": ["@qarth/core"]` under
the comment _"Deterministic tier. Unreachable from any model, by
construction."_ — one of the two non-negotiable invariants in `CLAUDE.md`:
detection output is the dataset, and a model reachable from detection means
a corpus scan measures the prompt instead of the world.

Phase A's "model arm" proposes commands the same way this package's rules do,
which makes it detection in the sense that invariant protects. When it's
built, its model-calling code belongs in `@qarth/cli` (the one package the
allowlist lets reach anything) — calling `groundCommand()` from here to
validate its own proposals, the same way the deterministic arm does. This
package stays core-only regardless of what gets built on top of it.

## The grounding gate exists so two different findings never collapse into one

A command that fails because the repository genuinely has no migration
system, and a command that fails because something invented one, are
opposite findings — one about the corpus, one about the instrument.
`groundCommand()` runs _before_ execution and answers only "does this
resolve", so the two never get coded the same way downstream.

## Known limitation, recorded rather than patched around

The deterministic arm reads a single `package.json` at the repository root.
Monorepo indirection — documenso's `prisma:migrate-deploy` script itself runs
`npm run with:env -- npm run prisma:migrate-deploy -w @documenso/prisma` —
is exactly the kind of thing this arm will sometimes get only partially
right. That's expected: the shakedown run in the Phase A protocol exists to
surface the real failure distribution, not to be pre-empted by hand-tuning
the heuristic against the first repository it sees.

## What it must not do

- **No model, ever.** See above — this is the one rule in this README that
  cannot be relaxed by a future PR without re-litigating a locked decision.
- **No execution.** This package proposes and validates command strings. It
  never runs one — that's `@qarth/sandbox`'s job, inside the guard.
- **No per-repo hardcoding.** A command that only works for one corpus member
  belongs in `commands.declared.yml` (the hand arm), not as a special case
  here.
