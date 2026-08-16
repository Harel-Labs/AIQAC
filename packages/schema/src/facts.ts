import { z } from "zod";

/**
 * SchemaFacts — the stack-neutral IR every alphabet is built from.
 *
 * Two producers, deliberately: a cheap per-ORM source parser that needs no boot
 * and scales to a corpus, and an authoritative read of the migrated catalog.
 * Their diff measures what the cheap path misses, which on the first real repo
 * is already non-zero — Prisma's schema language cannot express CHECK
 * constraints, so documenso's two live constraints exist only in raw SQL.
 */

export const originSchema = z.enum(["prisma", "typeorm", "sql-migrations", "catalog"]);
export type Origin = z.infer<typeof originSchema>;

/**
 * How completely the source could be read.
 *
 * `degraded` is the common case for type-analysis adapters run against a target
 * whose dependencies are not installed: imported base classes do not resolve,
 * so inherited members go missing silently. Recording it in the artifact is what
 * stops a partial alphabet reading as a complete one.
 */
export const fidelitySchema = z.enum(["full", "degraded", "blocked"]);
export type Fidelity = z.infer<typeof fidelitySchema>;

export const scalarKindSchema = z.enum([
  "enum",
  "boolean",
  "numeric",
  "datetime",
  "string",
  "json",
  "bytes",
  "unknown",
]);
export type ScalarKind = z.infer<typeof scalarKindSchema>;

export const referenceSchema = z.strictObject({
  table: z.string().min(1),
  column: z.string().min(1),
});

export const columnSchema = z.strictObject({
  table: z.string().min(1),
  name: z.string().min(1),
  kind: scalarKindSchema,
  /** The declared type verbatim, so a mis-classification is diagnosable. */
  rawType: z.string().min(1),
  enumRef: z.string().nullable(),
  nullable: z.boolean(),
  isList: z.boolean(),
  foreignKey: referenceSchema.nullable(),
  source: z.string().min(1),
});
export type Column = z.infer<typeof columnSchema>;

export const enumDeclSchema = z.strictObject({
  name: z.string().min(1),
  /** NOT sorted — declaration order is the enum's own order and carries meaning. */
  values: z.array(z.string()),
  source: z.string().min(1),
});
export type EnumDecl = z.infer<typeof enumDeclSchema>;

export const constraintKindSchema = z.enum(["check", "unique", "partial_unique"]);

export const constraintSchema = z.strictObject({
  name: z.string().min(1),
  table: z.string().min(1),
  kind: constraintKindSchema,
  /** Normalised to single-spaced one-line form so the same constraint hashes alike. */
  expression: z.string(),
  /** sort key: byte-wise by column name. */
  columns: z.array(z.string()),
  source: z.string().min(1),
});
export type Constraint = z.infer<typeof constraintSchema>;

export const tableSchema = z.strictObject({
  name: z.string().min(1),
  source: z.string().min(1),
});
export type Table = z.infer<typeof tableSchema>;

/**
 * A line the parser could not account for.
 *
 * The unexpressible discipline applied to parsing: anything not understood is
 * recorded rather than dropped, so "the schema has no CHECK constraints" and
 * "our parser cannot see CHECK constraints" never look the same in the output.
 */
/**
 * `unreadable` — we failed to read it. A gap in the adapter.
 * `observation` — we read it fine, and what we read is worth recording.
 *
 * Conflating these more than doubled n8n's apparent gap: 313 entries were
 * really 151 unresolved relations and 162 nullability disagreements, and only
 * the first kind is a hole in the alphabet.
 */
export const noteKindSchema = z.enum(["unreadable", "observation"]);
export type NoteKind = z.infer<typeof noteKindSchema>;

export const unparsedSchema = z.strictObject({
  kind: noteKindSchema,
  source: z.string().min(1),
  line: z.number().int().nonnegative(),
  text: z.string(),
  reason: z.string().min(1),
});
export type Unparsed = z.infer<typeof unparsedSchema>;

export const schemaFactsSchema = z.strictObject({
  origin: originSchema,
  fidelity: fidelitySchema,
  /**
   * Migration files read. Zero means CHECK constraints were never looked for —
   * which is a different statement from "there are none", and conflating the
   * two is how a gap in our reading becomes a finding about the target.
   */
  migrationsRead: z.number().int().nonnegative(),
  /** sort key: byte-wise by name. */
  tables: z.array(tableSchema),
  /** sort key: byte-wise by (table, name). */
  columns: z.array(columnSchema),
  /** sort key: byte-wise by name. */
  enums: z.array(enumDeclSchema),
  /** sort key: byte-wise by (table, name). */
  constraints: z.array(constraintSchema),
  /** sort key: byte-wise by (source, line). */
  unparsed: z.array(unparsedSchema),
});
export type SchemaFacts = z.infer<typeof schemaFactsSchema>;

export const SCHEMA_FACTS_ARTIFACT = "qarth.dev/schema-facts/1";

export function emptyFacts(origin: Origin, fidelity: Fidelity = "full"): SchemaFacts {
  return {
    origin,
    fidelity,
    migrationsRead: 0,
    tables: [],
    columns: [],
    enums: [],
    constraints: [],
    unparsed: [],
  };
}
