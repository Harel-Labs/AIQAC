import type { CatalogTable } from "#src/catalog.ts";

/**
 * Identity, not counts. A column rename leaves table, enum and ledger counts
 * untouched, so `checkCounts` cannot see it; this compares names.
 *
 * The catalog is an information source the static read is not: it is what the
 * migrations actually produced. Comparing the static schema to it is not the
 * code re-deriving itself.
 */

export interface DeclaredColumn {
  readonly table: string;
  readonly column: string;
}

/** Subset, not equality: the catalog may hold columns the static read never saw. */
export function checkIdentity(
  declared: readonly DeclaredColumn[],
  catalog: readonly CatalogTable[],
): readonly string[] {
  const live = new Map(catalog.map((t) => [t.table, new Set(t.columns)]));
  const missing = declared
    .filter((d) => live.get(d.table)?.has(d.column) !== true)
    .map((d) => `${d.table}.${d.column}`);
  const unique = [...new Set(missing)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (unique.length === 0) {
    return [];
  }
  return [
    `${String(unique.length)} declared column(s) missing from the catalog ` +
      `(of ${String(declared.length)} declared): ${unique.join(", ")}`,
  ];
}
