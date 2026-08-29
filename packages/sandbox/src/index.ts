export {
  BOOT_ARTIFACT,
  bootBodySchema,
  BootError,
  bootOutcomeSchema,
  bootStageSchema,
  rungSchema,
  stageResultSchema,
  type BootBody,
  type BootOutcome,
  type BootStage,
  type Rung,
  type StageResult,
} from "#src/outcome.ts";

export {
  findDatabaseService,
  GENERATED_MARKER,
  resolveCompose,
  type ComposeResolution,
} from "#src/compose.ts";
export { classifyUpFailure, stderrOf } from "#src/diagnostics.ts";
export { checkCorpusGuard, corpusMutated } from "#src/guard.ts";
export { referencedEnvFiles, synthesiseEnv, type EnvSynthesis } from "#src/env.ts";
export { renderOverlay, writeOverlay, type OverlayOptions } from "#src/overlay.ts";
export { createWorkspace, type Workspace } from "#src/workspace.ts";
export { boot, type BootedSandbox, type BootOptions } from "#src/boot.ts";
