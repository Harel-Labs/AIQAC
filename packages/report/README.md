# @qarth/report

`suite-sensitivity.<target>.json`, and the page rendered from it.

The headline it exists to carry, stated so it can lose:

> Of the declared state transitions this suite actually reaches, what fraction
> can be broken without a single test failing?

## What it owns

| File             | Owns                                                          |
| ---------------- | ------------------------------------------------------------- |
| `sensitivity.ts` | The artifact schema, the zones, and what withholds a headline |
| `render.ts`      | The page — and the three rules it obeys                       |

## The three rules the page obeys

Each is paid for by a failure this project already had.

1. **The out-of-domain count is printed above the denominator, never inside
   it.** A test with no observable state effect is not a defect; folding it into
   the denominator measures the test pyramid instead of the suite.
2. **The escape rate is never printed without `unreached` beside it.** A suite
   that never reaches a boundary produces a perfect escape rate.
3. **The unexpressible list ships in the same run or the number is withheld.**

## What withholds the headline

Checked before the rate is computed, and they accumulate — a reader is owed all
the reasons, not the first one found:

- flaky rate over 10% — then nothing has been measured except noise;
- more than half the valid mutations unreached — then the instrument measured
  coverage, not detection;
- fewer than 20 valid mutations applied;
- no unexpressible list (R4);
- nothing reached at all, so there is no denominator.

## What it must not do

- **No zero where nobody looked.** An unobserved channel renders `—`, not `0`.
  A database-only oracle is blind to an outbound webhook by construction, and
  printing `0` would state there were none.
- **No clock, no run id.** The page is a pure function of the artifact; a report
  that differed between two renders of one artifact would be a second source of
  truth.
- **No recomputation.** Numbers arrive already measured. This package decides
  what may be _said_ about them, not what they are.
- **No float arithmetic.** Ratios are basis points; `percent` renders them.
