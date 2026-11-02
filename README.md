# qarth

## Check current active tasks at Plans/tracker/qarth-work-board.html

An instrument, not a product. v0.0.01 answers two questions about an arbitrary
TypeScript/Node + Postgres repository:

1. **Can it be stood up cold?** How often, how long, and what specifically is
   missing when it fails.
2. **Does its existing test suite ever change state?** Run their suite with
   database capture on and count how many tests produce a durable write.

Its output is a dataset. Design documents live in [`Plans/`](Plans/); the
bootstrap this repository implements is
[`Plans/Tech/Bootstrap/`](Plans/Tech/Bootstrap/qarth-repository-bootstrap.html).

## Status — M00, foundations

```
bun install
bun link --cwd packages/cli    # puts `qarth` on PATH; undo with `bun unlink`
bun run verify                 # typecheck, lint, test, layers, conventions, determinism
```

`qarth` then works from any directory, including inside a dataset clone:

```
qarth doctor
qarth alphabet <repo> --out <dir>          # E1
qarth model list                           # local Ollama
qarth model check llama3.2:latest          # round-trip + noise floor
qarth model list --provider openrouter     # BYOK, needs OPENROUTER_API_KEY
```

Without the link, every command is `bun run packages/cli/src/index.ts …` from
the repo root only. The link is a development convenience and is not required by
CI, which invokes the entrypoint directly.

Built: canonical artifacts, evidence brands, run allocation.
Not yet: detect, alphabet, sandbox, runner, capture, mutation, report.

## Two invariants, enforced by the build

Everything else here is scaffolding around these.

**The evidence wall.** Profile pass A must never see test-suite evidence — if it
does, the suite's blind spots become the profile's blind spots and the gap
assessment is worthless. Four layers enforce it: nominal wrapper classes in
[`packages/core/src/evidence.ts`](packages/core/src/evidence.ts), no generic
artifact reader, an ESLint ban on casting to either evidence type, and (from
M02) a snapshot asserting the rendered pass-A prompt contains no suite token.

The cast ban is the load-bearing one. `@qarth/cli` imports every package, so it
can launder evidence with a single type assertion and no dependency rule would
ever see it.

**Detection stays model-free.** Detection output _is_ the dataset; a model
reachable from it means the corpus scan measures the prompt instead of the
world. [`scripts/verify-layers.ts`](scripts/verify-layers.ts) is an allowlist —
a package with no entry fails, and `--self-test` plants a `detect -> model` edge
and requires the check to catch it.

## Artifacts

Machine-produced artifacts are canonical JSON; human-authored files are YAML.
Both are committed. `.qarth/runs/` is not.

Byte-identity holds for **deterministic artifacts only**, given identical inputs
and identical producer version — model artifacts drift even at temperature zero,
and a gate that ignores that distinction fails on the first profile run and gets
disabled.

Run-scoped metadata (timestamps, durations, run ids) lives only in
`runs/NNNN/manifest.json`. `writeArtifact()` accepts no clock and no run id, so
there is no parameter through which one could arrive.

## Layout

```
packages/core        envelope, canonical JSON, evidence brands, run allocation
packages/driver      interface only — the approach is deferred by decision
packages/fixtures    paths and expected values over fixtures/
packages/cli         the orchestrator, and the only package that imports everything
corpus/repos.yaml    survey corpus, SHA-pinned          (M01)
fixtures/            synthetic target repos
scripts/             verify-layers, verify-determinism
crates/              empty until Rust earns its place
```

No build step: Bun executes TypeScript directly and each package's `exports`
points at `src/index.ts`. `tsc --noEmit` is a pure type-check. Running `qarth`
therefore requires Bun — correct for an internal instrument, stated so it is a
choice rather than a surprise.
