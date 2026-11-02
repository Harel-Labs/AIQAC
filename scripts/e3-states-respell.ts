#!/usr/bin/env bun
/**
 * Respell a grounded state selection after the alphabet's value spelling
 * changed — without selecting again.
 *
 * E3 round 03 found that enum values were recorded under their Prisma names
 * (`PENDING`) while the database stores the `@map` label (`pending`). The fix
 * changes how values are spelled, not which values exist or in what order, so a
 * selection made over the old spelling means exactly the same states over the
 * new one. Re-running the selector would instead produce different states and
 * call it the same experiment.
 *
 * The mapping is positional — enum values keep declaration order — and refused
 * unless it is exact: same element ids, same value counts, and every respelled
 * value found at a position. Anything else is a vocabulary change, and a
 * vocabulary change needs a new selection, not this.
 *
 *   bun run scripts/e3-states-respell.ts <old-alphabet.json> <target> <out-selection.json>
 *
 * Then ground the output with e3-states-ground.ts as usual.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const [oldPath, target, outPath] = process.argv.slice(2);
if (oldPath === undefined || target === undefined || outPath === undefined) {
  console.error("usage: e3-states-respell.ts <old-alphabet.json> <target> <out-selection.json>");
  process.exit(1);
}

type Element = { id: string; values: string[] };
const valuesOf = (path: string): Map<string, string[]> => {
  const body = JSON.parse(readFileSync(path, "utf8")).body;
  return new Map([...body.columnar, ...body.relational].map((e: Element) => [e.id, e.values]));
};
const before = valuesOf(oldPath);
const after = valuesOf(join(ROOT, `experimental/runs/${target}/alphabet.json`));

const problems: string[] = [];
if (before.size !== after.size || [...before.keys()].some((id) => !after.has(id))) {
  problems.push("element ids differ — this is a vocabulary change, not a respelling");
}
for (const [id, old] of before) {
  const now = after.get(id);
  if (now !== undefined && now.length !== old.length) {
    problems.push(`${id}: ${String(old.length)} values became ${String(now.length)}`);
  }
}

const artifact = JSON.parse(
  readFileSync(join(ROOT, `experimental/runs/${target}/states-${target}-seed1.json`), "utf8"),
);
const states: {
  name: string;
  rationale: string;
  valuations: { element: string; value: string }[];
}[] = artifact.body.states;
let respelled = 0;
for (const state of states) {
  for (const valuation of state.valuations) {
    const old = before.get(valuation.element);
    const now = after.get(valuation.element);
    if (old === undefined || now === undefined) {
      continue;
    }
    const at = old.indexOf(valuation.value);
    if (at < 0) {
      problems.push(`${state.name}: ${valuation.element}=${valuation.value} is not an old value`);
      continue;
    }
    const spelled = now[at] ?? valuation.value;
    if (spelled !== valuation.value) {
      valuation.value = spelled;
      respelled += 1;
    }
  }
}

if (problems.length > 0) {
  console.error(`respelling refused:\n  ${problems.slice(0, 10).join("\n  ")}`);
  process.exit(1);
}
writeFileSync(outPath, `${JSON.stringify({ states }, null, 2)}\n`);
console.log(
  `${String(respelled)} valuations respelled across ${String(states.length)} states — now ground ${outPath}`,
);
