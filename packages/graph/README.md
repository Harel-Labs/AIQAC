# @qarth/graph

The diff the technical specification calls the deliverable: observed transitions
projected onto states, paired against hypothesised ones, and the write density
behind the decorative verdict — `graph.json`.

It resolves R1's O1. No package in the bootstrap table owned this. It could not
be `@qarth/states`, because the bootstrap plan keeps nondeterministic components
off the scoring path. It could not be `@qarth/report`, which "reads artifacts off
disk by schema and recomputes nothing". So it is its own deterministic package,
allowlisted to `@qarth/core` and `@qarth/capture`.

## What it owns

| File            | Owns                                                                     |
| --------------- | ------------------------------------------------------------------------ |
| `views.ts`      | `StateView` and `TestRecord`, structural — states arrive without a model |
| `project.ts`    | Entered / exited / unevaluable per transition; the observed state edges  |
| `candidates.ts` | The hypothesised arm, enumerated from the schema                          |
| `arms.ts`       | Produced, hypothesised-only and observed-only changes                     |
| `density.ts`    | N, M, K, and a verdict per test                                          |
| `graph.ts`      | `qarth.dev/graph/1`, sort keys enforced, and `assembleGraph`             |

## Four verdicts per test

`no-effect` · `effect-without-valuation-change` · `valuation-change` ·
`state-crossed`. The experimentation protocol draws the line: a test with no
effect at all is decorative, and a test with an effect but no valuation change is
a separate, weaker category. Only body-span transitions count (E3 R7), and only
`bounded` rows count toward M and K. Tests with inferred-only effects are counted
apart.

## The hypothesised arm is weak, on purpose and on the record

Candidates are every change an element's declaration permits, plus rows
appearing and disappearing. They come from the same alphabet capture reads, so:

- **`observedOnly` is empty by construction.** A non-empty one is an
  enumeration bug or vocabulary drift, and is tested as an invariant — not
  reported as a finding about the code under test.
- **`hypothesisedOnly` is informative.** It lists legal changes no test body
  produced: declaration against observation, which is real targeting output.
- **It becomes a real hypothesis only when narrowed** by what a route can reach.
  That needs routes extracted, which nothing does yet, and belongs to its own
  package.

## What it must not do

- **No model, anywhere on this path.** Deterministic tier. `@qarth/states`
  depends on `@qarth/model`, so states arrive as a `StateView` adapted by the CLI.
- **No making the decorative verdict wait for states.** `writeDensity` runs with
  `states: null`; K over the graph is then null — unknown, not zero.
- **No matching states by name.** Identity is the canonical extension key. Names
  drift across seeds and are display only.
- **No treating an undecidable state as not holding.** A state with only some of
  its elements present is `unevaluable`.
- **No counting inferred rows toward a headline number.**
- **No reporting `observedOnly` as coverage findings** while hypotheses are schema
  candidates.
- **No floats.** Ratios are basis points.
