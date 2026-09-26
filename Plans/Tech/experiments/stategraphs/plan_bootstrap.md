# State Graph — Architecture and Experiment Plan

## Context

[`Plans/Overall/state-graph-experimentation-protocol.html`](Plans/Overall/state-graph-experimentation-protocol.html)
closes the state-graph design on paper and names four measurements nobody has
taken. M00 of the bootstrap is committed, so the artifact contract, canonical
writer and evidence brands already exist. This plan does two things:

1. **Finalises how state graphs are generated** — the open architectural
   question the protocol leaves to implementation.
2. **Runs E1–E4 against `experimental/dataset/documenso`**, and says what goes
   in `experimental/`.

Preliminary numbers taken during planning already move two decisions, so they
are recorded here rather than discovered again later.

---

## What the target already told us

Measured directly from `experimental/dataset/documenso` (Prisma 6.19 + Postgres,
51 models, 163 migrations, commit `617f8cc20`).

| Measurement                                    | Value              | Protocol zone            |
| ---------------------------------------------- | ------------------ | ------------------------ |
| Scalar columns (excl. Prisma relation fields)  | 489                | —                        |
| enum / boolean / nullable-FK survivors         | 36 / 39 / 12 = 87  | **17.8% → MID (10–25%)** |
| If every numeric counted                       | 166                | 33.9% → BAD              |
| Live CHECK constraints in 163 migrations       | **2**              | named failure mode       |
| CHECK constraints that are numeric thresholds  | **0**              | —                        |
| Relational elements, one hop                   | 250                | —                        |
| Relational elements, two hops                  | 1272               | 5.1× — bound vindicated  |

Three consequences:

- **E1 lands mid-zone**, so the protocol's own guidance applies: a mechanical
  pre-clustering stage before selection is required, not optional.
- **`derived-from-code` is 100% of numeric thresholds here, not a fallback.**
  The provenance tag has to survive into the artifact and be visibly weaker.
- **Both surviving CHECK constraints are XOR-nullability invariants**, not
  thresholds — `(templateId IS NULL AND documentId IS NOT NULL) OR (...)`. The
  alphabet has no element type for that and should gain one (see below).

---

## The corpus, assessed

Three repos are checked out. Only one is a state-graph target, and the other two
are more useful than that sounds.

| Repo         | Language          | Declared domain schema | Verdict                          |
| ------------ | ----------------- | ---------------------- | -------------------------------- |
| `documenso`  | TS, Prisma        | 51 models, 163 migrations | **E1 / E2 / E4 target**       |
| `bun`        | Zig/Rust/C++ + TS | **none**               | detector negative control        |
| `langchain`  | Python (2541 .py) | none                    | out of boundary                  |

### bun is the best negative control available

It is the Bun runtime, not an application — but it would fool a structural
detector completely:

- `test/docker/docker-compose.yml` **builds two Postgres services** (plain and
  TLS), with healthchecks and pre-initialised PGDATA
- `src/js/internal/sql/postgres.ts` — it ships a Postgres client
- **2069 test files**, the largest suite in the corpus
- TypeScript throughout

Every structural signal says *valid, well-tested, containerised Postgres
target*. And the alphabet is **empty by construction**: bun's Postgres is a
fixture for testing its own driver, so no schema was ever declared to model a
domain. Tests create ad-hoc tables and drop them.

That distinction is worth naming, because it is a scope boundary the membership
rule implies but nobody has written down:

> An application declares a schema to model a domain, so the alphabet exists.
> A library uses a database as a fixture for its own driver, so there is nothing
> declared and the alphabet is empty.

This is the shopping-app example from technical-spec §02, inverted and made
concrete. If `@qarth/detect` and profile pass A classify bun as a valid target,
the structural/semantic split has failed — which makes bun a **test case for
M01/M02**, not a subject of E1–E4. It stays in the corpus for that reason.

### langchain is out of boundary

Python, 2 JS/TS files total, no SQL, no migrations, no `psycopg`/`sqlalchemy`/
`alembic`. It confirms the detector rejects a wrong-stack repo cheaply, and
nothing more. Low information, near-zero cost, keep it.

### The corpus needs two more repos

Neither an E3 thesis target nor the awkward case from protocol §04 is present.
Candidates below are **unverified** — they match on reputation and need the
static E1 pass run against them before any claim is made.

