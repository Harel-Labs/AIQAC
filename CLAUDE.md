# CLAUDE.md

Working rules for this repository. Read this before touching anything.

`qarth` is an instrument that measures two things about an arbitrary TS/Node +
Postgres repository: whether it boots cold, and whether its test suite ever
changes state. The output is a dataset, not a product.

The thinking lives in [`Plans/`](Plans/) and is the contract:

| Document                                                                                       | Governs                     |
| ---------------------------------------------------------------------------------------------- | --------------------------- |
| [`Plans/Tech/Bootstrap/`](Plans/Tech/Bootstrap/qarth-repository-bootstrap.html)                | This repo. Start here.      |
| [`Plans/Tech/qarth-v0.0.01-technical-spec.html`](Plans/Tech/qarth-v0.0.01-technical-spec.html) | What v0.0.01 is and is not  |
| [`Plans/Overall/agentic-runtime-testing-design.html`](Plans/Overall/)                          | Architecture beyond v0.0.01 |

---

## Rules of exploration

**Read the plan before proposing a change to it.** Every one of those documents
has a section recording positions that _lost_ — §08 "Where arguments landed",
§09 "Cut from v0.0.01", §11 "Rejected, with reasons". They exist because
reasonable arguments come back wearing better clothes. Check them before
suggesting anything; if a proposal appears there, cite the section and say what
new information changes it.

