export const QARTH_VERSION = "0.0.01";

export {
  basisPoints,
  byteCompare,
  canonicalize,
  CanonicalError,
  type CanonicalOptions,
} from "#src/canonical.ts";

export {
  ArtifactError,
  envelopeSchema,
  readEnvelope,
  SCHEMA_ID,
  writeArtifact,
  type Artifact,
  type WriteArtifactOptions,
} from "#src/artifact.ts";

export {
  AppEvidence,
  appEvidenceBodySchema,
  SuiteEvidence,
  suiteEvidenceBodySchema,
  type AppEvidenceBody,
  type SuiteEvidenceBody,
} from "#src/evidence.ts";

export { MissingConfigError, readEnv, requireEnv } from "#src/config.ts";

export {
  findRepoRoot,
  gitSnapshot,
  gitStamp,
  gitStampSchema,
  type GitSnapshot,
  type GitStamp,
} from "#src/git.ts";

export { corpusViolation } from "#src/guard.ts";

export {
  InputRecorder,
  inputFileSchema,
  inputModeSchema,
  inputSetSchema,
  sha256,
  toRepoRelative,
  type InputFile,
  type InputMode,
  type InputSet,
} from "#src/inputs.ts";

export { isDeterministic, provenanceSchema, type Provenance } from "#src/provenance.ts";

export {
  manifestEntrySchema,
  manifestSchema,
  openRun,
  type Manifest,
  type ManifestEntry,
  type RunContext,
} from "#src/run.ts";

export { writeResult } from "#src/result.ts";
