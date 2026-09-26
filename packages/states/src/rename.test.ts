import { describe, expect, test } from "bun:test";
import { isDeterministic, provenanceSchema } from "@qarth/core";
import { SELECTION_PROMPT } from "#src/prompts.ts";
import {
  applyRenaming,
  DOCUMENSO_RENAMING,
  FORMBRICKS_RENAMING,
  renamingConsistencyCheck,
  renamingHash,
} from "#src/rename.ts";
import { STATES_ARTIFACT } from "#src/schema.ts";

describe("applyRenaming", () => {
  // The nouns appear glued into identifiers far more often than standing alone;
  // a substitution catching only whole words leaves the vocabulary visible.
  test("substitutes inside identifiers", () => {
    expect(applyRenaming("col:Document.status", DOCUMENSO_RENAMING)).toBe("col:Contract.status");
    expect(applyRenaming("documentId", DOCUMENSO_RENAMING)).toBe("contractId");
    expect(applyRenaming("DocumentMeta", DOCUMENSO_RENAMING)).toBe("ContractMeta");
  });

  test("preserves case", () => {
    expect(applyRenaming("DOCUMENT", DOCUMENSO_RENAMING)).toBe("CONTRACT");
    expect(applyRenaming("document", DOCUMENSO_RENAMING)).toBe("contract");
  });

  test("both spellings of organisation map to the same replacement", () => {
    expect(applyRenaming("Organisation", DOCUMENSO_RENAMING)).toBe("Consortium");
    expect(applyRenaming("Organization", DOCUMENSO_RENAMING)).toBe("Consortium");
  });

  test("text with no domain noun is unchanged", () => {
    expect(applyRenaming("col:User.createdAt", DOCUMENSO_RENAMING)).toBe("col:User.createdAt");
  });
});

describe("renamingConsistencyCheck", () => {
  test("clean when nothing survived", () => {
    const renamed = applyRenaming(
      "col:Document.status rel:Recipient.id inv:Signature",
      DOCUMENSO_RENAMING,
    );
    expect(renamingConsistencyCheck(renamed, DOCUMENSO_RENAMING)).toEqual({
      clean: true,
      survivors: [],
    });
  });

  // The check has to be able to fail. An unapplied substitution is the bug that
  // would silently void the whole memorisation control.
  test("names the survivors when substitution was skipped", () => {
    const result = renamingConsistencyCheck("col:Document.status", DOCUMENSO_RENAMING);
    expect(result.clean).toBe(false);
    expect(result.survivors).toEqual(["Document"]);
  });
});

describe("renamingHash", () => {
  test("is content-derived and stable", () => {
    expect(renamingHash(DOCUMENSO_RENAMING)).toBe(renamingHash(DOCUMENSO_RENAMING));
  });

  test("distinguishes the two corpora", () => {
    expect(renamingHash(DOCUMENSO_RENAMING)).not.toBe(renamingHash(FORMBRICKS_RENAMING));
  });
});

// `states.json` carries model provenance and drifts at temperature zero.
// `verify:determinism` keys its exclusion on `isDeterministic`, so that is what
// gets asserted — an exclusion nobody asserts is one nobody notices
// disappearing, and the gate would then fail on the first sweep and be turned
// off, taking the real check with it.
describe("determinism boundary", () => {
  const provenance = provenanceSchema.parse({
    kind: "model",
    promptId: SELECTION_PROMPT.id,
    promptHash: `sha256:${"0".repeat(64)}`,
    modelId: "llama3.2:latest",
    paramsHash: `sha256:${"1".repeat(64)}`,
    inputHash: `sha256:${"2".repeat(64)}`,
  });

  test("a states artifact is never gated on byte-identity", () => {
    expect(STATES_ARTIFACT).toBe("qarth.dev/states/1");
    expect(isDeterministic(provenance)).toBe(false);
  });

  test("but the deterministic kinds still are", () => {
    expect(isDeterministic(provenanceSchema.parse({ kind: "direct" }))).toBe(true);
  });

  test("provenance carries nothing temporal", () => {
    expect(() =>
      provenanceSchema.parse({
        kind: "model",
        promptId: "states.select",
        promptHash: `sha256:${"0".repeat(64)}`,
        modelId: "llama3.2:latest",
        paramsHash: `sha256:${"1".repeat(64)}`,
        inputHash: `sha256:${"2".repeat(64)}`,
        latencyMs: 1204,
      }),
    ).toThrow();
  });
});
