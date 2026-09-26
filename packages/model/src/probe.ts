import { z } from "zod";
import { definePrompt, promptHash } from "#src/registry.ts";
import { run } from "#src/run.ts";
import { isPinned, type ModelBackend, type ModelIdentity } from "#src/provider.ts";

/**
 * The gateway's own health check, and the noise-floor measurement.
 *
 * It lives here rather than in the CLI because prompts belong with whoever owns
 * generation, and this one is the gateway's self-test rather than any stage's
 * work. The CLI is a printer.
 *
 * Running the SAME seed twice measures infrastructure nondeterminism directly.
 * That floor is the reason local inference is worth the trade: a stability
 * number from E2 means nothing without knowing how much of the variation was
 * the model choosing differently versus the runtime being noisy. A hosted
 * provider that batches cannot separate the two.
 */

const PROBE_TEMPLATE =
  'Return JSON of the form {"picked": [...]} containing exactly the identifiers ' +
  "you were given, in the order given. Return nothing else.";

const PROBE = definePrompt({
  id: "model.probe",
  version: 1,
  template: PROBE_TEMPLATE,
  render: (input: { readonly ids: readonly string[] }) =>
    `${PROBE_TEMPLATE}\n\nIdentifiers: ${input.ids.join(", ")}`,
  output: z.object({ picked: z.array(z.string()) }),
});

export interface ProbeResult {
  readonly identity: ModelIdentity;
  readonly modelId: string;
  readonly promptHash: string;
  /** False for hosted models, which have no content digest to pin. */
  readonly pinned: boolean;
  /** How many identifiers came back. The prompt asked for all of them. */
  readonly returned: number;
  readonly asked: number;
  /** Same seed, same input, byte-identical output. False means a dirty floor. */
  readonly noiseFloorClean: boolean;
  readonly firstRaw: string;
  readonly secondRaw: string;
}

export async function probeBackend(
  backend: ModelBackend,
  model: string,
): Promise<ProbeResult | null> {
  const identity = await backend.identify(model);
  if (identity === null) {
    return null;
  }

  const input = { ids: ["col:Document.status", "col:Recipient.signingStatus"] };
  const options = { backend, model };

  const first = await run(PROBE, input, options);
  const second = await run(PROBE, input, options);

  return {
    identity,
    modelId: first.provenance.kind === "model" ? first.provenance.modelId : model,
    promptHash: promptHash(PROBE),
    pinned: isPinned(identity),
    returned: first.value.picked.length,
    asked: input.ids.length,
    noiseFloorClean: first.raw === second.raw,
    firstRaw: first.raw,
    secondRaw: second.raw,
  };
}
