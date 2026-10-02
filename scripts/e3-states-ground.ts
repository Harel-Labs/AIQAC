#!/usr/bin/env bun
/**
 * Ground a state selection against the vocabulary it was given, then write the
 * artifact.
 *
 * The selection stage is model-tier, and this round's model was an agent rather
 * than an API call — which changes nothing about the gate. Protocol §07 forces
 * `bad` on any grounding violation regardless of how good the states look: a
 * selector that invents an element has not performed selection over a fixed
 * vocabulary at all, it has done something else that resembles it.
 *
 * Provenance records what actually produced it. `external-cli/claude-code@unpinned`
 * is the existing convention for a stand-in selector, and it is not pinned,
 * which is the point of saying so.
 *
 *   bun run scripts/e3-states-ground.ts <selection.json> <target>
 */
import { sha256 } from "@qarth/core";
import {
  groundingPasses,
  groundStates,
  statesBodySchema,
  STATES_ARTIFACT,
  type ElementView,
} from "@qarth/states";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const [selectionPath, target = "formbricks"] = process.argv.slice(2);

if (selectionPath === undefined) {
  console.error("usage: e3-states-ground.ts <selection.json> [target]");
  process.exit(1);
}

const alphabetPath = join(ROOT, `experimental/runs/${target}/alphabet.json`);
const alphabet = JSON.parse(readFileSync(alphabetPath, "utf8")).body;
const elements: ElementView[] = [...alphabet.columnar, ...alphabet.relational].map(
  (element: { id: string; values: string[]; derivedFrom: string | null }) => ({
    id: element.id,
    values: element.values,
    derivedFrom: element.derivedFrom,
  }),
);

const states = statesBodySchema.parse(JSON.parse(readFileSync(selectionPath, "utf8")));
const result = groundStates(states, elements);

console.log(
  `${String(states.states.length)} states · ${String(result.grounded)}/${String(result.total)} valuations grounded`,
);
if (result.violations.length > 0) {
  const byKind = new Map<string, number>();
  for (const violation of result.violations) {
    byKind.set(violation.kind, (byKind.get(violation.kind) ?? 0) + 1);
  }
  console.log(`violations: ${[...byKind].map(([k, n]) => `${k} ${String(n)}`).join(", ")}`);
  for (const violation of result.violations.slice(0, 10)) {
    console.log(
      `  ${violation.kind}: ${violation.stateName} — ${violation.element}=${violation.value}`,
    );
  }
}

if (!groundingPasses(result)) {
  console.error("\ngrounding FAILED — the selection is not over the vocabulary it was given");
  process.exit(1);
}

// The element rendering is rebuilt here, byte for byte as the selector saw it,
// so the input hash covers what was actually shown rather than the file it came
// from.
const elementText = elements.map((e) => `${e.id}  [${e.values.join(", ")}]`).join("\n");

const artifact = {
  body: states,
  inputs: {
    files: [
      {
        hash: sha256(readFileSync(alphabetPath, "utf8")),
        mode: "read",
        path: `experimental/runs/${target}/alphabet.json`,
      },
    ],
  },
  producer: "scripts/e3-states-ground.ts@0.0.01",
  provenance: {
    inputHash: sha256(elementText),
    kind: "model",
    modelId: "external-cli/claude-code@unpinned",
    paramsHash: sha256("{}"),
    promptHash: sha256("states/selection@1"),
  },
  schema: STATES_ARTIFACT,
};

const out = join(ROOT, `experimental/runs/${target}/states-${target}-seed1.json`);
writeFileSync(out, `${JSON.stringify(artifact, null, 2)}\n`);
console.log(`\ngrounding ok — written to experimental/runs/${target}/states-${target}-seed1.json`);
