import { z } from "zod";

/**
 * The boot failure taxonomy — written before anything has been booted.
 *
 * Free-text failure modes across thirty repositories do not aggregate, and this
 * enum is also the v0.0.02 doctor's data model. Deciding what counts as a
 * failure mode after seeing the failures is how the categories get fitted to
 * whatever happened to break first.
 *
 * Boot is not one thing. Review 03 established that installing a target's
 * dependencies is most of the work of booting it — lockfile drift, native
 * modules, private registries and node-version pins are the same failure modes
 * that make a cold boot unreliable — so each stage carries its own outcome.
 */

export const bootStageSchema = z.enum([
  /**
   * A snapshot of the origin is taken before `workspace` runs; this stage
   * re-reads it once the pipeline is done — whether it succeeded or failed —
   * and fails if the origin moved. `createWorkspace` is the only stage that
   * ever touches `options.repo` (to copy it), so this closes the whole window
   * a boot had to mutate the corpus, on every exit path, not only the
   * successful one. The workspace-isolation invariant, mechanised rather than
   * trusted.
   */
  "guard",
  /** Copy the pinned clone into a disposable workspace. */
  "workspace",
  /** Find or generate a compose file. */
  "resolve",
  /** Write the overlay beside theirs, never into theirs. */
  "overlay",
  /** Create the `.env` files compose references, from the target's examples. */
  "env",
  /** `docker compose up`. */
  "up",
  /** Wait for the database to accept connections. */
  "health",
]);
export type BootStage = z.infer<typeof bootStageSchema>;

export const bootOutcomeSchema = z.enum([
  "ready",

  // guard
  /**
   * The origin clone's git status changed during the boot. Not a boot failure
   * mode — an instrument-safety violation. It overrides whatever the other
   * stages reported, because a mutated corpus makes every other field in the
   * artifact suspect.
   */
  "corpus-mutated",

  // resolve
  /** No rung produced a compose file. */
  "no-compose",
  /** A compose file exists and does not parse or validate. */
  "compose-invalid",
  /** Compose parsed, and no service in it looks like a database. */
  "no-database-service",

  // up
  "image-pull-failed",
  "up-failed",
  /** A host port was already bound. Should be impossible once ports are overridden. */
  "port-conflict",

  // health
  /** The container started and the database never accepted connections. */
  "service-unhealthy",
  /**
   * Compose names a file that does not exist and no example could seed it.
   * Distinct from `service-unhealthy`: nothing about it improves with waiting.
   */
  "env-missing",
  /** The server came up without the setting the overlay asked for. */
  "wal-level-wrong",

  // any stage
  "timeout",
  "workspace-failed",
]);
export type BootOutcome = z.infer<typeof bootOutcomeSchema>;

/**
 * Which rung of the resolution ladder produced the compose file.
 *
 * `generated` output carries an `x-qarth-generated` marker and is skipped by
 * rung 1 on the next run — otherwise our own output becomes an input and the
 * boot-success rate climbs silently across reruns.
 */
export const rungSchema = z.enum(["their-compose", "devcontainer", "dockerfile", "generated"]);
export type Rung = z.infer<typeof rungSchema>;

export const stageResultSchema = z.strictObject({
  stage: bootStageSchema,
  outcome: bootOutcomeSchema,
  durationMs: z.number().int().nonnegative(),
  /** Never a raw command dump — a stage that fails says which stage and why. */
  detail: z.string(),
});
export type StageResult = z.infer<typeof stageResultSchema>;

export const bootBodySchema = z.strictObject({
  outcome: bootOutcomeSchema,
  /** Null when resolution never got that far. */
  rung: rungSchema.nullable(),
  composeFiles: z.array(z.string()),
  databaseService: z.string().nullable(),
  /** The image verbatim. Two corpus targets already differ: postgres:15 and pgvector pg18. */
  databaseImage: z.string().nullable(),
  /** Ephemeral, assigned by the daemon. Zero when the database never came up. */
  hostPort: z.number().int().nonnegative(),
  logicalDecoding: z.boolean(),
  /** sort key: execution order, which is the order stages ran. */
  stages: z.array(stageResultSchema),
  totalMs: z.number().int().nonnegative(),
});
export type BootBody = z.infer<typeof bootBodySchema>;

export const BOOT_ARTIFACT = "qarth.dev/boot/1";

export class BootError extends Error {
  readonly outcome: BootOutcome;
  readonly stage: BootStage;
  readonly detail: string;

  constructor(stage: BootStage, outcome: BootOutcome, detail: string) {
    super(`${stage}: ${outcome} — ${detail}`);
    this.name = "BootError";
    this.stage = stage;
    this.outcome = outcome;
    this.detail = detail;
  }
}
