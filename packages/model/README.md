# @qarth/model

The gateway. Two backends: **Ollama** for local inference, **OpenRouter** for
BYOK hosted models.

## What it owns

| Module          | Owns                                                                |
| --------------- | ------------------------------------------------------------------- |
| `provider.ts`   | Backend handle, model identity, params, the private generator table |
| `ollama.ts`     | Local backend                                                       |
| `openrouter.ts` | Hosted BYOK backend                                                 |
| `registry.ts`   | `definePrompt`, `promptHash`                                        |
| `probe.ts`      | The health check and the noise-floor measurement                    |
| `run.ts`        | `run(prompt, input, options)` — the only path to a model            |

## The two backends are not equivalent, and the artifact says so

|             | Ollama                                | OpenRouter                         |
| ----------- | ------------------------------------- | ---------------------------------- |
| identity    | content digest                        | **none**                           |
| recorded as | `ollama/llama3.2:latest@a80c4f17acd5` | `openrouter/…@unpinned`            |
| routing     | one binary                            | upstream may vary per call         |
| seed        | honoured                              | advisory; most upstreams ignore it |
| noise floor | measured clean on this host           | expected dirty — measure it        |

A local model is a file with a hash. `anthropic/claude-sonnet-4` is a name
pointing at weights that can change underneath you, served by a provider that
may not be the same one twice. **A result produced against an unpinnable model
is less reproducible than one produced locally**, so `identity.digest` is null,
the model id carries `@unpinned`, and `qarth model check` says so out loud.

OpenRouter also reports which model actually served a request, which can differ
from the one asked for. **That** is what goes into provenance — what served it,
not what was requested.

## There is no raw `complete(prompt: string)`

Not as a style choice. A `string` parameter launders every nominal type at the
call site, and the branded evidence types in [`@qarth/core`](../core) are only as
strong as the absence of a stringly-typed door.

So the exported `ModelBackend` handle has **no generate method**. Generation
lives in a module-private `WeakMap` keyed on the handle and is reachable only
through `run()`, against a registered prompt whose input type the prompt itself
declares. Reaching a model with arbitrary text requires editing this package.

## Local inference buys two things a hosted API cannot

**A noise floor.** Ollama honours `seed`, so running the same seed twice
measures infrastructure nondeterminism directly. Selection instability can then
be separated from provider noise — which is not separable when a provider
batches, and which E2 needs in order to mean anything.

**Cheap model sweeps.** Swapping models costs a pull, so an experiment can
report a result _across_ model sizes rather than reporting one model's result as
if it were the mechanism's result. That distinction matters: a small model
producing nonsense says nothing about whether selection-over-a-fixed-vocabulary
works.

It also makes a claim true that the user-flow document flagged as false —
_"local is not offline"_ — at least for this stage. No prompt leaves the machine.

## Two contracts that look like details

**Models are pinned by digest, not by tag.** `ollama/llama3.2:latest@a80c4f17acd5`.
Tags move; the same tag on two machines is not necessarily the same weights, and
an experiment whose model identity drifts underneath it is not reproducible. Same
discipline the corpus applies to commit SHAs.

**Temperature is an integer in thousandths.** `temperatureMilli: 700` is 0.7.
Params are hashed with the canonical writer and artifact bodies carry no floats,
so the constraint arrives from the artifact contract and produces a better API
than it costs.

**Prompt hashing separates template from input.** `template` is hashed; `render`
interpolates. Hash the rendered text instead and a prompt change becomes
indistinguishable from an input change in the provenance, forever.

## What it must not do

- **No environment reads.** Host and API key are passed explicitly;
  [`@qarth/core`](../core)'s `readEnv` is the only sanctioned door to untracked
  input, and the CLI is what walks through it.
- **No secrets anywhere but the Authorization header.** Not on the handle, not
  in an error message, not in provenance. An error path is a bad place to start
  echoing a request body, so a failed call reports its status and nothing else.
- **No latency, no token counts in provenance.** Content-derived only — prompt
  id, prompt hash, model id, params hash, input hash. The SDK response object is
  right there and spreading it kills byte-identity for every model artifact.
- **No retries that hide a failure.** A model returning invalid JSON is a
  finding about the model, not a transient to paper over. `ModelOutputError`
  carries the raw text so it can be recorded.
- **No dependency on any stage package.** Prompts live with the stage that owns
  them, not here.
