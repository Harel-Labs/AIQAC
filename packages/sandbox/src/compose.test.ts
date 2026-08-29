import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENERATED_MARKER, findDatabaseService, resolveCompose } from "#src/compose.ts";

describe("findDatabaseService", () => {
  test("documenso-shaped: a postgres image under services", () => {
    const text = [
      "services:",
      "  db:",
      "    image: postgres:15",
      "    ports:",
      '      - "5432:5432"',
    ].join("\n");
    expect(findDatabaseService(text)).toEqual({ service: "db", image: "postgres:15" });
  });

  test("formbricks-shaped: a prefixed pgvector image still matches", () => {
    const text = ["services:", "  postgres:", "    image: pgvector/pgvector:pg18"].join("\n");
    expect(findDatabaseService(text)).toEqual({
      service: "postgres",
      image: "pgvector/pgvector:pg18",
    });
  });

  test("a compose file with services but no database image", () => {
    const text = ["services:", "  web:", "    image: node:20"].join("\n");
    expect(findDatabaseService(text)).toBeNull();
  });

  test("finds the database among several unrelated services", () => {
    const text = [
      "services:",
      "  web:",
      "    image: node:20",
      "  cache:",
      "    image: redis:7",
      "  db:",
      "    image: postgres:16",
    ].join("\n");
    expect(findDatabaseService(text)).toEqual({ service: "db", image: "postgres:16" });
  });

  test("no services: key at all", () => {
    expect(findDatabaseService("version: '3'\n")).toBeNull();
  });
});

async function tempDir(): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "qarth-compose-test-"));
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

const POSTGRES_COMPOSE = ["services:", "  db:", "    image: postgres:15"].join("\n");
const NO_DB_COMPOSE = ["services:", "  web:", "    image: node:20"].join("\n");

describe("resolveCompose", () => {
  test("finds a compose file nested under docker/development/, documenso-style", async () => {
    const dir = await tempDir();
    try {
      await mkdir(join(dir.path, "docker/development"), { recursive: true });
      await writeFile(join(dir.path, "docker/development/compose.yaml"), POSTGRES_COMPOSE, "utf8");
      const resolution = await resolveCompose(dir.path);
      expect(resolution.rung).toBe("their-compose");
      expect(resolution.service).toBe("db");
      expect(resolution.image).toBe("postgres:15");
    } finally {
      await dir.cleanup();
    }
  });

  test("no compose file anywhere raises no-compose", async () => {
    const dir = await tempDir();
    try {
      await expect(resolveCompose(dir.path)).rejects.toThrow(/no-compose|no compose file/);
    } finally {
      await dir.cleanup();
    }
  });

  test("a compose file with no database service raises no-database-service", async () => {
    const dir = await tempDir();
    try {
      await writeFile(join(dir.path, "compose.yaml"), NO_DB_COMPOSE, "utf8");
      await expect(resolveCompose(dir.path)).rejects.toThrow(/no-database-service/);
    } finally {
      await dir.cleanup();
    }
  });

  test("our own generated compose is never read back as an input", async () => {
    const dir = await tempDir();
    try {
      const generated = `# ${GENERATED_MARKER}\n${POSTGRES_COMPOSE}`;
      await writeFile(join(dir.path, "qarth.overlay.yml"), generated, "utf8");
      // Only the generated file exists, and it must be invisible — so nothing
      // is found at all.
      await expect(resolveCompose(dir.path)).rejects.toThrow(/no-compose/);
    } finally {
      await dir.cleanup();
    }
  });

  test("node_modules is never descended into", async () => {
    const dir = await tempDir();
    try {
      await mkdir(join(dir.path, "node_modules/some-pkg"), { recursive: true });
      await writeFile(
        join(dir.path, "node_modules/some-pkg/docker-compose.yml"),
        POSTGRES_COMPOSE,
        "utf8",
      );
      await expect(resolveCompose(dir.path)).rejects.toThrow(/no-compose/);
    } finally {
      await dir.cleanup();
    }
  });

  test("a compose file past the depth cap is not found", async () => {
    const dir = await tempDir();
    try {
      const deep = join(dir.path, "a/b/c/d");
      await mkdir(deep, { recursive: true });
      await writeFile(join(deep, "compose.yaml"), POSTGRES_COMPOSE, "utf8");
      await expect(resolveCompose(dir.path)).rejects.toThrow(/no-compose/);
    } finally {
      await dir.cleanup();
    }
  });
});
