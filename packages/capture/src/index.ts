export { parseArrayLiteral, readColumnar, type Reading } from "#src/columnar.ts";

export {
  decodeTransaction,
  DecodingFramingError,
  frameTransactions,
  UnsupportedDecodingError,
  type DecodedTransaction,
  type DecodingCatalog,
  type DecodingTable,
  type FramedLine,
  type FramedTransaction,
  type SlotRow,
  type ToastNote,
} from "#src/decoded.ts";

export {
  attributeSpans,
  MARKER_PREFIX,
  parseMarker,
  testWrites,
  type AttributedStream,
  type SpannedMessage,
  type AttributedTransaction,
  type Marker,
  type TestWrites,
} from "#src/spans.ts";

export {
  DecodingParseError,
  parseTestDecodingLine,
  type ChangeLine,
  type DecodedColumn,
  type DecodedLine,
  type DecodedValue,
  type MessageLine,
  type QualifiedTable,
} from "#src/test-decoding.ts";

export { deriveTransitions, MixedTransactionError } from "#src/derive.ts";

export { isTwoColumnExclusiveArc, readInvariant } from "#src/invariant.ts";

export { InstanceMirror, UnseededInstanceError, type BaselineRow } from "#src/mirror.ts";

export {
  BaselineMismatchError,
  cardinalityOf,
  existenceOf,
  RelationalCounts,
  type BaselineCount,
  type Cardinality,
  type CountMove,
} from "#src/relational.ts";

export {
  checkImages,
  columnValue,
  IncompleteImageError,
  MalformedChangeError,
  MissingBeforeImageError,
  ROW_OPS,
  type Row,
  type RowChange,
  type RowOp,
} from "#src/row.ts";

export {
  attributionSchema,
  compareOutOfVocabulary,
  compareValuations,
  compareWrites,
  deltasOf,
  outOfVocabularySchema,
  spanSchema,
  TRANSITIONS_ARTIFACT,
  transitionSchema,
  transitionsBodySchema,
  valuationSchema,
  withAttribution,
  writeSchema,
  type Attribution,
  type DerivedTransition,
  type ElementValuation,
  type OutOfVocabulary,
  type Span,
  type Transition,
  type TransitionsBody,
  type Write,
} from "#src/transitions.ts";

export { unexpressibleWrites } from "#src/unexpressible.ts";

export {
  enumSetMember,
  instanceKeyOf,
  MissingPrimaryKeyError,
  primaryKeyOf,
  type CaptureElement,
  type ColumnarSpec,
  type InvariantSpec,
  type RelationalSpec,
  type Vocabulary,
} from "#src/vocabulary.ts";