| Candidate     | Why                                                              | Slot         |
| ------------- | ---------------------------------------------------------------- | ------------ |
| `cal.com`     | Prisma + Postgres, booking state machine, substantial mocked vitest suite | **E3 thesis** |
| `twenty`      | NestJS + TypeORM, schema-per-workspace multi-tenancy             | awkward case |
| `trigger.dev` | Prisma + Postgres, queue-driven — would exercise `resource` elements | awkward case |
| `medusa`      | Commerce — the exact domain every design document argues from     | demo value   |

`twenty` is the sharpest threat to the membership rule: dynamic per-tenant
schemas mean the declaration is generated at runtime, which is precisely the case
"declared outside the implementation" was not written for. That is a reason to
run it, not to avoid it.

Selection can happen while S1–S4 run against documenso, and costs one static E1
pass per candidate.

---

## Architecture: how a state graph is generated

Five stages. The deterministic/model alternation is the same spine as the rest
of the system; each model stage is bracketed by deterministic ones.

```
ORM source ──┐
             ├─► SchemaFacts (IR) ──► alphabet.json ──► [pre-cluster] ──► states.json
live catalog ┘        deterministic         deterministic       model

routes + call graph ──────────────────────────► transitions.hypothesised.json
WAL decode during their suite ────────────────► transitions.observed.json
                                                        │
                                                   the diff = deliverable
```

### 1. Two alphabet sources, and their diff is a measurement

The protocol says "parse migrations or schema.prisma". Documenso shows why that
is not a choice between equals: Prisma's schema language **cannot express CHECK
constraints**, so both live constraints exist only in raw migration SQL.

- **`alphabet:static`** — parse ORM source through a per-stack adapter emitting a
  common `SchemaFacts` IR. Cheap, needs no boot, runs across 20 repos in an
  afternoon. This is what answers E1 as a *distribution* rather than an anecdote.
- **`alphabet:catalog`** — read `information_schema`, `pg_constraint`, `pg_enum`
  from the migrated database. Authoritative, stack-agnostic by construction,
  catches everything raw SQL added.

Keep both. The **static-vs-catalog diff is itself a finding**: it measures what
the cheap path misses, per stack, and we already know it is ≥2 elements on
documenso. Catalog is authoritative for a real run; static is what scales.

Provenance is best-effort: the catalog knows what exists, a grep over
`migrations/*.sql` maps each object back to the migration that last mentioned
it, tagged `provenance: inferred` when ambiguous.

### 2. Element types — one addition (decided)

Columnar, relational and resource stay as specified. Add a fourth:

- **Invariant** — a declared multi-column constraint, valuation
  `holds | violated | unknown`. Source: `pg_constraint` CHECK expressions and
  partial unique indexes.

```yaml
invariant:
  - element: Field.template_xor_document
    kind: check_xor
    values: [holds, violated, unknown]
    source: migrations/20231221101005_add_templates
    expr: "(templateId IS NULL AND documentId IS NOT NULL)
             OR (templateId IS NOT NULL AND documentId IS NULL)"
```

It passes the membership rule cleanly — a human wrote it in a migration — it is
WAL-observable, and on the first real repo it is the *only* thing CHECK
constraints gave us. Without it the CHECK parser returns nothing usable, and the
threshold-provenance finding reads as "no constraints exist" when the truth is
"constraints exist and say something the alphabet cannot hold".

This changes `alphabet.json`'s schema, so it lands in S1 rather than being
retrofitted.

### 3. Pre-clustering, because E1 is mid-zone

A mechanical stage between alphabet and selection, run **before** any model:

1. **Reachability filter** — drop elements on tables no route can write. Uses the
   static call graph (`tree-sitter` + hand-rolled call graph; CodeQL/Joern are
   the heavy alternative and are not on the critical path).
2. **Write-frequency filter** — after a first observed run, drop elements never
   written by any test. Ordering matters: this is a *second-pass* filter, and
   using it on the first pass would make the alphabet suite-derived, which is the
   tautology one layer down.
3. **Relational scoping** — one hop from profile-relevant tables only. Note this
   makes the relational count depend on `profile.json`, which does not exist
   until M02. Until then, scope by FK in-degree as a stand-in and label it.

Record the count after each filter. If reachability alone takes 17.8% under 10%,
the model never needs the frequency filter.

