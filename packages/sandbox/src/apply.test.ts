import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MigrationPlanError,
  migrationAtLine,
  planMigrations,
  renderMigrationScript,
} from "#src/apply.ts";

async function repo(layout: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "qarth-apply-"));
  for (const [path, text] of Object.entries(layout)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

describe("planMigrations", () => {
  test("orders SQL by timestamp and lists TypeScript migrations it will not apply", async () => {
    const root = await repo({
      "packages/database/migration/20230405105937_b/migration.sql": "B",
      "packages/database/migration/20230329205933_a/migration.sql": "A",
      "packages/database/migration/20240101000000_data/migration.ts": "export {}",
      "packages/database/migration/migration_lock.toml": "",
      "node_modules/x/migrations/20200101000000_z/migration.sql": "ignored",
    });
    try {
      const plan = await planMigrations(root);
      expect(plan.directory).toBe("packages/database/migration");
      expect(plan.sql.map((m) => m.name)).toEqual(["20230329205933_a", "20230405105937_b"]);
      expect(plan.typeScript).toEqual(["20240101000000_data"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("refuses to choose between two migration directories", async () => {
    const root = await repo({
      "a/migrations/20230101000000_x/migration.sql": "",
      "b/migrations/20230101000000_y/migration.sql": "",
    });
    try {
      expect(planMigrations(root)).rejects.toBeInstanceOf(MigrationPlanError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("finds nothing as an error, not an empty plan", async () => {
    const root = await repo({ "README.md": "" });
    try {
      expect(planMigrations(root)).rejects.toBeInstanceOf(MigrationPlanError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("renderMigrationScript", () => {
  const script = renderMigrationScript([
    { name: "m1", text: "CREATE TABLE a (id int);\n-- trailing comment" },
    { name: "m2", text: "CREATE TABLE b (id int);\nCREATE TABLE c (id int);" },
  ]);

  test("marks each file and terminates a trailing comment before the next marker", () => {
    expect(script.text).toBe(
      "\\echo qarth-migration m1\nCREATE TABLE a (id int);\n-- trailing comment\n;\n" +
        "\\echo qarth-migration m2\nCREATE TABLE b (id int);\nCREATE TABLE c (id int);\n;\n",
    );
  });

  test("maps a psql error line back to the file it came from", () => {
    const lines = script.text.split("\n");
    const at = (needle: string): number => lines.findIndex((l) => l.includes(needle)) + 1;
    expect(migrationAtLine(script, at("TABLE a"))).toBe("m1");
    expect(migrationAtLine(script, at("TABLE c"))).toBe("m2");
    expect(migrationAtLine(script, 0)).toBeNull();
  });
});
