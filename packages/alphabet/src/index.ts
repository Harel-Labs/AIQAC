export {
  ALPHABET_ARTIFACT,
  alphabetBodySchema,
  basisPoints,
  censusSchema,
  columnarElementSchema,
  invariantElementSchema,
  relationalElementSchema,
  thresholdProvenanceSchema,
  type AlphabetBody,
  type Census,
  type ColumnarElement,
  type Element,
  type InvariantElement,
  type RelationalElement,
  type ThresholdProvenance,
} from "#src/elements.ts";

export { buildAlphabet } from "#src/build.ts";

export {
  displayLineCount,
  groupForDisplay,
  type DisplayGroup,
  type DisplayLine,
} from "#src/presentation.ts";

export {
  elementCountZone,
  extractionDiagnostics,
  survivalZone,
  type Diagnostic,
  type Verdict,
  type ZoneReading,
} from "#src/zones.ts";
