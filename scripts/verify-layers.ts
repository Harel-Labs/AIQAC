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
  // The diff — the deliverable, and a scoring path, so it never reaches a
  // model. It reads capture's transitions; states arrive as a structural view.
  "@qarth/graph": ["@qarth/core", "@qarth/capture"],
  // E4's evaluation: decoded changes against what a probe says it wrote, and
  // the zone. The verdict on decoding is a scoring path, so it never reaches a
  // model. It reads capture's decoder; the probe itself runs in a container.
  "@qarth/e4": ["@qarth/core", "@qarth/capture"],
  // Mutation operators: alphabet elements rendered as Postgres triggers.
  //
  // Listed in the I/O tier before it existed, on the assumption that breaking a
  // database is an I/O act. As built it is not: it renders SQL and executes
  // none of it, so it is deterministic and nowhere near a model — which is what
  // lets the plan be byte-identical across runs of one alphabet.
  "@qarth/mutation": ["@qarth/core", "@qarth/alphabet"],
  // E3's marker hook: the emitter side of the boundaries capture reads.
  // Deterministic tier — it writes a string into the WAL and nothing else, and
  // the only thing it needs from this repo is the grammar's other half, which
  // it meets in a test rather than by importing it into the target's process.
  "@qarth/e3": ["@qarth/capture"],

  // Model tier. The gateway depends on core only — prompts live with the stage
  // that owns them, so a stage dependency here would invert the graph.
  "@qarth/model": ["@qarth/core"],
  "@qarth/profile": ["@qarth/core", "@qarth/model"],
  "@qarth/states": ["@qarth/core", "@qarth/model"],

  // I/O tier.
  "@qarth/sandbox": ["@qarth/core"],
  "@qarth/runner": ["@qarth/core"],
  "@qarth/capture": ["@qarth/core"],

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
  /** Every `@qarth/*` specifier appearing in this package's sources. */
  readonly imports: readonly string[];
}

interface Violation {
  readonly pkg: string;
  readonly message: string;
}

const SPECIFIER = /(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g;

/**
 * Every `@qarth/*` specifier under a package's `src/`, test files included.
 *
 * Reading the manifest alone was a hole, and a load-bearing one: TypeScript
 * resolves `@qarth/*` through the root `paths` map and Bun resolves it through
 * workspace symlinks, so a source import works with no manifest entry at all.
 * `@qarth/detect` could import `@qarth/model` and pass every gate — invariant 2
 * defeated by omitting a line from a JSON file nobody was required to write.
 *
 * Tests count. A test is code in the package's tree, and a package that can
 * reach the model tier in its tests can reach it.
 */
async function readImports(dir: string): Promise<string[]> {
  const found = new Set<string>();
  const walk = async (path: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch {
      return; // A package need not have sources yet; interface-only ones do not.
    }
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        await walk(child);
        continue;
      }
      if (!entry.name.endsWith(".ts")) {
        continue;
      }
      const source = await readFile(child, "utf8");
      for (const match of source.matchAll(SPECIFIER)) {
        const specifier = match[1];
        if (specifier !== undefined && specifier.startsWith("@qarth/")) {
          found.add(specifier.split("/").slice(0, 2).join("/"));
        }
      }
    }
  };
  await walk(dir);
  return [...found].sort();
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
    manifests.push({
      name: parsed.name,
      dependencies: deps,
      imports: await readImports(join(PACKAGES_DIR, entry.name, "src")),
    });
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
    const declared = Object.keys(manifest.dependencies).filter((d) => d.startsWith("@qarth/"));
    for (const dep of declared) {
      if (!allowed.includes(dep)) {
        violations.push({
          pkg: manifest.name,
          message: `may not depend on ${dep}. Allowed: ${allowed.length === 0 ? "(nothing)" : allowed.join(", ")}.`,
        });
      }
    }

    for (const dep of manifest.imports) {
      if (dep === manifest.name) {
        continue;
      }
      if (!allowed.includes(dep)) {
        violations.push({
          pkg: manifest.name,
          message: `imports ${dep} in its sources, which its tier forbids. Allowed: ${allowed.length === 0 ? "(nothing)" : allowed.join(", ")}.`,
        });
        continue;
      }
      // An allowed import with no manifest entry still means the manifest has
      // stopped describing the package, and the `bun add` rule was bypassed.
      if (!declared.includes(dep)) {
        violations.push({
          pkg: manifest.name,
          message: `imports ${dep} but does not declare it. Run \`bun add ${dep}\` in that package.`,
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
  // Two edges, because there are two ways to build one. The manifest-only
  // version of this self-test passed for months while the source path was
  // entirely unchecked — a planted edge that is not the one an author would
  // actually write proves nothing about the check.
  const planted: Manifest[] = [
    ...manifests,
    { name: "@qarth/detect", dependencies: { "@qarth/model": "workspace:*" }, imports: [] },
    { name: "@qarth/schema", dependencies: {}, imports: ["@qarth/model"] },
  ];
  const violations = check(planted);
  const viaManifest = violations.some(
    (v) => v.pkg === "@qarth/detect" && v.message.includes("may not depend on @qarth/model"),
  );
  const viaImport = violations.some(
    (v) => v.pkg === "@qarth/schema" && v.message.includes("imports @qarth/model"),
  );
  if (!viaManifest) {
    console.error("verify:layers self-test FAILED — a planted detect->model dependency was missed");
    process.exit(1);
  }
  if (!viaImport) {
    console.error(
      "verify:layers self-test FAILED — a planted schema->model source import was missed",
    );
    process.exit(1);
  }
  console.log("verify:layers self-test ok — both planted model edges were caught");
}

const violations = check(manifests);
report(violations, "layer violations");

if (violations.length > 0) {
  process.exit(1);
}

console.log(`verify:layers ok — ${String(manifests.length)} packages, 0 violations`);
