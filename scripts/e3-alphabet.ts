#!/usr/bin/env bun
/**
 * Reading the target's declared alphabet and data-layer mocking — the
 * "what is written down" half that a pass's writes are checked against.
 */
import { planMutations } from "@qarth/mutation";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TARGET_CONFIG, TARGET_NAME } from "./e3-targets.ts";

const ROOT = join(import.meta.dir, "..");

interface AlphabetBody {
  readonly columnar: readonly never[];
  readonly relational: readonly never[];
  readonly invariant: readonly never[];
  readonly census: { readonly tables: number };
}

export function alphabetBody(): AlphabetBody {
  return JSON.parse(
    readFileSync(join(ROOT, `experimental/runs/${TARGET_NAME}/alphabet.json`), "utf8"),
  ).body;
}

export function alphabetElements(): ReturnType<typeof planMutations> {
  const body = alphabetBody();
  return planMutations([...body.columnar, ...body.relational, ...body.invariant]);
}

/**
 * Tests whose data layer is a fake, read out of the target's own configuration
 * rather than inferred from the absence of writes.
 *
 * The unit config loads one setup file for every test file it runs, so a mock
 * of the database module there applies to the whole suite. Returns null when no
 * such mock is declared — then "did not write" has not been explained and must
 * not be reported as though it had.
 */
export function mockedDataLayerCount(executed: number): number | null {
  const setup = join(ROOT, TARGET_CONFIG.cwd, "vitestSetup.ts");
  if (!existsSync(setup)) {
    return null;
  }
  const source = readFileSync(setup, "utf8");
  return /vi\.mock\(\s*"@formbricks\/database/.test(source) ? executed : null;
}
