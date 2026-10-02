import { describe, expect, test } from "bun:test";
import { promptHash } from "@qarth/model";
import { SELECTION_PROMPT } from "#src/prompts.ts";

/** Recorded in experimental/runs/documenso/e2a-manifest.json when seed 1 was rendered. */
const SEED_1_PROMPT_HASH =
  "sha256:0e43f005c16dd3a01b6cd2234f0d3b71b4f9f4a014e679f2edb2599160fe796d";

const RULE = "names the same table";

describe("selection prompt v2", () => {
  test("states the single-table rule", () => {
    expect(SELECTION_PROMPT.version).toBe(2);
    expect(SELECTION_PROMPT.render({ elements: [], renaming: null })).toContain(RULE);
  });

  // The inequality below is only meaningful if the recorded hash is really
  // seed 1's prompt. Rebuilding v1 from v2 minus the rule must reproduce it —
  // otherwise "not equal" would pass against any string at all.
  test("rebuilding v1 reproduces seed 1's recorded hash", () => {
    const v1 = SELECTION_PROMPT.template
      .split("\n")
      .filter((line) => !line.includes(RULE))
      .join("\n");
    expect(promptHash({ id: SELECTION_PROMPT.id, version: 1, template: v1 })).toBe(
      SEED_1_PROMPT_HASH,
    );
  });

  test("is not the prompt seed 1 answered", () => {
    expect(promptHash(SELECTION_PROMPT)).not.toBe(SEED_1_PROMPT_HASH);
  });
});
