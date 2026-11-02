# qarth: how the project was steered

**Dead-Bytes** (lead) working with a Claude Code agent, Aug 7 to Oct 5, 2026. The
evidence is the session transcripts in this folder, 45 commits on `main` and
feature branches, and the review artifacts under `Plans/`.

---

## What was built

`qarth` measures two things about an arbitrary TypeScript/Node + Postgres
repository: whether it boots cold, and whether its test suite would notice a
broken **state transition**. The output is a dataset, not a product.

In eight weeks it went from a design document to a 16-package Bun monorepo that
does five things:

- reads a repo's declared schema and builds a **state alphabet** (E1);
- has a model select named states from it (E2);
- boots the repo in a sandbox and captures every write from the Postgres WAL (E4/E5);
- breaks declared transitions one at a time, as database triggers or inside an
  in-memory Prisma store, and reports which ones the suite lets through (E3).

The project produced 36 plan and review documents under `Plans/`. Each review
records what was withdrawn, corrected or left unsupported, alongside what
stands.

---

## Timeline

| Date      | Phase              | The steering decision                                                                                                                                                                  | What it produced                                                                                                 |
| --------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Aug 7–11  | Design → bootstrap | Rejected the planned Playwright replay approach ("I have a different idea for it"). Chose a strict Bun-workspaces TypeScript monorepo with Postgres, sized for growth into Rust later. | Bootstrap plan; `CLAUDE.md` with mechanised rules                                                                |
| Aug 11    | Architecture       | Accepted _disk artifacts canonical, Postgres a rebuildable index_. Raw model responses kept in `runs/`, never in the canonical artifact.                                               | Byte-identity and determinism as checked invariants                                                              |
| Aug 12    | Repo rules         | Asked for the same discipline as earlier repos: a line cap, unified imports, rules of exploration.                                                                                     | 300-line cap, layer allowlist, the evidence-wall ESLint cast ban — all enforced by `bun run verify`              |
| Aug 13    | Process rule       | **"Our feedback generates new review artifacts, not edits."**                                                                                                                          | The append-only review system with four verdicts that the rest of the project runs on                            |
| Aug 13–17 | E1, alphabet       | Brought in hard external critique and acted on it (see below). Picked the _derived_ option over dropping redundant elements; excluded constants.                                       | Tier-0 verdicts (`empty` / `unreadable` / `out-of-stack` / `no-declaration-history`); the Prisma finding         |
| Aug 17–18 | Sequencing         | **"The sandboxing needs to come now, it's necessary"**: the sandbox moved ahead of further experiments.                                                                                | `@qarth/sandbox`, install/migrate/verify (E5 Phase A)                                                            |
| Sep 4–8   | E2, states         | Ran the alphabet across the corpus, then had states generated outside the instrument (`claude -p`) to keep the model out of detection.                                                 | E2 review: 41 states from 32 elements, 28 of them columns. The relational half went unused.                      |
| Sep 13–21 | R1 → E4            | Pushed to close the open blocker "no package owns the hypothesised transitions" before moving on.                                                                                      | `@qarth/graph` owns the diff; E4 measured **clean** on two Prisma majors                                         |
| Sep 22    | Theory             | **"Any state change where software can cause potential breakage is our oracle, not the code itself"** and **"database is not the sole truth."**                                        | E3 designed around transitions rather than test counts, with the observability limit stated rather than hidden   |
| Sep 23    | E3 rounds 01–02    | Insisted on numbers and a delivered report ("only stop at the deliverable report"); widened from formbricks to cal.com.                                                                | First E3 pages for formbricks and cal.com                                                                        |
| Sep 27    | External review    | Brought in an outside review of the formbricks result and asked for a proposal before any fix.                                                                                         | Round 03 pre-registered: reach means the mutation **fired**, not that the table was written                      |
| Oct 2     | E3 round 03        | n/a                                                                                                                                                                                    | **108 of round 02's 124 escapes never fired.** The headline is withheld because 92% of the surface is unreached. |
| Oct 3     | E3 round 04        | Rejected the agent's three reasons for staying database-only (below). Chose the in-memory database (prismock) arm first.                                                               | The store arm; issue #6 for in-memory application state                                                          |
| Oct 3–5   | Round 04 run       | n/a                                                                                                                                                                                    | The store arm sees **3.8×** the elements the database arm saw; "never exercised" falls from 92% to **75%**       |

---

## How the agent was steered

### 1. Process rules that made results trustworthy

The single most consequential instruction was one sentence on Aug 13:

> "ohk now on. our feedbacks we will generate new plans and artifacts as a
> reviews, not edit the existing ones"

From it came the append-only review series, the four verdicts (`withdrawn`,
`corrected`, `unsupported`, `stands`), and the rule that a correction running in
the _flattering_ direction must stay visible. That rule caught E1 publishing
17.53% when the right figure was 17.38%. It also made round 03 possible: 108
"escapes" could be retracted publicly instead of quietly.

