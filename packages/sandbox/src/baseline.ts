import { z } from "zod";
import { psqlJson } from "#src/psql.ts";

/**
 * The baselines a slot's consumer is seeded from, taken while nothing writes.
 *
 * Values are selected as `::text`, which is the type's output function — the
 * same text `test_decoding` prints. JSON encodings of rows are not: `row_to_json`
 * renders a timestamp as `2026-09-14T10:55:11` where the decoder says
 * `2026-09-14 10:55:11`, and a baseline in a different spelling from the stream
 * would read as every row having changed.
 *
 * Shapes are declared structurally. `@qarth/sandbox` cannot import capture, and
 * the CLI hands these across unchanged.
 */

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export interface ChildEdge {
  readonly childTable: string;
  readonly childColumn: string;
}

export interface ChildCount extends ChildEdge {
  readonly parentValue: string;
  readonly count: number;
}

export interface TableColumns {
  readonly table: string;
  readonly columns: readonly string[];
}

export interface TableRow {
  readonly table: string;
  readonly row: Readonly<Record<string, string | null>>;
}

export interface TableCount {
  readonly table: string;
  readonly count: number;
}

function aggregate(parts: readonly string[]): string {
  return `SELECT coalesce(json_agg(r), '[]'::json) FROM (\n${parts.join("\nUNION ALL\n")}\n) r;`;
}

/** Null when there is nothing to ask — a UNION of zero branches is not SQL. */
export function childCountsSql(edges: readonly ChildEdge[]): string | null {
  const unique = new Map(edges.map((e) => [`${e.childTable}.${e.childColumn}`, e]));
  if (unique.size === 0) {
    return null;
  }
  return aggregate(
    [...unique.values()].map((e) => {
      const column = quoteIdent(e.childColumn);
      return (
        `SELECT ${quoteLiteral(e.childTable)} AS "childTable", ${quoteLiteral(e.childColumn)} AS "childColumn", ` +
        `${column}::text AS "parentValue", count(*)::int AS count ` +
        `FROM ${quoteIdent(e.childTable)} WHERE ${column} IS NOT NULL GROUP BY ${column}`
      );
    }),
  );
}

export function tableRowsSql(tables: readonly TableColumns[]): string | null {
  const readable = tables.filter((t) => t.columns.length > 0);
  if (readable.length === 0) {
    return null;
  }
  return aggregate(
    readable.map((t) => {
      const names = t.columns.map(quoteLiteral).join(", ");
      const values = t.columns.map((c) => `${quoteIdent(c)}::text`).join(", ");
      return (
        `SELECT ${quoteLiteral(t.table)} AS "table", json_object(ARRAY[${names}]::text[], ARRAY[${values}]::text[]) AS "row" ` +
        `FROM ${quoteIdent(t.table)}`
      );
    }),
  );
}

export function tableCountsSql(tables: readonly string[]): string | null {
  if (tables.length === 0) {
    return null;
  }
  return aggregate(
    tables.map(
      (t) => `SELECT ${quoteLiteral(t)} AS "table", count(*)::int AS count FROM ${quoteIdent(t)}`,
    ),
  );
}

const childCountSchema = z.strictObject({
  childTable: z.string(),
  childColumn: z.string(),
  parentValue: z.string(),
  count: z.number().int().nonnegative(),
});
const tableRowSchema = z.strictObject({
  table: z.string(),
  row: z.record(z.string(), z.string().nullable()),
});
const tableCountSchema = z.strictObject({
  table: z.string(),
  count: z.number().int().nonnegative(),
});

export async function readChildCounts(
  files: readonly string[],
  service: string,
  edges: readonly ChildEdge[],
): Promise<readonly ChildCount[]> {
  const sql = childCountsSql(edges);
  return sql === null ? [] : psqlJson(files, service, sql, z.array(childCountSchema), 600_000);
}

export async function readTableRows(
  files: readonly string[],
  service: string,
  tables: readonly TableColumns[],
): Promise<readonly TableRow[]> {
  const sql = tableRowsSql(tables);
  return sql === null ? [] : psqlJson(files, service, sql, z.array(tableRowSchema), 600_000);
}

export async function readTableCounts(
  files: readonly string[],
  service: string,
  tables: readonly string[],
): Promise<readonly TableCount[]> {
  const sql = tableCountsSql(tables);
  return sql === null ? [] : psqlJson(files, service, sql, z.array(tableCountSchema));
}
