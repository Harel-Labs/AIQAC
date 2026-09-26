import { z } from "zod";

/**
 * The alphabet.
 *
 * Membership rule: an element enters if it was **declared outside the
 * implementation**. Schema columns, foreign keys and constraints were written in
 * a file separate from the logic, usually before the handler existed. Heap
 * variables and loop counters were not declared anywhere — they exist as a
 * consequence of how the code turned out.
 *
 * That is the tautology test expressed as a type boundary, and three properties
 * follow: deterministic, so alphabet.json is diffable; bias-proof, because a
 * model can only combine symbols already present; and comparable, because the
 * same rule everywhere means a score means the same thing on two repos.
 */

export const thresholdProvenanceSchema = z.enum([
  /** A CHECK constraint declared the boundary. Free and strong. */
  "check-constraint",
  /** A comparison operator in code. A hypothesis to be confirmed by observation. */
  "derived-from-code",
  /** No boundary found, so the column does not enter the alphabet. */
  "none",
]);
export type ThresholdProvenance = z.infer<typeof thresholdProvenanceSchema>;

const base = {
  /** Stable within a schema version. Byte-wise sortable. */
  id: z.string().min(1),
  source: z.string().min(1),
  /**
   * Set when this element is a strict function of another — a coarsening that
   * carries no independent information.
   *
   * `fk_existence` is `cardinality != zero`, so 63 of documenso's 229 elements
   * are determined by another 63. Keeping them is right: `exists` is what a
   * state usually wants to be named with. But two seeds encoding the same state
   * as `existence=exists` and `cardinality=many` are agreeing, and a comparison
   * that cannot see that measures the schema's encoding freedom rather than the
   * selector. The comparator expands derived elements before diffing.
   */
  derivedFrom: z.string().nullable(),
};

export const columnarElementSchema = z.strictObject({
  ...base,
  kind: z.literal("columnar"),
  subkind: z.enum(["enum", "boolean", "nullable_fk", "numeric", "enum_set"]),
  table: z.string().min(1),
  column: z.string().min(1),
  /** NOT sorted: for enums this is declaration order, which carries meaning. */
  values: z.array(z.string()),
  thresholdProvenance: thresholdProvenanceSchema,
  /** Where the numeric boundary came from, verbatim. Null for non-numerics. */
  thresholdRef: z.string().nullable(),
});
export type ColumnarElement = z.infer<typeof columnarElementSchema>;

export const relationalElementSchema = z.strictObject({
  ...base,
  kind: z.literal("relational"),
  /**
   * `fk_existence` is a coarsening of `fk_cardinality` — zero versus non-zero.
   * Both are kept: existence is what a state usually cares about, cardinality
   * catches the one-to-many transition that existence cannot see.
   */
  subkind: z.enum(["fk_existence", "fk_cardinality"]),
  childTable: z.string().min(1),
  childColumn: z.string().min(1),
  parentTable: z.string().min(1),
  parentColumn: z.string().min(1),
  values: z.array(z.string()),
});
export type RelationalElement = z.infer<typeof relationalElementSchema>;

export const invariantElementSchema = z.strictObject({
  ...base,
  kind: z.literal("invariant"),
  subkind: z.enum(["check_xor", "check_expr", "partial_unique"]),
  table: z.string().min(1),
  /** sort key: byte-wise by column name. */
  columns: z.array(z.string()),
  expression: z.string(),
  values: z.array(z.string()),
});
export type InvariantElement = z.infer<typeof invariantElementSchema>;

export type Element = ColumnarElement | RelationalElement | InvariantElement;

export const censusSchema = z.strictObject({
  tables: z.number().int().nonnegative(),
  /** Scalar columns. Excludes ORM relation-navigation fields, which are not columns. */
  columns: z.number().int().nonnegative(),
  enumTypes: z.number().int().nonnegative(),

  enumColumns: z.number().int().nonnegative(),
  booleanColumns: z.number().int().nonnegative(),
  foreignKeyColumns: z.number().int().nonnegative(),
  nullableForeignKeyColumns: z.number().int().nonnegative(),
  numericColumns: z.number().int().nonnegative(),
  /** Array columns. Only those over a declared member space yield elements. */
  listColumns: z.number().int().nonnegative(),

  /**
   * A numeric column enters only with a declared boundary. If this is zero while
   * numericColumns is large, `derived-from-code` is the primary threshold source
   * rather than the fallback — a named failure mode, and it changes how much
   * weight the threshold can carry.
   */
  numericWithDeclaredThreshold: z.number().int().nonnegative(),

  /**
   * METRIC 1 — a fraction. Columns yielding at least one element, over all
   * columns. The zones apply to this and to nothing else.
   *
   * NOT element count over column count: decomposing one enum array into
   * sixteen elements changes the numerator's unit and the result stops being a
   * fraction. That error produced three wrong published values before anyone
   * noticed the arithmetic had changed shape.
   */
  survivingColumns: z.number().int().nonnegative(),
  survivingColumnRatio: z.number().int().nonnegative(),

  columnarElements: z.number().int().nonnegative(),
  relationalElements: z.number().int().nonnegative(),
  invariantElements: z.number().int().nonnegative(),

  /** METRIC 2 — a count. What the model selects over, and what E2 tests. */
  totalElements: z.number().int().nonnegative(),
  /**
   * Elements carrying information no other element already carries.
   *
   * The tractability zone reads THIS, not totalElements: a vocabulary padded
   * with coarsenings is not harder to select over, it is only longer.
   */
  independentElements: z.number().int().nonnegative(),

  /** Zero migrations read means CHECK constraints were never looked for. */
  migrationsRead: z.number().int().nonnegative(),
  checkConstraints: z.number().int().nonnegative(),
  checkConstraintsThatAreThresholds: z.number().int().nonnegative(),
  /** Genuine gaps — things the adapter could not read. */
  unreadableNotes: z.number().int().nonnegative(),
  /** Read fine, and worth recording. Not a gap. */
  observationNotes: z.number().int().nonnegative(),
});
export type Census = z.infer<typeof censusSchema>;

export const noteSchema = z.strictObject({
  kind: z.enum(["unreadable", "observation"]),
  source: z.string(),
  line: z.number().int().nonnegative(),
  text: z.string(),
  reason: z.string(),
});
export type Note = z.infer<typeof noteSchema>;

export const alphabetBodySchema = z.strictObject({
  /** How completely the source was read. `degraded` means members may be missing. */
  fidelity: z.enum(["full", "degraded", "blocked"]),
  /** sort key: byte-wise by id. */
  columnar: z.array(columnarElementSchema),
  relational: z.array(relationalElementSchema),
  invariant: z.array(invariantElementSchema),
  /**
   * The unexpressible list, carried rather than counted.
   *
   * The protocol calls this "the most valuable single output of the whole
   * exercise". Keeping only a tally inverted that, and establishing what one
   * tally actually contained required a throwaway script.
   *
   * sort key: byte-wise by (source, line).
   */
  notes: z.array(noteSchema),
  census: censusSchema,
});
export type AlphabetBody = z.infer<typeof alphabetBodySchema>;

export const ALPHABET_ARTIFACT = "qarth.dev/alphabet/1";

/**
 * Ratios are stored as basis points, because artifact bodies carry no floats —
 * `0.1 + 0.2` renders differently across engines and byte-identity dies with it.
 * Rendering back to a percentage is @qarth/report's job.
 */
export function basisPoints(numerator: number, denominator: number): number {
  if (denominator === 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10000);
}
