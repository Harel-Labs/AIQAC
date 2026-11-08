import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseNpmVersion, withCorepack } from "#src/toolchain.ts";

const exec = promisify(execFile);

/**
 * Runs the real shell prefix against a stand-in `corepack` that only records
 * its arguments — what is under test is *which* shims the prefix asks for,
 * not corepack itself.
 */
async function shimsRequested(packageJson: string | null): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "qarth-toolchain-"));
  try {
    const bin = join(dir, "bin");
    const work = join(dir, "work");
    await mkdir(bin);
    await mkdir(work);
    const log = join(dir, "calls.log");
    await writeFile(join(bin, "corepack"), `#!/bin/sh\necho "$@" >> ${log}\n`, "utf8");
    await chmod(join(bin, "corepack"), 0o755);
    if (packageJson !== null) {
      await writeFile(join(work, "package.json"), packageJson, "utf8");
    }
    await exec("sh", ["-c", withCorepack("true")], {
      cwd: work,
      env: { PATH: `${bin}:/usr/bin:/bin` },
    });
    const text = await readFile(log, "utf8");
    return text.split("\n").filter((l) => l !== "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("withCorepack", () => {
  test("shims npm when package.json pins npm — corepack enable alone does not", async () => {
    const calls = await shimsRequested('{ "packageManager": "npm@11.11.0" }\n');
    expect(calls).toContain("enable npm");
  });

  test("does not shim npm for a pnpm target, so image npm is left alone", async () => {
    const calls = await shimsRequested('{ "packageManager": "pnpm@10.0.0" }\n');
    expect(calls).toEqual(["enable"]);
  });

  test("does not shim npm when no packageManager is declared", async () => {
    expect(await shimsRequested("{}\n")).toEqual(["enable"]);
    expect(await shimsRequested(null)).toEqual(["enable"]);
  });
});

describe("parseNpmVersion", () => {
  test("takes the version line, ignoring corepack chatter", () => {
    expect(parseNpmVersion("! Corepack is about to download\n11.11.0\n")).toBe("11.11.0");
  });

  test("is null when nothing looks like a version", () => {
    expect(parseNpmVersion("sh: npm: not found\n")).toBeNull();
    expect(parseNpmVersion("")).toBeNull();
  });
});
