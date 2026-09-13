export { parseArrayLiteral, readColumnar, type Reading } from "#src/columnar.ts";

export { deriveTransitions, MixedTransactionError } from "#src/derive.ts";

export { readInvariant } from "#src/invariant.ts";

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
  compareDeltas,
  compareOutOfVocabulary,
  compareWrites,
  deltaSchema,
  outOfVocabularySchema,
  spanSchema,
  TRANSITIONS_ARTIFACT,
  transitionSchema,
  transitionsBodySchema,
  withAttribution,
  writeSchema,
  type Attribution,
  type Delta,
  type DerivedTransition,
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
