import { byteCompare } from "@qarth/core";
import {
  emptyFacts,
  type Column,
  type Constraint,
  type EnumDecl,
  type ScalarKind,
  type SchemaFacts,
  type Table,
  type Unparsed,
} from "#src/facts.ts";

/**
 * Resolution — turning a parsed Prisma schema into SchemaFacts.
 *
 * Kept separate from the parser because the two fail differently. The parser
 * fails on syntax it has not seen; this fails on semantics — a relation whose
 * target was renamed by `@@map`, a foreign key pointing at a column that does
 * not exist. Splitting them means a fix to one cannot quietly change the other.
 */

export interface RelationEdge {
  readonly fromModel: string;
  readonly toModel: string;
  readonly fields: readonly string[];
  readonly references: readonly string[];
}

export interface FieldDraft {
  readonly model: string;
  readonly field: string;
  readonly type: string;
  readonly isList: boolean;
  readonly nullable: boolean;
  readonly line: number;
}

export interface AssembleInput {
  readonly source: string;
  readonly drafts: readonly FieldDraft[];
  readonly edges: readonly RelationEdge[];
  readonly enums: readonly EnumDecl[];
  readonly constraints: readonly Constraint[];
  readonly unparsed: readonly Unparsed[];
  readonly enumNames: ReadonlySet<string>;
  readonly modelNames: ReadonlySet<string>;
  /** `@@map` — model name to physical table name. */
  readonly tableAlias: ReadonlyMap<string, string>;
  /** `@map` — `Model.field` to physical column name. */
  readonly columnAlias: ReadonlyMap<string, string>;
}

export function classifyScalar(type: string, enums: ReadonlySet<string>): ScalarKind {
  if (enums.has(type)) {
    return "enum";
  }
  switch (type) {
    case "Boolean":
      return "boolean";
    case "Int":
    case "BigInt":
    case "Float":
    case "Decimal":
      return "numeric";
    case "DateTime":
      return "datetime";
    case "String":
      return "string";
    case "Json":
      return "json";
    case "Bytes":
      return "bytes";
    default:
      return "unknown";
  }
}

function byTableName(
  a: { table: string; name: string },
  b: { table: string; name: string },
): number {
  return byteCompare(a.table, b.table) || byteCompare(a.name, b.name);
}

export function assemble(input: AssembleInput): SchemaFacts {
  const dbTable = (model: string): string => input.tableAlias.get(model) ?? model;
  const dbColumn = (model: string, field: string): string =>
    input.columnAlias.get(`${model}.${field}`) ?? field;

  // Physical names on both ends, so these facts line up with what the catalog
  // will report when the same schema is read from a migrated database.
  const fkTarget = new Map<string, { table: string; column: string }>();
  for (const edge of input.edges) {
    for (let i = 0; i < edge.fields.length; i += 1) {
      const local = edge.fields[i];
      const remote = edge.references[i];
      if (local === undefined || remote === undefined) {
        continue;
      }
      fkTarget.set(`${edge.fromModel}.${local}`, {
        table: dbTable(edge.toModel),
        column: dbColumn(edge.toModel, remote),
      });
    }
  }

  const tables: Table[] = [];
  const columns: Column[] = [];
  const seenTables = new Set<string>();

  for (const draft of input.drafts) {
    // Relation navigation fields are not columns. The scalar foreign key is a
    // separate field, and counting both inflates the census by roughly a quarter.
    if (input.modelNames.has(draft.type)) {
      continue;
    }
    const table = dbTable(draft.model);
    if (!seenTables.has(table)) {
      seenTables.add(table);
      tables.push({ name: table, source: input.source });
    }
    columns.push({
      table,
      name: dbColumn(draft.model, draft.field),
      kind: classifyScalar(draft.type, input.enumNames),
      rawType: draft.type,
      enumRef: input.enumNames.has(draft.type) ? draft.type : null,
      nullable: draft.nullable,
      isList: draft.isList,
      foreignKey: fkTarget.get(`${draft.model}.${draft.field}`) ?? null,
      source: input.source,
    });
  }

  return {
    ...emptyFacts("prisma"),
    tables: [...tables].sort((a, b) => byteCompare(a.name, b.name)),
    columns: [...columns].sort(byTableName),
    enums: [...input.enums].sort((a, b) => byteCompare(a.name, b.name)),
    constraints: [...input.constraints]
      .map((c) => ({ ...c, table: dbTable(c.table) }))
      .sort(byTableName),
    unparsed: [...input.unparsed].sort(
      (a, b) => byteCompare(a.source, b.source) || a.line - b.line,
    ),
  };
}
