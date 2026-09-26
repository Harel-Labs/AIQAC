import { byteCompare } from "@qarth/core";
import { emptyFacts, type Constraint, type SchemaFacts, type Unparsed } from "#src/facts.ts";

/**
 * CHECK constraints, recovered by replaying migration SQL.
 *
 * Prisma's schema language cannot express CHECK at all, so this is the only
 * source. Replay rather than grep: constraints get dropped later, and on the
 * first real repo 3 were added and 1 dropped — a grep would have reported 3 and
 * been wrong about the live schema.
 *
 * Identifier folding matters here and is easy to miss. Postgres lowercases
 * unquoted identifiers, so a constraint created as `teamId_or_userId_check` is
 * dropped as `"teamid_or_userid_check"` and a naive string match never pairs
 * them.
 */

const ADD_CHECK = /ALTER\s+TABLE\s+(\S+)\s+ADD\s+CONSTRAINT\s+(\S+)\s+CHECK\s*\((.*)\)\s*$/is;
const DROP_CONSTRAINT = /ALTER\s+TABLE\s+(\S+)\s+DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?(\S+)/is;
const ALTER_TABLE = /^ALTER\s+TABLE\s+(?:ONLY\s+)?(\S+)/is;
const DROP_COLUMN = /DROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?("[^"]+"|\w+)/gi;
const DROP_TABLE = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(\S+)/is;
const QUOTED_IDENT = /"([^"]+)"/g;

export interface MigrationFile {
  /** Repo-relative path. Replay order is byte-wise by this value. */
  readonly path: string;
  readonly text: string;
}

/** Postgres folds unquoted identifiers to lower case; quoted ones keep their case. */
function foldIdentifier(raw: string): string {
  const trimmed = raw.trim().replace(/;$/, "");
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed.toLowerCase();
}

/** Split into statements and collapse whitespace, so multi-line DDL matches. */
function statements(text: string): string[] {
  const withoutComments = text
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
  return withoutComments
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0);
}

function referencedColumns(expression: string): string[] {
  const found = new Set<string>();
  for (const m of expression.matchAll(QUOTED_IDENT)) {
    const name = m[1];
    if (name !== undefined) {
      found.add(name);
    }
  }
  return [...found].sort(byteCompare);
}

/**
 * Replay a migration directory into the set of CHECK constraints that are
 * actually live once every migration has been applied.
 */
export function replayMigrations(files: readonly MigrationFile[]): SchemaFacts {
  const ordered = [...files].sort((a, b) => byteCompare(a.path, b.path));
  const live = new Map<string, Constraint>();
  const unparsed: Unparsed[] = [];

  for (const file of ordered) {
    for (const statement of statements(file.text)) {
      const upper = statement.toUpperCase();

      const add = ADD_CHECK.exec(statement);
      if (add !== null) {
        const table = foldIdentifier(add[1] ?? "");
        const name = foldIdentifier(add[2] ?? "");
        const expression = (add[3] ?? "").trim();
        live.set(`${table}.${name}`, {
          name,
          table,
          kind: "check",
          expression,
          columns: referencedColumns(expression),
          source: file.path,
        });
        continue;
      }

      const drop = DROP_CONSTRAINT.exec(statement);
      if (drop !== null) {
        const table = foldIdentifier(drop[1] ?? "");
        const name = foldIdentifier(drop[2] ?? "");
        live.delete(`${table}.${name}`);
        continue;
      }

      // A CHECK goes with the column it constrains. Postgres drops a dependent
      // constraint along with the column, so watching DROP CONSTRAINT alone
      // keeps constraints the database does not have: documenso drops
      // "documentId" from Recipient and Field in one migration, and both of its
      // CHECKs survived into the alphabet naming a column that is gone. Capture
      // found it by refusing to read the absent column as NULL, on E4's first run.
      const alter = ALTER_TABLE.exec(statement);
      if (alter !== null) {
        const table = foldIdentifier(alter[1] ?? "");
        const dropped = [...statement.matchAll(DROP_COLUMN)].map((m) => foldIdentifier(m[1] ?? ""));
        if (dropped.length > 0) {
          for (const [key, constraint] of [...live]) {
            if (constraint.table === table && constraint.columns.some((c) => dropped.includes(c))) {
              live.delete(key);
            }
          }
          continue;
        }
      }

      const droppedTable = DROP_TABLE.exec(statement);
      if (droppedTable !== null) {
        const table = foldIdentifier(droppedTable[1] ?? "");
        for (const [key, constraint] of [...live]) {
          if (constraint.table === table) {
            live.delete(key);
          }
        }
        continue;
      }

      // A CHECK we saw but could not attribute is worse than one we never saw,
      // because it silently lowers the constraint count. Record it.
      if (upper.includes("CHECK") && upper.includes("CONSTRAINT")) {
        unparsed.push({
          kind: "unreadable",
          source: file.path,
          line: 0,
          text: statement.slice(0, 200),
          reason: "CHECK constraint in an unrecognised statement shape",
        });
      }
    }
  }

  const byTableName = (a: Constraint, b: Constraint): number =>
    byteCompare(a.table, b.table) || byteCompare(a.name, b.name);

  return {
    ...emptyFacts("sql-migrations"),
    constraints: [...live.values()].sort(byTableName),
    unparsed: unparsed.sort((a, b) => byteCompare(a.source, b.source)),
  };
}

/** Merge source-parsed facts with constraints recovered from migration SQL. */
export function withMigrationConstraints(
  base: SchemaFacts,
  sql: SchemaFacts,
  migrationsRead: number,
): SchemaFacts {
  const byTableName = (a: Constraint, b: Constraint): number =>
    byteCompare(a.table, b.table) || byteCompare(a.name, b.name);
  return {
    ...base,
    migrationsRead,
    constraints: [...base.constraints, ...sql.constraints].sort(byTableName),
    unparsed: [...base.unparsed, ...sql.unparsed].sort(
      (a, b) => byteCompare(a.source, b.source) || a.line - b.line,
    ),
  };
}
