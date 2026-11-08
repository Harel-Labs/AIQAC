export {
  BOOT_ARTIFACT,
  bootBodySchema,
  BootError,
  bootOutcomeSchema,
  bootStageSchema,
  MIGRATE_ARTIFACT,
  migrateBodySchema,
  rungSchema,
  stageResultSchema,
  type BootBody,
  type BootOutcome,
  type BootStage,
  type MigrateBody,
  type Rung,
  type StageResult,
} from "#src/outcome.ts";

export {
  findDatabaseService,
  GENERATED_MARKER,
  resolveCompose,
  type ComposeResolution,
} from "#src/compose.ts";
export { classifyUpFailure, redactPaths, stderrOf } from "#src/diagnostics.ts";
export { checkCorpusGuard, corpusMutated } from "#src/guard.ts";
export {
  checkCounts,
  classifyInstallFailure,
  classifyMigrateFailure,
  DEFAULT_NODE_IMAGE,
  LEDGER_TABLE_IDENTIFIER,
  nodeImageFor,
  type VerifyCounts,
  type VerifyInput,
  type VerifyLedger,
} from "#src/migrate.ts";
export {
  checkReplicaIdentity,
  COUNT_NOT_FULL_SQL,
  runReplicaIdentity,
  SET_REPLICA_IDENTITY_SQL,
} from "#src/replica.ts";
export {
  applyMigrations,
  MIGRATION_DIR,
  MigrationApplyError,
  migrationAtLine,
  MigrationPlanError,
  planMigrations,
  readMigrationTexts,
  renderMigrationScript,
  type MigrationPlan,
  type RenderedScript,
} from "#src/apply.ts";
export {
  childCountsSql,
  quoteIdent,
  quoteLiteral,
  readChildCounts,
  readTableCounts,
  readTableRows,
  tableCountsSql,
  tableRowsSql,
  type ChildCount,
  type ChildEdge,
  type TableColumns,
  type TableCount,
  type TableRow,
} from "#src/baseline.ts";
export {
  CATALOG_SQL,
  catalogTableSchema,
  CENSUS_SQL,
  readCatalog,
  readCensusCounts,
  readServerVersion,
  type CatalogTable,
} from "#src/catalog.ts";
export { bootRate, type BootRate, type BootRun } from "#src/rate.ts";
export {
  containerIdFor,
  daemonReachable,
  readDatabaseCredentials,
  runInWorkspace,
  type DatabaseCredentials,
} from "#src/docker.ts";
export { armDeadline, onInterrupt, pendingCleanups, runCleanups } from "#src/interrupt.ts";
export { PsqlError, psqlJson, psqlScript } from "#src/psql.ts";
export {
  assertSlotName,
  changesSql,
  createSlotSql,
  DECODING_PLUGIN,
  decodedRowSchema,
  dropSlotSql,
  openSlot,
  readSlotState,
  slotExists,
  slotStateSchema,
  slotStateSql,
  type DecodedRow,
  type Slot,
  type SlotState,
} from "#src/slot.ts";
export { referencedEnvFiles, synthesiseEnv, type EnvSynthesis } from "#src/env.ts";
export { renderOverlay, writeOverlay, type OverlayOptions } from "#src/overlay.ts";
export { createWorkspace, type Workspace } from "#src/workspace.ts";
export { boot, type BootedSandbox, type BootOptions } from "#src/boot.ts";
