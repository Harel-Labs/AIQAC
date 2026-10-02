import { describe, expect, test } from "bun:test";
import { InputRecorder } from "@qarth/core";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { groundCommand } from "#src/grounding.ts";

async function fixture(scripts: Readonly<Record<string, string>>): Promise<{
  path: string;
  cleanup: () => Promise<void>;
}> {
  const path = await mkdtemp(join(tmpdir(), "qarth-grounding-test-"));
  await writeFile(join(path, "package.json"), JSON.stringify({ scripts }), "utf8");
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

describe("groundCommand", () => {
  test("a real npm script is grounded", async () => {
    const f = await fixture({ "prisma:migrate-deploy": "prisma migrate deploy" });
    try {
      const result = await groundCommand(
        f.path,
        "npm run prisma:migrate-deploy",
        new InputRecorder(f.path),
      );
      expect(result.grounded).toBe(true);
    } finally {
      await f.cleanup();
    }
  });

  test("the positive control — a plausible-but-absent script is refused, not run", async () => {
    // Exactly the case §08 of the Phase A protocol names as the grounding
    // control: a command that reads like it could be real, planted where no
    // such script exists.
    const f = await fixture({ build: "tsc" });
    try {
      const result = await groundCommand(
        f.path,
        "npm run db:migrate:deploy",
        new InputRecorder(f.path),
      );
      expect(result.grounded).toBe(false);
      expect(result.reason).toContain("db:migrate:deploy");
    } finally {
      await f.cleanup();
    }
  });

  test("pnpm/yarn/bun run forms are recognised the same way", async () => {
    const f = await fixture({ migrate: "prisma migrate deploy" });
    const recorder = new InputRecorder(f.path);
    try {
      expect((await groundCommand(f.path, "pnpm run migrate", recorder)).grounded).toBe(true);
      expect((await groundCommand(f.path, "yarn run migrate", recorder)).grounded).toBe(true);
      expect((await groundCommand(f.path, "yarn migrate", recorder)).grounded).toBe(true);
      expect((await groundCommand(f.path, "bun run migrate", recorder)).grounded).toBe(true);
    } finally {
      await f.cleanup();
    }
  });

  test("a known binary with no target is grounded by name alone", async () => {
    const f = await fixture({});
    try {
      const result = await groundCommand(f.path, "npm ci", new InputRecorder(f.path));
      expect(result.grounded).toBe(true);
    } finally {
      await f.cleanup();
    }
  });

  test("npx needs its target to actually resolve", async () => {
    const f = await fixture({});
    const recorder = new InputRecorder(f.path);
    try {
      const missing = await groundCommand(f.path, "npx prisma migrate deploy", recorder);
      expect(missing.grounded).toBe(false);

      await mkdir(join(f.path, "node_modules/.bin"), { recursive: true });
      await writeFile(join(f.path, "node_modules/.bin/prisma"), "#!/bin/sh\n", "utf8");
      const present = await groundCommand(f.path, "npx prisma migrate deploy", recorder);
      expect(present.grounded).toBe(true);
    } finally {
      await f.cleanup();
    }
  });

  test("an unknown bare binary is refused unless it resolves locally", async () => {
    const f = await fixture({});
    try {
      const result = await groundCommand(
        f.path,
        "some-fictional-tool migrate",
        new InputRecorder(f.path),
      );
      expect(result.grounded).toBe(false);
    } finally {
      await f.cleanup();
    }
  });

  test("empty command is refused", async () => {
    const f = await fixture({});
    try {
      expect((await groundCommand(f.path, "   ", new InputRecorder(f.path))).grounded).toBe(false);
    } finally {
      await f.cleanup();
    }
  });
});
