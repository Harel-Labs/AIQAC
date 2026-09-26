# @qarth/alphabet

The alphabet, and the census that measures it. Deterministic — no model runs
here, and that is what makes `alphabet.json` diffable across runs.

## The membership rule

> An element enters the alphabet if it was **declared outside the
> implementation**.

Schema columns, foreign keys and constraints were written in a file separate
from the logic, usually before the handler existed. Heap variables and loop
counters were not declared anywhere — they exist as a consequence of how the code
turned out.

This is the tautology test expressed as a type boundary, and three properties
follow: **deterministic**, so the artifact is diffable; **bias-proof**, because a
model can only combine symbols already present; and **comparable**, because the
same rule everywhere means a score means the same thing on two repositories.

## Four element types

| Type         | Valuation                                            | Declared by        |
| ------------ | ---------------------------------------------------- | ------------------ |
| `columnar`   | enum values, `true/false`, `present/absent`, buckets | a column           |
| `relational` | `exists/not_exists`, `zero/one/many`                 | a foreign key      |
| `invariant`  | `holds/violated/unknown`                             | a CHECK constraint |
| `resource`   | transaction, queue message, lock state               | the infrastructure |

`resource` is not built yet — it arrives with capture, since it is declared by
the infrastructure rather than the schema.

**Relational elements are parent-side and are not marginal.** In a normalised
schema most interesting states are structural rather than columnar, because "does
this thing exist yet" is modelled as a row rather than a flag. `cart_has_items` is
`count(cart_items WHERE cart_id = X) > 0` — not a column, and a column-only
alphabet would miss most of a commerce app's real state machine.

One hop is the bound: a single action writes one or two related tables, not a
chain of five, and two hops was measured at 5× the element count.

## Two rules that look like details

**A numeric enters only with a declared boundary.** Without one there is no
abstract domain, and inventing buckets would be the _model_ choosing the
abstraction — precisely what the membership rule exists to prevent. Thresholds
come from CHECK constraints first (declared, free); a code-derived threshold is a
**hypothesis to be confirmed by observation**, never an oracle, and the tag
survives into the artifact.

**Ratios are basis points, not floats.** Artifact bodies carry no floats, because
`0.1 + 0.2` renders differently across engines and byte-identity dies with it.
Rendering back to a percentage is the report's job.

## What it must not do

- **No model.** Deterministic tier, enforced by
  [`verify-layers`](../../scripts/verify-layers.ts).
- **No invention.** Every element traces to a declaration. If a state is
  interesting but undeclared, it belongs on the unexpressible list — not in here
  under a plausible name.
- **No per-app tuning.** The threshold for the decorative verdict is fixed across
  repositories. A tunable one is the obvious dial to turn the first time a design
  partner disputes a low score, and turning it forfeits cross-repo comparability
  — one of the few compounding assets in the product.
