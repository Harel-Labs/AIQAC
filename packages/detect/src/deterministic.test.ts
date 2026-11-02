import { describe, expect, test } from "bun:test";
import { InputRecorder } from "@qarth/core";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectDeterministic } from "#src/deterministic.ts";

async function fixture(
  pkg: unknown,
  extraFiles: Readonly<Record<string, string>> = {},
): Promise<{
  path: string;
  cleanup: () => Promise<void>;
}> {
  const path = await mkdtemp(join(tmpdir(), "qarth-detect-test-"));
  await writeFile(join(path, "package.json"), JSON.stringify(pkg, null, 2), "utf8");
  for (const [rel, content] of Object.entries(extraFiles)) {
    await mkdir(join(path, rel, ".."), { recursive: true });
    await writeFile(join(path, rel), content, "utf8");
  }
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

describe("detectDeterministic — fixtures", () => {
  test("packageManager field wins over a lockfile, and picks a consistent install/migrate pair", async () => {
    const f = await fixture(
      { packageManager: "pnpm@8.10.0", scripts: { "db:migrate:deploy": "prisma migrate deploy" } },
      { "package-lock.json": "{}" },
    );
    try {
      const result = await detectDeterministic(f.path, new InputRecorder(f.path));
      expect(result.install).toBe("pnpm install --frozen-lockfile");
      expect(result.migrate).toBe("pnpm run db:migrate:deploy");
    } finally {
      await f.cleanup();
    }
  });

  test("falls back to lockfile sniffing when packageManager is absent", async () => {
    const f = await fixture({ scripts: {} }, { "yarn.lock": "" });
    try {
      const result = await detectDeterministic(f.path, new InputRecorder(f.path));
      expect(result.install).toBe("yarn install --frozen-lockfile");
    } finally {
      await f.cleanup();
    }
  });

  test("engines.node is preferred over .nvmrc", async () => {
    const f = await fixture({ engines: { node: ">=22.0.0" } }, { ".nvmrc": "18\n" });
    try {
      const result = await detectDeterministic(f.path, new InputRecorder(f.path));
      expect(result.nodeVersion).toBe(">=22.0.0");
    } finally {
      await f.cleanup();
    }
  });

  test("falls back to .nvmrc when engines.node is absent", async () => {
    const f = await fixture({}, { ".nvmrc": "20.11.0\n" });
    try {
      const result = await detectDeterministic(f.path, new InputRecorder(f.path));
      expect(result.nodeVersion).toBe("20.11.0");
    } finally {
      await f.cleanup();
    }
  });

  test("a migrate-shaped script needs both a migrate word and an execution verb", async () => {
    const f = await fixture({
      scripts: { "db:migrate:dev": "prisma migrate dev", build: "tsc" },
    });
    try {
      const result = await detectDeterministic(f.path, new InputRecorder(f.path));
      // "dev" is not deploy/run/up/apply — this script must not be proposed.
      expect(result.migrate).toBeNull();
    } finally {
      await f.cleanup();
    }
  });

  test("falls back to a bare prisma schema when no script matches", async () => {
    const f = await fixture({ scripts: { build: "tsc" } }, { "prisma/schema.prisma": "" });
    try {
      const result = await detectDeterministic(f.path, new InputRecorder(f.path));
      expect(result.migrate).toBe("npx prisma migrate deploy");
    } finally {
      await f.cleanup();
    }
  });

  test("no signal anywhere returns null, not a guess", async () => {
    const f = await fixture({});
    try {
      const result = await detectDeterministic(f.path, new InputRecorder(f.path));
      expect(result.install).toBeNull();
      expect(result.migrate).toBeNull();
      expect(result.nodeVersion).toBeNull();
    } finally {
      await f.cleanup();
    }
  });

  test("an unreadable package.json is recorded as a signal, not a thrown error", async () => {
    const path = await mkdtemp(join(tmpdir(), "qarth-detect-test-"));
    try {
      const result = await detectDeterministic(path, new InputRecorder(path));
      expect(result.signals).toContain("no readable package.json at repo root");
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  });
});

describe("detectDeterministic — real corpus clones", () => {
  const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
  const DOCUMENSO = join(REPO_ROOT, "experimental/dataset/documenso");
  const FORMBRICKS = join(REPO_ROOT, "experimental/dataset/formbricks");

  // These two repos are gitignored dataset clones (experimental/corpus/repos.yaml),
  // not committed — skip rather than fail where they haven't been cloned locally.
  test.skipIf(!existsSync(DOCUMENSO))(
    "documenso: npm + a migrate script, grounded in its own package.json",
    async () => {
      const result = await detectDeterministic(DOCUMENSO, new InputRecorder(DOCUMENSO));
      expect(result.install).toBe("npm ci");
      expect(result.migrate).toBe("npm run prisma:migrate-deploy");
    },
  );

  test.skipIf(!existsSync(FORMBRICKS))(
    "formbricks: pnpm + a migrate script, both consistent",
    async () => {
      const result = await detectDeterministic(FORMBRICKS, new InputRecorder(FORMBRICKS));
      expect(result.install).toBe("pnpm install --frozen-lockfile");
      expect(result.migrate).toBe("pnpm run db:migrate:deploy");
    },
  );
});
