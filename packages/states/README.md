# @qarth/states

Selection over a fixed vocabulary, and the machinery for deciding whether two
runs of it agree.

E2 asks the question the whole design rests on: _given the alphabet, does a model
produce a sensible state set?_ This package owns the `states.json` schema, both
arms' prompts, the grounding gate, the canonicaliser, and the seed comparator.

## What it owns

| File               | Owns                                                                       |
| ------------------ | -------------------------------------------------------------------------- |
| `schema.ts`        | `qarth.dev/states/1`, plus `ElementView` — the vocabulary shape it needs   |
| `prompts.ts`       | `states.select` (E2a, guided) and `states.naive` (E2n, control)            |
| `ground.ts`        | every valuation names a real element and a legal value. Must be 100%.      |
| `canonicalize.ts`  | fold derived elements onto their base, coarsen, sort                        |
| `compare.ts`       | Jaccard, exact/partial match, symmetric F1, pairwise agreement              |
| `posthoc.ts`       | best-effort grounding of naive prose. Heuristic, and labelled as such.      |
| `rename.ts`        | the memorisation control                                                    |

## The two arms

**E2a** renders the alphabet flat and id-ordered, with three decoys injected. It
tests selection over a fixed vocabulary in isolation.

**E2n** is the naive control: a bounded repo slice, no alphabet, no decoys, and
an output contract naming no real elements. It exists because a good E2a result
is uninterpretable on its own — a model that already knows what a
document-signing product does would produce plausible states from the README
alone, and without E2n there is no way to tell that apart from selection working.

## What it must not do

**It must not import `@qarth/alphabet`.** The allowlist gives it `core` and
`model` only. `ElementView` is declared structurally here for exactly this
reason; the CLI holds the wildcard and does the adaptation. Widening the entry to
take the real `Element` type would put a schema-derived package on the model
side of the wall.

**It must not treat the naive arm's grounding as equivalent.** `posthoc.ts`
matches on token overlap and returns `resolved: false` on a tie rather than
picking one. Its output is `unsupported` until calibrated against real E2n prose
— a heuristic that always answers is a heuristic that cannot fail, and the
distinction between _"nothing matched"_ and _"I could not tell"_ is the failure
this project exists to name.

**It must not let the rationale reach a mechanical measure.** Every state carries
a one-line rationale to support the human coherence pass. It is excluded from
grounding, canonicalisation and comparison by construction — the field is never
read outside the schema — because a justification flatters anything it touches.

**It must not compare by name.** Two runs naming the same valuation set
`order_awaiting_payment` and `payment_pending` agree. Comparison happens over
extensions; naming stability is a separate axis and a separate finding.

**It must not emit a byte-identical artifact.** `states.json` carries model
provenance, so `verify:determinism` excludes it. That exclusion is asserted by a
test rather than assumed.

**It must not accept a state that spans tables.** Every valuation in a state is
about one table; a related table enters only through a `rel:` element anchored
on it (`cross-table-state` in `ground.ts`). The valuation language has no
quantifier over child rows, so `Envelope.status=REJECTED` +
`Recipient.signingStatus=REJECTED` cannot say which recipient — and a `rel:`
join does not say it either. Selection prompt v2 states the rule; seed 1
answered v1 and is a pilot, not a seed comparable with v2 output.

**It must not run a sweep.** Driving seeds, writing artifacts and opening runs
belongs to the CLI. This package is pure.
