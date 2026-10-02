import { z } from "zod";
import { psqlJson } from "#src/psql.ts";

/**
 * What the running database says its tables are.
 *
 * The decoder needs each table's full column list, because `test_decoding`
 * leaves NULL columns out of a prior-row image; capture needs primary keys,
 * which the alphabet does not carry. Both come from the catalog of the database
 * actually being decoded, not from a static read of the schema.
 */

export const CATALOG_SQL = [
  'SELECT coalesce(json_agg(t ORDER BY t."table" COLLATE "C"), \'[]\'::json) FROM (',
  '  SELECT c.relname AS "table",',
  "    (SELECT json_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a",
  "      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,",
  "    coalesce((SELECT json_agg(a.attname ORDER BY k.ord) FROM pg_index i",
  "      CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)",
  "      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum",
  "      WHERE i.indrelid = c.oid AND i.indisprimary), '[]'::json) AS \"primaryKey\",",
  '    c.relreplident::text AS "replicaIdentity"',
  "  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace",
  "  WHERE n.nspname = 'public' AND c.relkind = 'r'",
  ") t;",
].join("\n");

export const catalogTableSchema = z.strictObject({
  table: z.string().min(1),
  /** Ordinal order. */
  columns: z.array(z.string().min(1)),
  /** Key order. Empty when the table has no primary key. */
  primaryKey: z.array(z.string().min(1)),
  /** `pg_class.relreplident`: d default, n nothing, f full, i index. */
  replicaIdentity: z.enum(["d", "n", "f", "i"]),
});
export type CatalogTable = z.infer<typeof catalogTableSchema>;

export async function readCatalog(
  files: readonly string[],
  service: string,
): Promise<readonly CatalogTable[]> {
  return psqlJson(files, service, CATALOG_SQL, z.array(catalogTableSchema));
}

/** The same two counts `runVerify` gates on, returned rather than only compared. */
export const CENSUS_SQL =
  "SELECT json_build_object('tables', (SELECT count(*) FROM pg_tables WHERE schemaname = 'public'), " +
  "'enums', (SELECT count(DISTINCT enumtypid) FROM pg_enum));";

export async function readCensusCounts(
  files: readonly string[],
  service: string,
): Promise<{ readonly tables: number; readonly enums: number }> {
  return psqlJson(
    files,
    service,
    CENSUS_SQL,
    z.strictObject({ tables: z.number().int(), enums: z.number().int() }),
  );
}

export const SERVER_VERSION_SQL = "SELECT to_json(current_setting('server_version'));";

export async function readServerVersion(
  files: readonly string[],
  service: string,
): Promise<string> {
  return psqlJson(files, service, SERVER_VERSION_SQL, z.string());
}
