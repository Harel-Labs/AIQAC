import { redactPaths, stderrOf } from "#src/diagnostics.ts";
import { psqlText } from "#src/docker.ts";
import { BootError } from "#src/outcome.ts";

/**
 * Replica identity — the setting logical decoding needs and nobody asks for.
 *
 * Under Postgres' default replica identity an UPDATE decodes with only its new
 * row and a DELETE with only its key. Measured on PG 14 with `test_decoding`:
 *
 *   DEFAULT  UPDATE: id:1 status:'PENDING' type:'DOCUMENT'
 *            DELETE: id:2
 *   FULL     UPDATE: old-key: id:1 status:'PENDING' … new-tuple: id:1 status:'COMPLETED' …
 *
 * Capture evaluates every predicate before and after a write. Without FULL
 * there is no before, and a deleted row's columns are gone — the difference
 * between "nothing changed" and "could not see it" that this project keeps
 * paying for. So it is set after migrate and then verified by query, the same
 * way `wal_level` is: the request is not the result.
 *
 * Ordinary tables only. Partitions are ordinary tables and decode per
 * partition, so a partitioned parent needs no setting of its own.
 */

/** Single-quoted DO body, so there is no `$$` for the shell to expand. */
export const SET_REPLICA_IDENTITY_SQL =
  "DO 'DECLARE r record; BEGIN FOR r IN SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ''public'' AND c.relkind = ''r'' LOOP EXECUTE format(''ALTER TABLE %I.%I REPLICA IDENTITY FULL'', r.nspname, r.relname); END LOOP; END'";

export const COUNT_NOT_FULL_SQL =
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relreplident <> 'f'";

/** Pure, so the rule is testable without a database. An unreadable count is not zero. */
export function checkReplicaIdentity(notFull: number): readonly string[] {
  if (notFull === 0) {
    return [];
  }
  if (notFull < 0) {
    return ["replica identity count was unreadable — that is not the same as zero tables left"];
  }
  return [
    `${String(notFull)} public table(s) still lack REPLICA IDENTITY FULL — capture would decode their updates with no before-image`,
  ];
}

export async function runReplicaIdentity(files: readonly string[], service: string): Promise<void> {
  try {
    await psqlText(files, service, SET_REPLICA_IDENTITY_SQL);
  } catch (error) {
    throw new BootError(
      "replica-identity",
      "replica-identity-wrong",
      redactPaths(stderrOf(error)).slice(0, 300),
    );
  }

  const raw = await psqlText(files, service, COUNT_NOT_FULL_SQL).catch(() => "");
  const parsed = Number.parseInt(raw, 10);
  const problems = checkReplicaIdentity(Number.isFinite(parsed) ? parsed : -1);
  if (problems.length > 0) {
    throw new BootError("replica-identity", "replica-identity-wrong", problems.join("; "));
  }
}
