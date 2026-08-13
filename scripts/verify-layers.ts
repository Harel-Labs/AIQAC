#!/usr/bin/env bun
/**
 * The package-graph allowlist.
 *
 * A denylist ("profile must not depend on alphabet") has a false negative for
 * every package not yet written, so every future mistake would be legal by
 * default. This is an allowlist: a package with no entry fails, and a dependency
 * not named fails.
 *
 * Two invariants from the governing spec are encoded here:
 *
 *   detect, alphabet -> core only
 *     Detection output IS the dataset. A model reachable from detection means
 *     the 30-repo scan measures the prompt instead of the world.
 *
 *   profile -> core, model
 *     The state graph is implementation flow; the profile must read declared
 *     intent only. Note that alphabet is derived from DECLARED structure — the
 *     same source pass A legitimately reads — so it was never the threat the
 *     original denylist named.
 *
 * What this check cannot cover: @qarth/cli imports everything, so it can launder
 * evidence with a single type assertion. That is the ESLint cast ban's job.
 *
 * Run with --self-test to prove the check fails on a planted bad edge.
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_DIR = join(ROOT, "packages");

/** Package name -> the internal packages it may depend on. */
const ALLOW: Readonly<Record<string, readonly string[]>> = {
  "@qarth/core": [],

  // Deterministic tier. Unreachable from any model, by construction.
  "@qarth/detect": ["@qarth/core"],
  "@qarth/schema": ["@qarth/core"],
  "@qarth/alphabet": ["@qarth/core", "@qarth/schema"],
  "@qarth/attribute": ["@qarth/core"],

  // Model tier. The gateway depends on core only — prompts live with the stage
  // that owns them, so a stage dependency here would invert the graph.
  "@qarth/model": ["@qarth/core"],
  "@qarth/profile": ["@qarth/core", "@qarth/model"],
  "@qarth/states": ["@qarth/core", "@qarth/model"],

  // I/O tier.
  "@qarth/sandbox": ["@qarth/core"],
  "@qarth/runner": ["@qarth/core"],
  "@qarth/capture": ["@qarth/core"],
  "@qarth/mutation": ["@qarth/core"],

  // Reads artifacts off disk by schema and recomputes nothing. Aggregating both
  // sides of the evidence wall downstream is fine; the wall is directional.
  "@qarth/report": ["@qarth/core"],

  "@qarth/driver": ["@qarth/core"],
  "@qarth/fixtures": ["@qarth/core"],

  // The orchestrator, and the only wildcard.
  "@qarth/cli": ["*"],
};

interface Manifest {
  readonly name: string;
  readonly dependencies: Readonly<Record<string, string>>;
}

interface Violation {
  readonly pkg: string;
  readonly message: string;
}

async function readManifests(): Promise<Manifest[]> {
  const entries = await readdir(PACKAGES_DIR, { withFileTypes: true });
  const manifests: Manifest[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const raw: unknown = JSON.parse(
      await readFile(join(PACKAGES_DIR, entry.name, "package.json"), "utf8"),
    );
    const parsed = raw as { name?: unknown; dependencies?: unknown };
    if (typeof parsed.name !== "string") {
      throw new Error(`packages/${entry.name}/package.json has no name`);
    }
    const deps =
      typeof parsed.dependencies === "object" && parsed.dependencies !== null
        ? (parsed.dependencies as Record<string, string>)
        : {};
    manifests.push({ name: parsed.name, dependencies: deps });
  }
  return manifests;
}

function check(manifests: readonly Manifest[]): Violation[] {
  const violations: Violation[] = [];

  for (const manifest of manifests) {
    const allowed = ALLOW[manifest.name];
    if (allowed === undefined) {
      violations.push({
        pkg: manifest.name,
        message: `has no entry in the allowlist. Add one to scripts/verify-layers.ts and state which tier it belongs to.`,
      });
      continue;
    }
    if (allowed.includes("*")) {
      continue;
    }
    for (const dep of Object.keys(manifest.dependencies)) {
      if (!dep.startsWith("@qarth/")) {
        continue;
      }
      if (!allowed.includes(dep)) {
        violations.push({
          pkg: manifest.name,
          message: `may not depend on ${dep}. Allowed: ${allowed.length === 0 ? "(nothing)" : allowed.join(", ")}.`,
        });
      }
    }
  }

  return violations;
}

function report(violations: readonly Violation[], label: string): void {
  if (violations.length === 0) {
    return;
  }
  console.error(`${label}:`);
  for (const violation of violations) {
    console.error(`  ✕ ${violation.pkg} ${violation.message}`);
  }
}

const manifests = await readManifests();
const selfTest = process.argv.includes("--self-test");

if (selfTest) {
  // The check is only worth running if it can fail. Plant the edge the spec
  // names as the dangerous one and require a violation.
  const planted: Manifest[] = [
    ...manifests,
    { name: "@qarth/detect", dependencies: { "@qarth/model": "workspace:*" } },
  ];
  const violations = check(planted);
  const caught = violations.some(
    (v) => v.pkg === "@qarth/detect" && v.message.includes("@qarth/model"),
  );
  if (!caught) {
    console.error("verify:layers self-test FAILED — a planted detect->model edge was not caught");
    process.exit(1);
  }
  console.log("verify:layers self-test ok — planted detect->model edge was caught");
}

const violations = check(manifests);
report(violations, "layer violations");

if (violations.length > 0) {
  process.exit(1);
}

console.log(`verify:layers ok — ${String(manifests.length)} packages, 0 violations`);
