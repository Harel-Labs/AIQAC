#!/usr/bin/env bun
/**
 * The determinism gate.
 *
 * Byte-identity holds for DETERMINISTIC artifacts only, given identical inputs
 * and identical producer version. Model artifacts drift even at temperature
 * zero — a gate that does not make that distinction fails on the first profile
 * run, gets disabled, and takes the real check down with it. So this script
 * refuses to accept a model-provenance artifact at all.
 *
 * Three properties, all of which have broken real systems:
 *
 *   1. Key insertion order does not matter.
 *   2. Directory-read order does not matter. `readdir` differs across APFS and
 *      ext4, so this is the property that makes CI agree with a workstation.
 *   3. The bytes match a committed golden file, so a change is a reviewable diff
 *      rather than a silent drift.
 *
 * At M00 the subject is the canonical writer over a representative envelope. At
 * M01 the subject becomes @qarth/detect's output over fixtures/golden-minimal,
 * and the shuffle becomes a real shuffled glob.
 *
 * Run with --update to rewrite the golden after an intended change.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { canonicalize, InputRecorder, isDeterministic, type Artifact } from "@qarth/core";
import { goldenExpected, goldenMinimal } from "@qarth/fixtures";

const REPO_ROOT = goldenMinimal.repo;
const GOLDEN = goldenExpected("golden-minimal", "envelope.json");

/** Files "read" by the notional producer, in a deliberately unsorted order. */
const READS: readonly (readonly [string, string])[] = [
  ["src/routes.ts", 'export const routes = ["/api/cart", "/api/checkout"];\n'],
  ["package.json", '{"name":"golden-minimal"}\n'],
  ["migrations/001_init.sql", "CREATE TABLE carts (id uuid PRIMARY KEY);\n"],
];

const STATS: readonly string[] = ["docker-compose.yml", ".nvmrc"];

function buildArtifact(order: "declared" | "reversed"): Artifact<unknown> {
  const recorder = new InputRecorder(REPO_ROOT);
  const reads = order === "declared" ? READS : [...READS].reverse();
  const stats = order === "declared" ? STATS : [...STATS].reverse();

  for (const [path, contents] of reads) {
    recorder.recordRead(`${REPO_ROOT}/${path}`, contents);
  }
  for (const path of stats) {
    recorder.recordStat(`${REPO_ROOT}/${path}`);
  }

  const inputs = recorder.seal({ sha: "b".repeat(40), dirty: false });
  const body = {
    deps: ["pg"],
    routes: ["/api/cart", "/api/checkout"],
    tables: ["carts", "inventory"],
    queues: [],
  };

  // Two literals with different key order, to exercise property 1.
  return order === "declared"
    ? {
        schema: "qarth.dev/structural/1",
        producer: "@qarth/core@0.0.1+golden",
        inputs,
        provenance: { kind: "direct" },
        body,
      }
    : {
        body,
        provenance: { kind: "direct" },
        inputs,
        producer: "@qarth/core@0.0.1+golden",
        schema: "qarth.dev/structural/1",
      };
}

function render(artifact: Artifact<unknown>): string {
  if (!isDeterministic(artifact.provenance)) {
    throw new Error(
      `refusing to gate ${artifact.schema} on byte-identity: provenance is ${artifact.provenance.kind}, ` +
        `and model artifacts drift even at temperature zero`,
    );
  }
  return canonicalize(artifact, { repoRoot: REPO_ROOT });
}

const declared = render(buildArtifact("declared"));
const reversed = render(buildArtifact("reversed"));

const failures: string[] = [];

if (declared !== reversed) {
  failures.push(
    "key insertion order and directory-read order changed the output — canonicalize is not canonical",
  );
}

if (process.argv.includes("--update")) {
  await mkdir(dirname(GOLDEN), { recursive: true });
  await writeFile(GOLDEN, declared, "utf8");
  console.log(`verify:determinism — golden updated (${String(declared.length)} bytes)`);
  process.exit(0);
}

let golden: string | null = null;
try {
  golden = await readFile(GOLDEN, "utf8");
} catch {
  failures.push(`golden file missing at ${GOLDEN} — run 'bun run verify:determinism --update'`);
}

if (golden !== null && golden !== declared) {
  failures.push("output no longer matches the committed golden file");
  const g = golden.split("\n");
  const d = declared.split("\n");
  for (let i = 0; i < Math.max(g.length, d.length); i += 1) {
    if (g[i] !== d[i]) {
      failures.push(
        `  line ${String(i + 1)}: golden ${JSON.stringify(g[i])} !== got ${JSON.stringify(d[i])}`,
      );
      break;
    }
  }
}

if (failures.length > 0) {
  console.error("verify:determinism FAILED");
  for (const failure of failures) {
    console.error(`  ✕ ${failure}`);
  }
  process.exit(1);
}

console.log(`verify:determinism ok — ${String(declared.length)} bytes, stable under shuffle`);
