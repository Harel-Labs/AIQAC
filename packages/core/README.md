# @qarth/core

Types, schemas, and the two writers everything else goes through. Depends on
nothing internal — every other package depends on this one.

## What it owns

| Module          | Owns                                                                       |
| --------------- | -------------------------------------------------------------------------- |
| `canonical.ts`  | The only JSON serializer. Byte-wise key sort, no floats, no absolute paths |
| `artifact.ts`   | The envelope, `writeArtifact()`, `readEnvelope()`                          |
| `evidence.ts`   | `AppEvidence` / `SuiteEvidence` — the evidence wall's nominal types        |
| `inputs.ts`     | `InputRecorder`: what a stage read or stat-ed, and the content hash        |
| `provenance.ts` | Provenance union, and which kinds are byte-identity-eligible               |
| `run.ts`        | `openRun()` — the sole minter of run ids, and the only clock               |
| `result.ts`     | `writeResult()` — measured run-tier results at top level, failures beside  |
| `git.ts`        | Commit sha and dirty flag, recorded beside `inputs`, never in it           |

## What it must not do

- **No I/O beyond artifact read/write and `git`.** Stages own their own reads;
  core owns the shape of what they emit.
- **No knowledge of any pipeline stage.** If core needs to know what detect does,
  the abstraction is wrong.
- **No dependency on any `@qarth/*` package.** Enforced by
  [`scripts/verify-layers.ts`](../../scripts/verify-layers.ts).

## Two invariants live here

**`writeArtifact()` accepts no clock and no run id.** That is deliberate and
load-bearing: run-scoped metadata belongs in `runs/NNNN/manifest.json`, and the
absence of a parameter is what makes the rule unbreakable rather than
well-intentioned. If you find yourself wanting to add one, the answer is
`RunContext.record()`.

**Evidence is minted only by `AppEvidence.parse()` / `SuiteEvidence.parse()`.**
Both constructors are private and both classes carry a `#kind` private field, so
a plain object — or a spread of a real one — is not assignable. Forging one
requires a type assertion, which is an ESLint error repo-wide.

Compile-time coverage lives in `evidence.types.test.ts`, whose `@ts-expect-error`
directives fail the build if the nominal typing ever weakens.
