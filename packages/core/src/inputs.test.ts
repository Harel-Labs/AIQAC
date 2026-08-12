import { describe, expect, test } from "bun:test";
import { InputRecorder, sha256 } from "#src/inputs.ts";

const ROOT = "/repo";
const GIT = { sha: "a".repeat(40), dirty: false } as const;

function recorder(): InputRecorder {
  return new InputRecorder(ROOT);
}

describe("InputRecorder", () => {
  test("stores repo-relative POSIX paths", () => {
    const r = recorder();
    r.recordRead("/repo/src/index.ts", "x");
    expect(r.seal(GIT).files[0]?.path).toBe("src/index.ts");
  });

  test("sorts byte-wise regardless of the order files were read", () => {
    const forward = recorder();
    forward.recordRead("/repo/a.ts", "1");
    forward.recordRead("/repo/b.ts", "2");
    forward.recordRead("/repo/c.ts", "3");

    const shuffled = recorder();
    shuffled.recordRead("/repo/c.ts", "3");
    shuffled.recordRead("/repo/a.ts", "1");
    shuffled.recordRead("/repo/b.ts", "2");

    // This is the property that makes byte-identity survive a different
    // filesystem: readdir order differs, the sealed input set does not.
    expect(shuffled.seal(GIT)).toEqual(forward.seal(GIT));
  });

  test("records existence as an input, distinctly from contents", () => {
    const r = recorder();
    r.recordStat("/repo/docker-compose.yml");
    const sealed = r.seal(GIT);
    expect(sealed.files[0]).toEqual({ path: "docker-compose.yml", mode: "stat", hash: null });
  });

  test("a read supersedes an earlier stat of the same path", () => {
    const r = recorder();
    r.recordStat("/repo/package.json");
    r.recordRead("/repo/package.json", "{}");
    const sealed = r.seal(GIT);
    expect(sealed.files).toHaveLength(1);
    expect(sealed.files[0]?.mode).toBe("read");
  });

  test("a stat does not downgrade an earlier read", () => {
    const r = recorder();
    r.recordRead("/repo/package.json", "{}");
    r.recordStat("/repo/package.json");
    expect(r.seal(GIT).files[0]?.mode).toBe("read");
  });

  test("the rolled hash tracks contents", () => {
    const a = recorder();
    a.recordRead("/repo/x.ts", "one");
    const b = recorder();
    b.recordRead("/repo/x.ts", "two");
    expect(a.seal(GIT).hash).not.toBe(b.seal(GIT).hash);
  });

  test("the rolled hash excludes git state, so it stays a pure content key", () => {
    const r = recorder();
    r.recordRead("/repo/x.ts", "one");
    const clean = r.seal({ sha: "a".repeat(40), dirty: false });
    const dirty = r.seal({ sha: "b".repeat(40), dirty: true });
    expect(clean.hash).toBe(dirty.hash);
    expect(clean.git).not.toEqual(dirty.git);
  });

  test("sha256 is prefixed so the algorithm is visible in the artifact", () => {
    expect(sha256("")).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});