Related standing rules:

- **Pre-registration.** Plans for E3 rounds 03 and 04 were committed and pushed _before_ any run.
- **Approve before build.** "Create a proposal html right away, I will review that" (Sep 27). "Let's plan a technical implementation based on the doc created" (Oct 3).
- **Toolchain discipline.** "No python env is needed either." No co-author trailers. The lead stages and commits.

### 2. Importing adversarial review

Several of the longest inputs in the transcripts are critiques relayed from a
separate review conversation, plus `e3-external-review-01.html`. They were
pasted in, and the lead chose which points to act on. The ones taken changed the
instrument:

- **"bun's rejection was correct by luck rather than by mechanism"**: three
  repos produced the same "no declared schema" string for three different
  reasons. This became the tier-0 verdict set, and the `unsupported` verdict
  itself.
- **"17.53% is a floor, not a value"** and "the ratio may have detached from its
  question" led to reporting element count alongside the column ratio.
- **27.5% of the alphabet was redundant by construction** (fk existence vs
  cardinality). The lead chose to keep `fk_existence` as `derivedFrom`
  rather than drop it, "because dropping loses the coarser predicate the model
  genuinely wants to name states with."
- **The external E3 review** found that a mutation which never fired could still
  score as `escaped`. This became round 03.

### 3. Overruling the agent on scope

The clearest pushback came on Oct 3. The agent's round 03 write-up explained why
the instrument watches only the database, and the lead answered it line by line:

| Agent's reason                                              | Lead's reply                                       |
| ----------------------------------------------------------- | -------------------------------------------------- |
| A trigger breaks a transition without editing app code      | "this is not a valid reason to not choose it"      |
| The WAL lets us observe without instrumenting the app       | "we can instrument the app"                        |
| The schema is a definition of correct from outside the code | "true though, can't keep ignoring the code always" |

And earlier:

> "I don't understand why we are focusing the test suite and tying it with the
> db. A state transition can come around with in-memory dbs and even with
> in-memory variable states."

The lead then sequenced the response deliberately: in-memory **database** first,
because it reuses the schema-derived alphabet; in-memory **variable** state later,
because "it requires more work upfront". The second part is tracked as issue #6
rather than dropped.

Measured result: the store arm alone observed **76 elements the database arm
never saw**, against 20 the other way. Round 03's "92% never exercised" was
largely the instrument's blind spot.

### 4. Demanding numbers, then questioning them

- Sep 22: "we have been doing work for long, I need some numbers on this theory now."
- Oct 2, on round 03's withheld headline: "**now why is this happening?**" That
  question led to the round 04 arm.
- Sep 7: asked directly whether the theory holds: "how many current test cases
  are good (on the boundary) and how many are bloat (no state boundary change)."
  This set the target E3 is still working toward.

### 5. Sequencing by risk

- Pulled the sandbox ahead of further experiments (Aug 18).
- Required the "no owner for the diff" blocker to be closed before E4.
- Kept the bootstrap rule that milestones are ordered by risk-per-day, not
  pipeline stage.

---

## Where it stands (Oct 5)

| Measure                               | Value                                                                                                                                 | Source                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| E1 surviving-column ratio (documenso) | 17.79%, mid-zone; 23.93% with thresholds                                                                                              | e1-review-03/04              |
| Prisma finding                        | In ORM-first TypeScript codebases, numeric thresholds are systematically undeclared, because the schema language cannot express CHECK | e1-review-04                 |
| E4 logical decoding                   | Clean on both targets                                                                                                                 | e4-review-02                 |
| E3 cal.com, database arm (round 03)   | 42 of 523 transitions observed; headline withheld                                                                                     | e3-review-03                 |
| E3 cal.com, store arm (round 04)      | 244 applied: 66 killed, 33 escaped, 145 never fired. Headline withheld (81% unreached).                                               | `.qarth/runs/e3/calcom-unit` |
| Union of both arms, 470 elements      | both 22 · database only 20 · store only 76 · **neither 352 (74.9%)**                                                                  | `e3-arm-union.ts`            |

**Open:**

- `e3-review-04.html`, which writes up round 04 and formally corrects round 03's
  "exercised" wording.
- Issue #6: in-memory application state.
- Schema-guided code mutation for stub-based tests.

---

## Two bugs caught by the process

Both turned up in round 04, and both would have produced a confident wrong
number:

1. **prismock's `reset()` leaves `getData()` reading the old, empty store**, so
   the first clean pass recorded zero writes in 48 store files. It was caught
   because zero was implausible, then proven with a parity test that failed
   first.
2. **Scoped mutation passes were judged against the full suite**, so every
   test that wasn't run would have counted as a kill, making every mutation
   `killed`. It was caught before the loop ran, then confirmed by the required
   "known kill / known no-op" check.

Both trace back to the lead's standing rule: _make a check fail before you trust it._
