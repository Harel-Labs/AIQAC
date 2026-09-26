# E1 — alphabet reduction

**Question.** How many declared schema columns survive the membership rule?

**Zones, written before the data** (protocol §01): under 10% good, 10–25%
workable but pre-clustering required, over 25% redesign.

Produced by `qarth alphabet <repo>`. Every number below is reproducible from the
SHA pinned in [`../corpus/repos.yaml`](../corpus/repos.yaml); the artifact carries
its own `inputs` hash and the target's commit.

---

## Result: **17.53% — MID zone**

Pre-clustering before selection is required, not optional.

| documenso                          |          |
| ---------------------------------- | -------- |
| tables                             | 51       |
| scalar columns                     | 485      |
| enum types declared                | 30       |
| enum columns                       | 34       |
| boolean columns                    | 39       |
| FK columns (nullable)              | 63 (12)  |
| numeric columns                    | 79       |
| — with a declared threshold        | **0**    |
| **columnar elements**              | **85**   |
| relational elements                | 126      |
| invariant elements                 | 2        |
| **E1 surviving-column ratio**      | **17.53%** |
| unparsed lines                     | 0        |

The parser accounted for every line of a 1275-line schema, so the ratio measures
the schema rather than the parser.

---

## Three findings

### 1. Zero numeric thresholds are declared

163 migrations contain **2 live CHECK constraints**, and neither bounds a number.

This is protocol §06's named failure arriving on the first repo: `derived-from-code`
is not the fallback for numeric thresholds, it is the *only* source. Since a
code-derived threshold enters as a hypothesis to be confirmed by observation and
never as an oracle, and since the code-scan is not built, **no numeric column
enters the alphabet at all** — 79 columns, zero elements.

Had numerics been admitted without a declared boundary the ratio would be 33.9%,
in the redesign zone. The membership rule is what keeps E1 out of it, which is a
point in the rule's favour and worth stating plainly.

### 2. The CHECK constraints that exist are not thresholds — they are invariants

Both are exclusive-arc nullability constraints:

```sql
CHECK (("templateId" IS NULL AND "documentId" IS NOT NULL) OR
       ("templateId" IS NOT NULL AND "documentId" IS NULL))
```

The protocol assumed CHECK → numeric buckets. Documenso says CHECK → XOR
invariants. They pass the membership rule cleanly — a human wrote them in a
migration, they are WAL-observable — but the alphabet as specified had no element
type that could hold them, so the parser would have returned nothing usable and
the finding would have read as *"no constraints exist"*.

The `invariant` element type was added for this. Both are now captured.

### 3. One hop is vindicated; the planning estimate was wrong

| bound     | relational elements |
| --------- | ------------------- |
| one hop   | **126**             |
| two hops  | ~1272               |

The planning note recorded 250 for one hop. That was an over-count from a
bidirectional adjacency walk. The correct figure is parent-side: 63 foreign keys
× 2 elements (existence + cardinality) = 126.

Two hops is roughly 10× one hop, not the 5× estimated. The bound is not
arbitrary.

---

## The corpus is mostly not targets

| Repo        | Result                        | What it tells us                 |
| ----------- | ----------------------------- | -------------------------------- |
| `documenso` | 17.53%, 213 elements          | the measurement                  |
| `bun`       | no declared schema            | correct rejection                |
| `langchain` | no declared schema            | correct rejection                |
| `n8n`       | no declared schema            | **false negative**               |

### bun rejects correctly, and it is the hard case

Every structural signal says valid target — two Postgres services built in its
test compose, a shipped Postgres client at `src/js/internal/sql/postgres.ts`,
2069 test files, TypeScript throughout. And its alphabet is empty **by
construction**, because its database is a fixture for testing its own driver
rather than a declared domain model.

> An application declares a schema to model a domain, so the alphabet exists.
> A library uses a database as a fixture for its own driver, so nothing was
> declared and the alphabet is empty.

The membership rule produced the right answer here without being told about
libraries, which is the strongest evidence in this run that the rule is doing
real work.

### n8n is a false negative, and it is the important one

n8n **does** have a declared domain model: 59 `@Entity` classes, 316 column
decorators, 88 relations, 57 Postgres migrations. The membership rule holds
perfectly. Our only adapter is Prisma, so we returned "no declared schema".

It breaks the static path in four independent ways:

1. **Declaration by decorator** — `@Column({ type: 'text', nullable: true })`.
   Needs a TypeORM adapter.
2. **Inheritance** — entities extend `WithTimestampsAndStringId`, so columns come
   from base classes. A per-file decorator scan misses them.
3. **Runtime-interpolated names** — migrations are TypeScript calling
   `queryRunner.query()` with template-literal SQL containing `${tablePrefix}`,
   interpolated **532 times**. The physical table name is not statically
   knowable, so neither is element identity.
4. **Dialect-dependent schema** — separate `postgresdb/` and `sqlite/` migration
   sets. There is no single "the schema" until you choose one and boot it.

**The catalog path handles all four for free.** Boot, migrate, read
`information_schema` — physical names resolved, prefix resolved, dialect
resolved, inheritance irrelevant.

That upgrades the plan's assessment. Catalog was "authoritative for a real run,
static is what scales". n8n says static does not scale *far enough* on its own:
one of four corpus repos is a valid target that only the catalog path can reach.

---

## What this changes

- **Pre-clustering is required.** 17.53% is mid-zone and the protocol's own
  guidance applies. Reachability filter first, measured on its own.
- **Build the catalog adapter before more static adapters.** One TypeORM adapter
  buys one stack; the catalog buys every stack that can be booted, and n8n needs
  it regardless.
- **Element identity needs prefix normalisation.** n8n's `tablePrefix` means one
  codebase yields different physical table names per deployment. `col:workflow_entity.active`
  and `col:n8n_workflow_entity.active` must be the same element.
- **The threshold-provenance question is answered and it is unfavourable.** Any
  weight placed on numeric thresholds rests entirely on a code scan that does not
  exist, whose output is a hypothesis. Do not quote a numeric-derived state as
  declared.

## Not measured

Relational scoping should be one hop from **profile-relevant** tables; there is
no `profile.json` yet, so all 63 foreign keys were used. The real figure after
scoping will be lower, and 126 is an upper bound.