### 4. Transitions

**Hypothesised** — static reachability from route handlers to DB writes.
Over-approximates on purpose: "14 routes can reach an inventory write, 3 did" is
a stronger sentence than either half.

**Observed** — logical decoding. Relational predicates are *derived* from the
decoded stream with running counters, never queried against a snapshot; querying
costs N round-trips per action and races with anything asynchronous.

Transaction boundaries are level boundaries, free from the decoder. Documenso
uses 78 `$transaction` sites, overwhelmingly interactive style, so multi-statement
writes already share one XID — the grouping we want arrives for free.

### 5. Valuation change vs effect occurrence

Kept distinct in the schema from the start, not bolted on:

- a test producing **no effect at all** → decorative
- a test producing an effect with **no valuation change** → separate, weaker
  category (an idempotent PUT is not decorative; idempotency is a real property)

Collapsing them overstates the headline number, which is the number a skeptical
buyer attacks first.

---

## Attribution: the problem documenso surfaces

**126 of 125 Playwright specs import `@documenso/prisma` directly.** The suite
seeds and asserts against Postgres out-of-band, in the test runner's own process,
while the app server writes to the same database from its own pool. Both streams
land in one WAL.

Temporal windowing cannot separate them, and "exclude fixture setup from the
count" — which the protocol correctly flags as easy to get wrong — is not a
detail here. It is most of the traffic.

**Decided: `pg_logical_emit_message()`.** Postgres can inject a message directly
into the WAL stream, delivered in-order by logical decoding. A single Playwright
fixture hook emitting `qarth:test:start:<id>` / `:end:<id>` gives exact,
non-racy, in-stream test boundaries that survive parallel workers.

The honest cost, recorded so it is not forgotten: this is target-side code, so
free capture weakens from "zero instrumentation" to "zero *application*
instrumentation, one test-harness hook". Rows bounded by a message carry
`provenance: bounded`; anything outside a message window stays `inferred`, so the
weaker rows remain visibly weaker.

The hook lives in `experimental/overlays/documenso.test-hooks.ts` and is applied
to the target as a patch, never committed into the dataset clone — the clone must
stay at its pinned SHA for the census to be reproducible.

---

## Documenso is the wrong repo for E3

It is a strong E1, E2 and E4 target — real migration history, 30 enums, a genuine
document/recipient state machine, working compose, Prisma at the version we care
about. Keep it for those three.

But its test population is bimodal in a way that makes E3 uninformative:

- **9 vitest unit tests, none touching the database.**
- **125 Playwright specs, essentially all touching it directly.**

The thesis shape — "847 tests, 31 produced a write" — assumes a large mocked unit
suite. Documenso does not have one. E3 here returns either ~0% or ~100% depending
on which suite you point at, and the protocol's own zone guidance ("over 50% →
check whether it is unusually integration-heavy before revising anything")
already has its answer.

**Run E3 on documenso as an E4 vehicle** — it proves decoding works under Prisma
with a real suite — and select a second repo with a substantial mocked unit suite
for the thesis number itself.

---

## `experimental/` layout

Experiment code is **not** throwaway: E1 *is* `@qarth/alphabet`, and E2's
selection stage *is* the M01/M02 model boundary. Writing them twice is waste, and
the artifact contract from M00 already gives diffable, provenance-tagged output
for free.

So packages hold the code; `experimental/` holds data, harness and findings.

```
experimental/
  README.md                     what each dataset repo is for, and its pinned SHA
  dataset/                      gitignored — clones
    documenso/ bun/ langchain/
  corpus/
    repos.yaml                  SHA-pinned, shared with M01's corpus scan
  overlays/
    documenso.compose.yml       wal_level=logical, tmpfs, ephemeral port
    documenso.test-hooks.ts     the pg_logical_emit_message fixture hook
  runs/                         gitignored — raw outputs
    documenso/0001/{alphabet.*.json,states.*.json,transitions.*.json,manifest.json}
  results/                      COMMITTED — the numbers and the writeups
    E1-column-census.md
    E1-static-vs-catalog.md
    E2-selection-coherence.md
    E3-write-density.md
    E4-decoding-through-prisma.md
    unexpressible.md            the most valuable single output
```

