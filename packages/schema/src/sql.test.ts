import { describe, expect, test } from "bun:test";
import { replayMigrations } from "#src/sql.ts";

describe("replayMigrations", () => {
  test("recovers a CHECK constraint", () => {
    const facts = replayMigrations([
      {
        path: "migrations/0001_init/migration.sql",
        text: `ALTER TABLE "Field" ADD CONSTRAINT "Field_check" CHECK ("qty" > 0);`,
      },
    ]);
    expect(facts.constraints).toHaveLength(1);
    expect(facts.constraints[0]).toMatchObject({
      table: "Field",
      name: "Field_check",
      kind: "check",
      columns: ["qty"],
    });
  });

  test("replays a later DROP, so the result is the live schema", () => {
    // Documenso adds three CHECK constraints across its history and drops one.
    // A grep reports three and describes a schema that does not exist.
    const facts = replayMigrations([
      {
        path: "migrations/0001_a/migration.sql",
        text: `ALTER TABLE "Sub" ADD CONSTRAINT "keep" CHECK ("a" IS NOT NULL);`,
      },
      {
        path: "migrations/0002_b/migration.sql",
        text: `ALTER TABLE "Sub" ADD CONSTRAINT "gone" CHECK ("b" IS NOT NULL);`,
      },
      {
        path: "migrations/0003_c/migration.sql",
        text: `ALTER TABLE "Sub" DROP CONSTRAINT "gone";`,
      },
    ]);
    expect(facts.constraints.map((c) => c.name)).toEqual(["keep"]);
  });

  test("pairs an unquoted CREATE with a quoted lower-case DROP", () => {
    // The exact shape from documenso: Postgres folds unquoted identifiers to
    // lower case, so these two statements refer to the same constraint and a
    // naive string match never pairs them.
    const facts = replayMigrations([
      {
        path: "migrations/0001_a/migration.sql",
        text: `ALTER TABLE "Subscription" ADD CONSTRAINT teamId_or_userId_check CHECK ("teamId" IS NOT NULL);`,
      },
      {
        path: "migrations/0002_b/migration.sql",
        text: `ALTER TABLE "Subscription" DROP CONSTRAINT "teamid_or_userid_check";`,
      },
    ]);
    expect(facts.constraints).toHaveLength(0);
  });

  test("replays in path order regardless of argument order", () => {
    const drop = {
      path: "migrations/0002_b/migration.sql",
      text: `ALTER TABLE "T" DROP CONSTRAINT "c";`,
    };
    const add = {
      path: "migrations/0001_a/migration.sql",
      text: `ALTER TABLE "T" ADD CONSTRAINT "c" CHECK ("x" > 0);`,
    };
    expect(replayMigrations([drop, add]).constraints).toHaveLength(0);
    expect(replayMigrations([add, drop]).constraints).toHaveLength(0);
  });

  test("handles multi-line DDL", () => {
    const facts = replayMigrations([
      {
        path: "migrations/0001_a/migration.sql",
        text: `ALTER TABLE "Field" ADD CONSTRAINT "xor" CHECK (\n  ("templateId" IS NULL AND "documentId" IS NOT NULL) OR\n  ("templateId" IS NOT NULL AND "documentId" IS NULL)\n);`,
      },
    ]);
    expect(facts.constraints[0]?.columns).toEqual(["documentId", "templateId"]);
    expect(facts.constraints[0]?.expression).not.toContain("\n");
  });

  test("ignores SQL comments", () => {
    const facts = replayMigrations([
      {
        path: "migrations/0001_a/migration.sql",
        text: `-- ALTER TABLE "T" ADD CONSTRAINT "commented" CHECK ("x" > 0);\nCREATE TABLE "T" ("x" INTEGER);`,
      },
    ]);
    expect(facts.constraints).toHaveLength(0);
  });

  test("records a CHECK it saw but could not attribute", () => {
    // Silently lowering the constraint count is worse than never seeing it.
    const facts = replayMigrations([
      {
        path: "migrations/0001_a/migration.sql",
        text: `CREATE TABLE "T" ("x" INTEGER CONSTRAINT "inline" CHECK ("x" > 0));`,
      },
    ]);
    expect(facts.constraints).toHaveLength(0);
    expect(facts.unparsed).toHaveLength(1);
    expect(facts.unparsed[0]?.reason).toContain("unrecognised statement shape");
  });
});

describe("a constraint dies with its column", () => {
  const ADDED = {
    path: "migrations/0001_add/migration.sql",
    text: `ALTER TABLE "Recipient" ADD CONSTRAINT "Recipient_templateId_documentId_check" CHECK (
      ("templateId" IS NULL AND "documentId" IS NOT NULL) OR
      ("templateId" IS NOT NULL AND "documentId" IS NULL)
    );`,
  };

  test("DROP COLUMN takes the CHECK with it, as Postgres does", () => {
    // documenso drops "documentId" from Recipient and Field in one migration.
    // Watching DROP CONSTRAINT alone kept both CHECKs in the alphabet, naming a
    // column the database no longer had — found by capture on E4's first run.
    const facts = replayMigrations([
      ADDED,
      {
        path: "migrations/0002_envelopes/migration.sql",
        text: `ALTER TABLE "Recipient" DROP COLUMN "documentId",
        DROP COLUMN "templateId",
        ALTER COLUMN "envelopeId" SET NOT NULL;`,
      },
    ]);
    expect(facts.constraints).toHaveLength(0);
  });

  test("dropping a column the CHECK does not name leaves it alone", () => {
    const facts = replayMigrations([
      ADDED,
      {
        path: "migrations/0002_other/migration.sql",
        text: `ALTER TABLE "Recipient" DROP COLUMN "note";`,
      },
    ]);
    expect(facts.constraints).toHaveLength(1);
  });

  test("a drop on another table leaves it alone", () => {
    const facts = replayMigrations([
      ADDED,
      {
        path: "migrations/0002_field/migration.sql",
        text: `ALTER TABLE "Field" DROP COLUMN "documentId";`,
      },
    ]);
    expect(facts.constraints).toHaveLength(1);
  });

  test("DROP TABLE takes every constraint on it", () => {
    const facts = replayMigrations([
      ADDED,
      { path: "migrations/0002_gone/migration.sql", text: `DROP TABLE "Recipient";` },
    ]);
    expect(facts.constraints).toHaveLength(0);
  });
});
