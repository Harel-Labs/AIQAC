import { describe, expect, test } from "bun:test";
import { assertShellSafeSql } from "#src/docker.ts";
import {
  checkReplicaIdentity,
  COUNT_NOT_FULL_SQL,
  SET_REPLICA_IDENTITY_SQL,
} from "#src/replica.ts";

describe("assertShellSafeSql", () => {
  test("both replica-identity statements survive sh -c untouched", () => {
    expect(() => assertShellSafeSql(SET_REPLICA_IDENTITY_SQL)).not.toThrow();
    expect(() => assertShellSafeSql(COUNT_NOT_FULL_SQL)).not.toThrow();
  });

  test("the verify stage's existing queries are still accepted", () => {
    for (const sql of [
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
      "SELECT count(DISTINCT enumtypid) FROM pg_enum",
      "SELECT count(*) FROM _prisma_migrations",
    ]) {
      expect(() => assertShellSafeSql(sql)).not.toThrow();
    }
  });

  // The obvious way to write a DO block is dollar-quoted, and sh expands $$ to
  // its own PID before psql ever sees the statement.
  test("a dollar-quoted DO block is refused", () => {
    expect(() => assertShellSafeSql("DO $$ BEGIN NULL; END $$")).toThrow(/\$/);
  });

  test("a double quote, a backtick and a backslash are each refused", () => {
    for (const sql of ['SELECT "Envelope"', "SELECT `id`", "SELECT E'\\n'"]) {
      expect(() => assertShellSafeSql(sql)).toThrow();
    }
  });
});

describe("SET_REPLICA_IDENTITY_SQL", () => {
  test("sets FULL on ordinary tables in public", () => {
    expect(SET_REPLICA_IDENTITY_SQL).toContain("REPLICA IDENTITY FULL");
    expect(SET_REPLICA_IDENTITY_SQL).toContain("c.relkind = ''r''");
    expect(SET_REPLICA_IDENTITY_SQL).toContain("n.nspname = ''public''");
  });

  test("counts the same set of tables it sets", () => {
    expect(COUNT_NOT_FULL_SQL).toContain("c.relkind = 'r'");
    expect(COUNT_NOT_FULL_SQL).toContain("n.nspname = 'public'");
    expect(COUNT_NOT_FULL_SQL).toContain("c.relreplident <> 'f'");
  });
});

describe("checkReplicaIdentity", () => {
  test("no table left is clean", () => {
    expect(checkReplicaIdentity(0)).toEqual([]);
  });

  test("any table left is a problem, and says how many", () => {
    const problems = checkReplicaIdentity(3);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("3");
  });

  test("an unreadable count is a problem, not a pass", () => {
    expect(checkReplicaIdentity(-1)).toHaveLength(1);
  });
});