New packages, each added to the `verify-layers` allowlist and root tsconfig
paths per [`CLAUDE.md`](CLAUDE.md):

| Package            | Tier          | Produces                                   |
| ------------------ | ------------- | ------------------------------------------ |
| `@qarth/schema`    | deterministic | `SchemaFacts` IR + prisma/catalog adapters |
| `@qarth/alphabet`  | deterministic | `alphabet.json`, pre-cluster stages        |
| `@qarth/sandbox`   | i/o           | compose overlay, boot, catalog read        |
| `@qarth/capture`   | i/o           | WAL decode → decoded event stream          |
| `@qarth/transitions` | deterministic | valuation bookkeeping → `transitions.json` |

---

## Execution order

Each step gates the next. Stop and report if a gate lands outside its zone.

**S1 — `@qarth/schema` + `@qarth/alphabet`, static path.** Prisma adapter,
element extraction, census. Reproduces the 17.8% number as a proper artifact with
`inputs` and `provenance`, then runs across all three dataset repos plus 10–15
more from `corpus/repos.yaml`.
*Gate (E1):* surviving-column ratio as a **distribution**, not one number. Under
10% → design holds. 10–25% → pre-clustering required. Over 25% → redesign.

**S2 — pre-clustering.** Reachability filter first, measured independently.
*Gate:* does 17.8% fall under 10% on reachability alone?

**S3 — boot + catalog.** Compose overlay with `wal_level=logical`, tmpfs,
ephemeral host port. `prisma migrate deploy`, then read the catalog.
*Gate:* static-vs-catalog alphabet diff. Expected ≥2 (the CHECK constraints); a
much larger diff means the Prisma adapter is wrong.

**S4 — E4, decoding through Prisma.** Slot attached, known write round-tripped,
transaction boundaries checked under pooling and concurrent workers, slot lag
behaviour confirmed.
*Gate:* clean / partial / unreliable. This gates everything downstream.

**S5 — E2, selection coherence.** Model gets `alphabet.json` and profile context,
never the implementation. Two seeds, diffed.
*Gate:* coherent + stable / coherent + unstable / plausible nonsense.

**S6 — E3, write density.** On documenso, as an E4 vehicle. Three numbers: tests
run, tests producing ≥1 write, tests producing a valuation change.
*Gate:* deferred to the second repo for the thesis reading.

---

## Verification

- `bun run verify` stays green at every step — new packages must land in the
  layer allowlist, carry a README, and stay under the 300-line cap.
- `alphabet.json` is a deterministic artifact: `verify:determinism` must hold it
  byte-identical under shuffled directory-read order.
- E1 is reproducible from a clean clone at the pinned SHA — the census is a
  committed number in `results/`, and re-running must reproduce it exactly.
- E4's gate is a positive control: write a known row, assert its before/after
  image arrives with the right XID before trusting any other number.
- Every observed transition row carries `bounded` or `inferred`. A run where
  everything is `inferred` has not measured what it claims to.

---

## Decided during planning

- **Attribution** by `pg_logical_emit_message`, with the free-capture cost stated
  rather than elided.
- **`invariant` element type** added to the alphabet in S1.
- **E3 deferred off documenso.** E1, E2 and E4 run here; the thesis number comes
  from a second repo.

## Open

1. **Second and third repos.** Candidates named above are unverified; the static
   E1 pass is what qualifies them. Recommended: `cal.com` for the E3 thesis
   number, `twenty` for the awkward case. Neither claim is safe to repeat until
   S1 has run against them.
2. **`profile.json` dependency** — relational scoping wants it and it is M02
   work. FK in-degree is the stand-in for S1; if the relational count is wildly
   off, that stand-in is the first suspect.
3. **`.gitignore` currently swallows the deliverable.** `experimental/*` ignores
   `results/`, `corpus/repos.yaml` and the overlays. If the dataset and its
   findings are the output of this version, that wants negations:

   ```gitignore
   experimental/*
   !experimental/README.md
   !experimental/corpus/
   !experimental/overlays/
   !experimental/results/
   ```

## Watch for

The protocol names the result to be most suspicious of: one that flatters the
design. Documenso already gave a mid-zone E1 and a CHECK-constraint finding that
contradicts an assumption, which is a good sign — the repo is pushing back. If
S5 and S6 come back clean on the first try, the response is the awkward second
repo, not a writeup.
