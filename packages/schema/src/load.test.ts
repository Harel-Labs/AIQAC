import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InputRecorder } from "@qarth/core";
import { loadFromRepo, RepoNotFoundError } from "#src/load.ts";

async function scratch(): Promise<string> {
  return mkdtemp(join(tmpdir(), "qarth-load-"));
}

describe("loadFromRepo", () => {
  test("throws on a path that does not exist", async () => {
    // A typo must not be reportable as a measurement. This is the same
    // distinction Tier 0 draws between `empty` and `unreadable`, one level
    // cruder: a missing directory is a fact about the command line.
    const missing = join(await scratch(), "not-here");
    await expect(loadFromRepo(missing, new InputRecorder(missing))).rejects.toThrow(
      RepoNotFoundError,
    );
  });

  test("throws when the path is a file rather than a directory", async () => {
    const dir = await scratch();
    const file = join(dir, "documenso");
    await writeFile(file, "not a repo", "utf8");
    await expect(loadFromRepo(file, new InputRecorder(file))).rejects.toThrow(RepoNotFoundError);
  });

  test("carries the offending path, so the message can be useful", async () => {
    const missing = join(await scratch(), "nope");
    try {
      await loadFromRepo(missing, new InputRecorder(missing));
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(RepoNotFoundError);
      expect((error as RepoNotFoundError).path).toBe(missing);
    }
  });

  test("returns null — not a throw — for a real directory with no schema", async () => {
    // This is the legitimate finding: we scanned, and found nothing we can read.
    const dir = await scratch();
    await writeFile(join(dir, "package.json"), "{}", "utf8");
    expect(await loadFromRepo(dir, new InputRecorder(dir))).toBeNull();
  });
});
