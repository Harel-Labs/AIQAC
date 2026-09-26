# experimental/

Where the four state-graph experiments run. The protocol is
[`Plans/Overall/state-graph-experimentation-protocol.html`](../Plans/Overall/state-graph-experimentation-protocol.html).

**Experiment code is not here.** E1 *is* `@qarth/alphabet` and E2's selection
stage *is* the model boundary — writing them twice is waste, and the artifact
contract already gives diffable, provenance-tagged output for free. Packages hold
the code; this directory holds data, harness and findings.

```
corpus/repos.yaml    the corpus, SHA-pinned. Committed.
overlays/            compose overlays and target-side hooks. Committed.
results/             the numbers and the writeups. Committed — this is the deliverable.
dataset/             clones. Gitignored.
runs/                raw outputs. Gitignored.
```

## The corpus is not all targets

| Repo        | Role              | For                                        |
| ----------- | ----------------- | ------------------------------------------ |
| `documenso` | target            | E1, E2, E4                                 |
| `bun`       | negative control  | proving the detector rejects it            |
| `langchain` | out of boundary   | proving a wrong-stack repo is cheap to reject |

`bun` earns its place by being the repo that *should* fool a structural
detector: two Postgres services built in its test compose, a shipped Postgres
client, 2069 test files, TypeScript throughout — and an alphabet that is empty by
construction, because its database is a fixture for testing its own driver rather
than a declared domain model.

> An application declares a schema to model a domain, so the alphabet exists.
> A library uses a database as a fixture for its own driver, so nothing was
> declared and the alphabet is empty.

If `detect` and profile pass A ever classify `bun` as a valid target, the
structural/semantic split has failed.

## Reproducing a run

Clones must sit at the SHA pinned in `corpus/repos.yaml`. The census is a
committed number; re-running it against a different commit does not reproduce it,
and a census that cannot be reproduced is an anecdote.

Target-side patches — the `pg_logical_emit_message` test hook — are applied from
`overlays/` at run time and never committed into a clone, for the same reason.

## Decision zones were written before the data

Recorded in the protocol, §01. If a zone is revised after seeing a result,
record that it was revised and why. Deciding what counts as a good number after
seeing the number is how a threshold slips.
