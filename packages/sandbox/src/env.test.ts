import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { referencedEnvFiles, synthesiseEnv } from "#src/env.ts";

describe("referencedEnvFiles", () => {
  test("an inline env_file: reference", () => {
    expect(referencedEnvFiles("services:\n  web:\n    env_file: apps/web/.env\n")).toEqual([
      "apps/web/.env",
    ]);
  });

  test("a list-form env_file:", () => {
    // The list-item pattern requires something before the extension (it is
    // built for paths like `apps/web/.env`, not a bare `.env` in that
    // position) — formbricks' own layout, which is what this guards against.
    const text =
      "services:\n  web:\n    env_file:\n      - apps/web/.env\n      - apps/web/.env.local\n";
    expect(referencedEnvFiles(text)).toEqual(["apps/web/.env", "apps/web/.env.local"]);
  });

  test("no env_file at all", () => {
    expect(referencedEnvFiles("services:\n  web:\n    image: postgres:15\n")).toEqual([]);
  });

  test("quoted inline paths are unquoted", () => {
    expect(referencedEnvFiles('services:\n  web:\n    env_file: ".env"\n')).toEqual([".env"]);
  });
});

async function tempWorkspace(): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "qarth-env-test-"));
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("synthesiseEnv", () => {
  test("creates .env from a root .env.example", async () => {
    const ws = await tempWorkspace();
    try {
      await writeFile(join(ws.path, ".env.example"), "FOO=bar\n", "utf8");
      const result = await synthesiseEnv(ws.path, []);
      expect(result.created).toEqual([".env"]);
      expect(result.unseeded).toEqual([]);
      expect(await readFile(join(ws.path, ".env"), "utf8")).toBe("FOO=bar\n");
    } finally {
      await ws.cleanup();
    }
  });

  test("never overwrites an existing .env", async () => {
    const ws = await tempWorkspace();
    try {
      await writeFile(join(ws.path, ".env"), "REAL=1\n", "utf8");
      await writeFile(join(ws.path, ".env.example"), "FAKE=0\n", "utf8");
      const result = await synthesiseEnv(ws.path, []);
      expect(result.created).toEqual([]);
      expect(await readFile(join(ws.path, ".env"), "utf8")).toBe("REAL=1\n");
    } finally {
      await ws.cleanup();
    }
  });

  test("seeds a nested env_file from an example beside it", async () => {
    const ws = await tempWorkspace();
    try {
      await mkdir(join(ws.path, "apps/web"), { recursive: true });
      await writeFile(join(ws.path, "apps/web/.env.example"), "WEB=1\n", "utf8");
      const composeText = "services:\n  web:\n    env_file: apps/web/.env\n";
      const result = await synthesiseEnv(ws.path, [composeText]);
      expect(result.created).toContain("apps/web/.env");
      expect(await exists(join(ws.path, "apps/web/.env"))).toBe(true);
    } finally {
      await ws.cleanup();
    }
  });

  test("reports unseeded when no example exists anywhere in the candidate chain", async () => {
    const ws = await tempWorkspace();
    try {
      const composeText = "services:\n  web:\n    env_file: apps/web/.env\n";
      const result = await synthesiseEnv(ws.path, [composeText]);
      expect(result.unseeded).toEqual(["apps/web/.env"]);
      expect(await exists(join(ws.path, "apps/web/.env"))).toBe(false);
    } finally {
      await ws.cleanup();
    }
  });
});
