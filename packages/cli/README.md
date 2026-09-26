# @qarth/cli

The orchestrator, and the only package permitted to import everything.

## The consequence of that privilege

Because it imports every package, it is the one place the package-graph
allowlist structurally cannot protect. It can hand suite evidence to profile
pass A with a single type assertion and
[`verify-layers.ts`](../../scripts/verify-layers.ts) will never see it.

The evidence wall holds here through the ESLint cast ban — `as AppEvidence`,
`as SuiteEvidence` and `as unknown as` are errors repo-wide. Treat that rule as
load-bearing infrastructure, not lint noise: disabling it for one line disables
the wall.

## Commands

| Command   | Status                                           |
| --------- | ------------------------------------------------ |
| `version` | live                                             |
| `doctor`  | live — reports what this build can and cannot do |
| `run`     | M04                                              |
| `scan`    | M01                                              |
| `stats`   | M01                                              |

`--only <stage>` and `--from <artifact>` are required by the milestone gates
themselves: every gate re-runs one stage across a corpus without the others. They
are not a convenience.

## What it must not do

- No pipeline logic. Sequencing and I/O plumbing only — if a decision is being
  made here, it belongs in the stage that owns it.
- No artifact construction. Stages build artifacts; the CLI moves them.
