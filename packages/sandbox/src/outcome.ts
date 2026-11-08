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
  /** Run the target's own install command, containerised. Phase A. */
  "install",
  /** Run the target's own migration command, containerised. Phase A. */
  "migrate",
  /** Verify by query, never by exit code. Phase A. */
  "verify",
  /**
   * Set every public table to REPLICA IDENTITY FULL, then count the ones that
   * still are not. Without it logical decoding sends no before-image, and
   * capture cannot tell "unchanged" from "unseen". E4 prep.
   */
  "replica-identity",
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

  // install
  /** The lockfile does not match what's installable — drift, not a corpus fact about the schema. */
  "install-lockfile-drift",
  /** A native addon failed to build inside the container. */
  "install-native-module",
  /** A registry needing auth this instrument does not have. */
  "install-private-registry",
  /** The declared node version is not what the container image provides. */
  "install-node-version",
  /** A registry hiccup — retried once, still failed. Not the corpus's fault. */
  "registry-transient",

  // migrate
  /** Neither arm proposed a migrate command that resolved. */
  "migrate-command-not-found",
  /** The migrate command ran and exited non-zero. */
  "migrate-failed",
  /**
   * Exited 0 and the verify stage's queries came back short. The lesson this
   * whole taxonomy generalises from: a migration that half-applies exits 0
   * and looks identical to one that worked.
   */
  "migrate-partial",
  "seed-failed",

  // replica-identity
  /**
   * A public table still lacks REPLICA IDENTITY FULL after it was set, or the
   * count could not be read. Capture would decode its updates and deletes with
   * no before-image.
   */
  "replica-identity-wrong",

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

export const MIGRATE_ARTIFACT = "qarth.dev/migrate/2";

/**
 * `migrate.json`'s body — the boot result plus which commands produced it.
 *
 * Deterministic tier for this round: only the deterministic arm runs, so the
 * artifact is byte-identical for a fixed repo and fixed resolved commands.
 * Once the model arm exists, a run that used it moves to run tier — see
 * `@qarth/detect`'s README for why that boundary sits at the CLI, not here.
 */
export const migrateBodySchema = z.strictObject({
  install: z.string().nullable(),
  migrate: z.string().nullable(),
  nodeImage: z.string().min(1),
  /**
   * The npm that actually ran the install, probed inside the same container
   * and workspace. Null only when the probe could not read one. Recorded
   * because a version the repository pins and a version the image happens to
   * ship are different facts, and E5 round 02 confused them.
   */
  npmVersion: z.string().nullable(),
  boot: bootBodySchema,
});
export type MigrateBody = z.infer<typeof migrateBodySchema>;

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
