export {
  naiveBodySchema,
  naiveStateSchema,
  STATES_ARTIFACT,
  stateSchema,
  statesBodySchema,
  valuationSchema,
  type ElementView,
  type NaiveBody,
  type NaiveState,
  type State,
  type StatesBody,
  type Valuation,
} from "#src/schema.ts";

export { anchorTableOf } from "#src/anchor.ts";

export {
  groundStates,
  groundingPasses,
  VIOLATION_KINDS,
  type GroundingResult,
  type Violation,
  type ViolationKind,
} from "#src/ground.ts";

export {
  canonicaliseStates,
  extensionKey,
  type CanonicalPair,
  type CanonicalState,
} from "#src/canonicalize.ts";

export {
  compareRuns,
  contradicts,
  isExactMatch,
  isPartialMatch,
  jaccard,
  pairwiseAgreement,
  type AgreementResult,
  type PairwiseResult,
} from "#src/compare.ts";

export {
  matchNaiveStates,
  tokenise,
  type PosthocMatch,
  type PosthocResult,
} from "#src/posthoc.ts";

export {
  applyRenaming,
  DOCUMENSO_RENAMING,
  FORMBRICKS_RENAMING,
  renamingConsistencyCheck,
  renamingHash,
  type ConsistencyResult,
  type RenamingMap,
} from "#src/rename.ts";

export {
  DOCUMENSO_DECOY_IDS,
  DOCUMENSO_DECOY_TABLES,
  DOCUMENSO_DECOYS,
} from "#src/decoys.ts";

export {
  buildSelectionPayload,
  naiveInputHash,
  NAIVE_PROMPT,
  SELECTION_PROMPT,
  type NaiveInput,
  type SelectionInput,
} from "#src/prompts.ts";
