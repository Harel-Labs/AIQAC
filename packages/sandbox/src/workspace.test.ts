import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspace } from "#src/workspace.ts";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function makeOrigin(): Promise<string> {
  const origin = await mkdtemp(join(tmpdir(), "qarth-origin-"));
  await mkdir(join(origin, ".git"), { recursive: true });
  await writeFile(join(origin, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
  await writeFile(join(origin, "compose.yaml"), "services: {}\n", "utf8");
  return origin;
}

describe("createWorkspace", () => {
  test("copies the target's files into a disposable location", async () => {
    const origin = await makeOrigin();
    try {
      const ws = await createWorkspace(origin);
      try {
        expect(await readFile(join(ws.path, "compose.yaml"), "utf8")).toBe("services: {}\n");
      } finally {
        await ws.dispose();
      }
    } finally {
      await rm(origin, { recursive: true, force: true });
    }
  });

  test("strips .git from the copy", async () => {
    const origin = await makeOrigin();
    try {
      const ws = await createWorkspace(origin);
      try {
        expect(await exists(join(ws.path, ".git"))).toBe(false);
      } finally {
        await ws.dispose();
      }
    } finally {
      await rm(origin, { recursive: true, force: true });
    }
  });

  test("the origin is never written into — the positive control", async () => {
    // Writing into the copy after creation must not be visible from the
    // origin. This is the property review 04 was burned by: a run that can
    // modify its own input is not reproducible.
    const origin = await makeOrigin();
    try {
      const ws = await createWorkspace(origin);
      try {
        await writeFile(join(ws.path, "compose.yaml"), "MUTATED\n", "utf8");
        await writeFile(join(ws.path, "new-file.txt"), "new\n", "utf8");
        expect(await readFile(join(origin, "compose.yaml"), "utf8")).toBe("services: {}\n");
        expect(await exists(join(origin, "new-file.txt"))).toBe(false);
      } finally {
        await ws.dispose();
      }
    } finally {
      await rm(origin, { recursive: true, force: true });
    }
  });

  test("dispose() removes the workspace", async () => {
    const origin = await makeOrigin();
    try {
      const ws = await createWorkspace(origin);
      const parent = join(ws.path, "..");
      await ws.dispose();
      expect(await exists(parent)).toBe(false);
    } finally {
      await rm(origin, { recursive: true, force: true });
    }
  });

  test("records the origin on the returned handle", async () => {
    const origin = await makeOrigin();
    try {
      const ws = await createWorkspace(origin);
      expect(ws.origin).toBe(origin);
      await ws.dispose();
    } finally {
      await rm(origin, { recursive: true, force: true });
    }
  });
});
