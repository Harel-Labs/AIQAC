import { z } from "zod";

export const DETECTION_ARTIFACT = "qarth.dev/detection/1";

/**
 * One arm's proposal for one command, and whether it grounded.
 *
 * `grounded`/`groundingReason` are null when `command` is null — there was
 * nothing to check. Recorded even on a failed run: a `migrate-command-not-found`
 * body still says what was tried, which is the doctor's specification.
 */
export const armProposalSchema = z.strictObject({
  command: z.string().nullable(),
  grounded: z.boolean().nullable(),
  groundingReason: z.string().nullable(),
});
export type ArmProposal = z.infer<typeof armProposalSchema>;

export const detectionBodySchema = z.strictObject({
  arm: z.literal("deterministic"),
  nodeVersion: z.string().nullable(),
  /** What was actually read, in the order it fired. */
  signals: z.array(z.string()),
  install: armProposalSchema,
  migrate: armProposalSchema,
});
export type DetectionBody = z.infer<typeof detectionBodySchema>;
