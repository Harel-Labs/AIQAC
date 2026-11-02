import { columnValue, type Row } from "#src/row.ts";
import { enumSetMember, type ColumnarSpec } from "#src/vocabulary.ts";

/**
 * What a row says about one element.
 *
 * Three outcomes, never collapsed: a value from the element's declared set; a
 * value outside it, which feeds the Novel bucket and is never dropped; or
 * `unevaluated`, for element kinds this build cannot read yet. An image missing
 * the column is none of these — `columnValue` throws.
 */
export type Reading =
  | { readonly kind: "value"; readonly value: string }
  | { readonly kind: "out-of-vocabulary"; readonly raw: string | null }
  | { readonly kind: "unevaluated"; readonly reason: string };

function value(v: string): Reading {
  return { kind: "value", value: v };
}

function outside(raw: string | null): Reading {
  return { kind: "out-of-vocabulary", raw };
}

/** `{ADMIN,"TEAM LEAD"}` → members. Anything not shaped like an array literal → null. */
export function parseArrayLiteral(raw: string): string[] | null {
  if (!raw.startsWith("{") || !raw.endsWith("}")) {
    return null;
  }
  const inner = raw.slice(1, -1).trim();
  if (inner === "") {
    return [];
  }
  return inner.split(",").map((member) => member.trim().replace(/^"(.*)"$/, "$1"));
}

function interpret(spec: ColumnarSpec, raw: string | null): Reading {
  switch (spec.subkind) {
    case "enum":
      return raw === null ? outside(raw) : value(raw);
    case "boolean":
      if (raw === "t" || raw === "true") {
        return value("true");
      }
      if (raw === "f" || raw === "false") {
        return value("false");
      }
      return outside(raw);
    case "nullable_fk":
      return value(raw === null ? "absent" : "present");
    case "enum_set": {
      const member = enumSetMember(spec.id);
      if (member === null) {
        return { kind: "unevaluated", reason: `${spec.id} names no member` };
      }
      if (raw === null) {
        return value("absent");
      }
      const members = parseArrayLiteral(raw);
      return members === null
        ? outside(raw)
        : value(members.includes(member) ? "present" : "absent");
    }
    case "numeric":
      // No corpus element declares a threshold, and parsing one from a CHECK
      // expression is not built. Guessing a bucket would be capture choosing the
      // abstraction, which the membership rule exists to prevent.
      return { kind: "unevaluated", reason: "numeric thresholds are not evaluated in this build" };
  }
}

export function readColumnar(spec: ColumnarSpec, image: Row): Reading {
  const raw = columnValue(image, spec.table, spec.column);
  const reading = interpret(spec, raw);
  if (reading.kind === "value" && !spec.values.includes(reading.value)) {
    return outside(raw);
  }
  return reading;
}
