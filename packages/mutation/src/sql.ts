import { sha256 } from "@qarth/core";

/**
 * A mutation, as SQL.
 *
 * The operator is a trigger rather than a patched build: it is
 * language-agnostic, it targets exactly the declared element rather than a line
 * of code, and an ORM's caching cannot defeat it. The application runs
 * unmodified and only the state transition breaks — which is the failure an end
 * user fears and a green pipeline is supposed to prevent (E3 final design §05).
 */

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function quoteLiteral(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/**
 * Deterministic, and short enough to be a real identifier.
 *
 * Postgres truncates past 63 bytes, and an element id is longer than that on
 * its own — `rel:Organization.id<-Membership.organizationId:cardinality` is 58
 * before the operator is prefixed. So the name carries a readable stem and a
 * hash that makes it unique; the element id itself travels in a COMMENT, where
 * it can be read back out of the database rather than guessed at.
 */
export function triggerName(operator: string, elementId: string): string {
  const stem = elementId
    .replaceAll(/[^A-Za-z0-9]+/g, "_")
    .slice(0, 32)
    .replace(/_+$/, "");
  // `sha256()` returns `sha256:<hex>`; only the hex belongs in an identifier.
  const digest = sha256(`${operator}:${elementId}`).split(":").at(-1) ?? "";
  return `qarth_mut_${operator}_${stem}_${digest.slice(0, 8)}`;
}

export const TRIGGER_EVENTS = [
  "BEFORE INSERT",
  "BEFORE UPDATE",
  "BEFORE INSERT OR UPDATE",
] as const;
export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];

export interface TriggerSpec {
  readonly name: string;
  readonly table: string;
  readonly event: TriggerEvent;
  /** plpgsql statements between BEGIN and END, already indented two spaces. */
  readonly body: string;
  /** Read back with `obj_description` — what this trigger is, in the database itself. */
  readonly comment: string;
}

export function installSql(spec: TriggerSpec): string {
  const name = quoteIdent(spec.name);
  const table = quoteIdent(spec.table);
  return [
    `CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $qarth$`,
    "BEGIN",
    spec.body,
    "END;",
    "$qarth$;",
    `DROP TRIGGER IF EXISTS ${name} ON ${table};`,
    `CREATE TRIGGER ${name} ${spec.event} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}();`,
    `COMMENT ON TRIGGER ${name} ON ${table} IS ${quoteLiteral(spec.comment)};`,
    "",
  ].join("\n");
}

/** Idempotent: a removal that runs twice, or against a database that never had it, is not an error. */
export function removeSql(spec: TriggerSpec): string {
  const name = quoteIdent(spec.name);
  return [
    `DROP TRIGGER IF EXISTS ${name} ON ${quoteIdent(spec.table)};`,
    `DROP FUNCTION IF EXISTS ${name}();`,
    "",
  ].join("\n");
}

/** Every qarth trigger in the database, so a run can prove it started clean. */
export const INSTALLED_MUTATIONS_SQL = `
SELECT coalesce(json_agg(json_build_object(
  'trigger', t.tgname,
  'table', c.relname,
  'comment', obj_description(t.oid, 'pg_trigger')
) ORDER BY t.tgname), '[]')
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
WHERE NOT t.tgisinternal AND t.tgname LIKE 'qarth_mut_%'
`.trim();
