export { pairArms, type Arms, type ProducedCandidate } from "#src/arms.ts";

export {
  CANDIDATE_ORIGIN,
  candidateKey,
  compareCandidates,
  enumerateCandidates,
  type Candidate,
} from "#src/candidates.ts";

export {
  TEST_VERDICTS,
  UnknownTestError,
  writeDensity,
  type DensityCounts,
  type TestDensity,
  type TestVerdict,
  type WriteDensity,
} from "#src/density.ts";

export {
  assembleGraph,
  GRAPH_ARTIFACT,
  graphBodySchema,
  type GraphBody,
  type GraphInput,
} from "#src/graph.ts";

export {
  compareEdges,
  observedEdges,
  projectTransition,
  type ObservedEdge,
  type Projection,
} from "#src/project.ts";

export type { StateView, TestRecord } from "#src/views.ts";
