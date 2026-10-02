# @qarth/mutation

Turns alphabet elements into things to break: one Postgres trigger per declared
state transition, and the verdict rules for what a suite's reaction means.

Mutation testing normally edits source and asks whether tests notice. That needs
a per-language mutator and it measures the code. This mutates the **declared
state transition**, inside the database, and measures the product.

## What it owns

| File           | Owns                                                                        |
| -------------- | --------------------------------------------------------------------------- |
| `sql.ts`       | Identifier and literal quoting, deterministic trigger names, install/remove |
| `operators.ts` | The five operators, and which element shape each one attacks                |
| `plan.ts`      | Alphabet → plan, and the verdict rules                                      |

## The operators

| Operator | Element                   | Mechanism                                                              |
| -------- | ------------------------- | ---------------------------------------------------------------------- |
| `freeze` | `col:T.c` enum or boolean | `BEFORE UPDATE` restoring `OLD.c` — the transition is silently refused |
| `divert` | `col:T.c` enum            | rewrites to the next **declared** value, wrapping                      |
| `stale`  | `col:T.c` numeric         | the value is pinned to its previous state                              |
| `orphan` | `col:T.c` nullable FK     | the key is nulled on insert, so the parent never moves                 |
| `drop`   | `rel:P.pc<-C.cc`          | the child insert carrying the edge is suppressed                       |

Every one is checked against a live server by
`scripts/mutation-operator-smoke.ts`, two-sidedly: the statement must **not**
raise, and the row afterwards must not be what the caller asked for. A mutation
that raises is `invalid` — the database refusing is not the suite noticing.

## What it must not do

- **No operator outside the declared domain.** `divert` rotates between values
  the schema declared; `orphan` only touches a key the schema says may be null.
  An operator that violates a constraint surfaces as an error rather than a
  silent divergence, and an error is not the thing being measured.
- **No mutating a derived element.** `fk_existence` is `cardinality != zero`, so
  mutating both counts one transition twice and measures the schema's encoding
  freedom rather than the suite.
- **No folding `unreached` into `escaped`.** "Your tests do not check this" and
  "your tests never go near this" are different findings. `verdictOf` decides
  `unreached` first, and a suite that reached nothing cannot produce a perfect
  score.
- **No kill from a test that was already failing or flaky.** A kill is only a
  kill if the test would otherwise have passed.
- **No I/O.** This package renders SQL and executes none of it. That is what
  keeps a plan byte-identical across runs of one alphabet, and it is why the
  package sits in the deterministic tier rather than the I/O one it was
  originally listed in.
- **No blast radius past the element.** `drop` suppresses the child insert that
  carries the edge, not every insert into the child table — otherwise a kill
  would say nothing about the transition under test.
