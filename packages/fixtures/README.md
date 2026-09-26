# @qarth/fixtures

Paths and expected values over [`fixtures/`](../../fixtures). The fixtures
themselves are repositories on disk, not importable libraries, which is why they
live at the top level and this package only points at them.

## Why they are load-bearing

Without a known-correct target, every gate in the milestone plan is
uninterpretable — "our tool is wrong" and "that repo is weird" produce the same
output. Three kinds are planned, each answering a different question:

| Fixture            | Answers                                                       | Arrives |
| ------------------ | ------------------------------------------------------------- | ------- |
| `golden-minimal`   | Are deterministic artifacts byte-identical?                   | M00     |
| `decorative-suite` | Does the decorative verdict distinguish two known suites?     | M04     |
| `ground-truth-app` | What is the temporal-window mis-attribution rate?             | M05     |

`ground-truth-app` is the one people skip. Mis-attribution has no oracle on an
arbitrary repository, so measured there the gate quietly degrades to "looks
fine" — the confident-wrong-answer failure the whole product exists to attack.
Every write in that fixture carries a source-tagged correlation id and its
background-job cadence is known, which is what makes the number real.

## What it must not do

- No logic. Paths and expected values only.
- Fixtures are committed and never generated at test time — a fixture built by
  the code under test is the same tautology one layer down.