**Do not relitigate a locked decision.** See [Settled](#settled) below. If you
believe one is wrong, say so in one paragraph and continue with the work as
specified — do not quietly build the other version.

**Apply the tautology test to anything you add.** The recurring failure in this
project is a layer that re-derives itself _from the code_ while looking more
authoritative than the layer beneath it. It happened at unit tests, then specs,
then reviewer agents. Before adding an artifact, a check, or a heuristic, ask:
_does this have an information source the code does not?_ If not, it is
decorative and will produce false confidence.

**Make a check fail before you trust it.** `verify:layers --self-test` plants a
bad edge and requires the check to catch it. Any new check earns the same
treatment — an assertion that has never failed has never been tested.

**Prefer mechanism to judgment.** If a rule can be a lint rule, a schema
constraint, or a script, it must not be a paragraph. Prose degrades with context
length and gets silently ignored; that is the disease this product diagnoses, so
do not build it into the repository.

---

## Reviews

**Published artifacts are never edited.** Feedback on a document under
[`Plans/`](Plans/) produces a **new review artifact**. Not to fix a number, not
to add a banner pointing at its own review.

The design documents preserve losing arguments alongside conclusions because
_"in six months the conclusions will look arbitrary without them."_ The same
applies to measurements — and **a correction that runs in the flattering
direction is the most important kind to keep visible**, which is exactly what an
edit destroys. E1 published 17.53%; it was 17.38%, and the error shrank a
denominator.

| Rule                            |                                                                          |
| ------------------------------- | ------------------------------------------------------------------------ |
| One document per round          | `<subject>-review-NN.html`, house style, same folder                     |
| Four verdicts per finding       | `withdrawn` · `corrected` · `unsupported` · `stands`                     |
| `stands` is recorded explicitly | so an unmentioned claim is never confused with an unexamined one         |
| Discoverability is the index    | `index.html` in the folder, append-only — never a banner on the original |

`unsupported` is the one people skip. It means _the claim may be true and the
evidence offered does not establish it_ — the verdict that caught bun's
rejection being correct by luck rather than by mechanism.

Citing a result means routing through the index. A number cited without it is a
number cited without its corrections.

---

## The two invariants

Non-negotiable. Everything else here is scaffolding around them.

### 1. The evidence wall

Profile pass A must never see test-suite evidence. If it does, the suite's blind
spots become the profile's blind spots and the gap assessment is worthless.

`structural.json` (app) and `suite.json` (suite) are separate artifacts for this
reason alone. Four layers enforce it:

1. Nominal wrapper classes in [`packages/core/src/evidence.ts`](packages/core/src/evidence.ts) — private constructors, private `#kind` field, `parse()` as the only mint point.
2. No generic artifact reader. A `readArtifact<T>()` would let the caller choose the brand, which is free forgery.
3. **The ESLint cast ban.** `as AppEvidence`, `as SuiteEvidence`, `as unknown as` are errors repo-wide. This is the load-bearing layer, because [`@qarth/cli`](packages/cli) imports everything and no dependency rule can see a cast.
4. From M02: a snapshot asserting the rendered pass-A prompt contains no suite token.

Never disable rule 3, not even for one line.

### 2. Detection stays model-free

Detection output _is_ the dataset. A model reachable from detection means the
corpus scan measures the prompt instead of the world.

[`scripts/verify-layers.ts`](scripts/verify-layers.ts) is an **allowlist**, not a
denylist — a package with no entry fails, so every future package must declare
its tier.

---

## Hard rules

| Rule                                                           | Enforced by                        |
| -------------------------------------------------------------- | ---------------------------------- |
| Bun only. `bun add` — never hand-edit a `dependencies` block   | reviewer; no other lockfile exists |
| 300-line cap per `.ts` file                                    | `verify:conventions`               |
| Every package has a `README.md`                                | `verify:conventions`               |
| Every package is in root `tsconfig.json` `paths`               | `verify:conventions`               |
| `exports["."]` is `./src/index.ts` — there is no build step    | `verify:conventions`               |
| Cross-package imports use `@qarth/<name>`                      | `verify:conventions`, ESLint       |
| Intra-package imports use `#src/<file>.ts`, extension included | `verify:conventions`               |
| Never `../` traversal                                          | ESLint `no-restricted-imports`     |
| No `any`, no `!`, no `@ts-ignore`                              | ESLint + `tsconfig.base.json`      |
| No bare `process.env` outside `@qarth/core`                    | ESLint `no-restricted-syntax`      |
| Deterministic packages may not reach `@qarth/model`            | `verify:layers`                    |
| Deterministic artifacts are byte-identical under shuffle       | `verify:determinism`               |

Run all of it with `bun run verify`.

### Rules that rest on attention

Marked explicitly, because it should always be visible how much safety is
mechanism and how much is care. These are **not** currently checked:

- Explicit return types on every exported function.
- Every array in an artifact schema declares its sort key. Canonical JSON sorts
  keys but never arrays — order is meaning, so the schema must state whose.
- Comments explain _why_, never _what_. The code says what.
- No `Manager`, `Helper`, `Util`, or `Service` in a name. They describe nothing.

---

## Adding a package

Four steps, in this order. `bun run verify` fails until all four are done, which
is intentional.

1. `packages/<kebab-name>/` with `package.json` named `@qarth/<kebab-name>`,
   `private: true`, `type: module`, `exports["."] → ./src/index.ts`,
   `imports: { "#src/*": "./src/*" }`, and a 3-line `tsconfig.json`.
2. Add it to `ALLOW` in [`scripts/verify-layers.ts`](scripts/verify-layers.ts)
   **with its tier stated in a comment**. Declare the minimum it needs.
3. Add it to `compilerOptions.paths` in [`tsconfig.json`](tsconfig.json).
4. Write `README.md`: what it owns, and — more importantly — **what it must not
   do**. Every existing package README has that section; it is where the design
   constraints survive.

---

## Artifacts

Machine-produced → canonical JSON. Human-authored → YAML. Both committed;
`.qarth/runs/` is not.

- **`writeArtifact()` takes no clock and no run id.** Timestamps, durations and
  run ids live only in `runs/NNNN/manifest.json`, minted by `openRun()`. If you
  want to add one, you want `RunContext.record()`.
- **Byte-identity applies to deterministic artifacts only.** Model artifacts
  drift at temperature zero; a gate that ignores this fails on the first profile
  run, gets disabled, and takes the real check with it.
- **Provenance is content-derived only** — prompt id, prompt hash, model id,
  params hash, input hash. The SDK response object is right there and carries
  latency and token counts; spreading it kills byte-identity. `strictObject`
  makes that a parse error.
- **`inputs` records every path read _or stat-ed_.** A file whose mere presence
  flips a boolean is an input.
- **Reject unknown schema versions.** Never best-effort parse — disk-as-canonical
  is only safe if a stale reader fails loudly.

---

## Commands

```bash
bun install
bun run verify                          # typecheck, lint, test, layers, conventions, determinism
bun test packages/core
bun run scripts/verify-layers.ts --self-test
bun run verify:determinism --update     # after an intended golden change, review the diff
bun run packages/cli/src/index.ts doctor
```

---

## Settled

Do not rebuild these as "improvements".

- **Disk artifacts are canonical; Postgres is a rebuildable index.** Delete the
  database, re-ingest, get the same rows. `@qarth/store` is deferred until run
  history exists to index.
- **No build step.** Bun runs TypeScript directly. Running `qarth` requires Bun;
  that is a choice, not an oversight.
- **The driver is deferred** and `@qarth/driver` is interface-only. Do not
  implement `pursue()` to unblock a stage — if a stage needs it before M06, that
  stage is scheduled wrong.
- **`@qarth/capture` is WAL only.** The HTTP proxy belongs to `@qarth/sandbox`;
  queue capture is out of v0.0.01 unless a corpus repo forces it.
- **Auto-amendment of a declaration from observed behaviour is permanently
  rejected.** It is convenient, it reduces noise, and it silently converts the
  entire system back into a change detector.

## Not yet built

`detect`, `alphabet`, `model`, `profile`, `sandbox`, `runner`, `capture`,
`attribute`, `states`, `mutation`, `report`. Milestone order and the gate for
each are in [`Plans/Tech/Bootstrap/`](Plans/Tech/Bootstrap/qarth-repository-bootstrap.html)
§07. The order is by risk-per-day, not by pipeline stage — do not reorder it to
make progress feel faster.
