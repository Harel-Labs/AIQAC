import type { ColumnarElement, Element, RelationalElement } from "@qarth/alphabet";
import {
  firedSql,
  installSql,
  quoteIdent,
  quoteLiteral,
  removeSql,
  triggerName,
  type TriggerSpec,
} from "#src/sql.ts";

/**
 * The five operators, each derived from an alphabet element.
 *
 * Every one stays inside the declared domain — a different legal enum value, a
 * foreign key the schema already says may be null. The design records why: an
 * operator that violates a constraint surfaces as an error rather than a silent
 * divergence, and an error is not the thing being measured. A mutation that
 * raises when it is applied is discarded as invalid rather than counted as
 * killed.
 */

export const MUTATION_OPERATORS = ["freeze", "divert", "stale", "orphan", "drop"] as const;
export type MutationOperator = (typeof MUTATION_OPERATORS)[number];

export interface Mutation {
  /** `<operator>:<element id>`. sort key: byte-wise. */
  readonly id: string;
  readonly operator: MutationOperator;
  readonly element: string;
  /** The table the trigger sits on — for a relational operator, the child. */
  readonly table: string;
  readonly install: string;
  readonly remove: string;
  /**
   * What to break, as data rather than SQL — for an arm that cannot run SQL
   * (E3 round 04: the in-memory store). Physical names, as the alphabet holds
   * them; the store arm maps them to its own spelling.
   */
  readonly spec: MutationSpec;
}

export interface MutationSpec {
  readonly operator: MutationOperator;
  /** As `Mutation.table`: the child table for a relational operator. */
  readonly table: string;
  /** The column the trigger acts on — the foreign key for orphan and drop. */
  readonly column: string;
  /** The element's declared values, in declaration order. */
  readonly values: readonly string[];
}

/** An operator that has no element to attack, kept rather than dropped. */
export interface Inapplicable {
  readonly element: string;
  readonly operator: MutationOperator;
  readonly reason: string;
}

interface BodySpec extends Omit<TriggerSpec, "name" | "comment" | "body"> {
  /** Built from the mutation's own id, which the body reports when it fires. */
  readonly body: (mutationId: string) => string;
}

function mutationOf(operator: MutationOperator, element: Element, spec: BodySpec): Mutation {
  const id = `${operator}:${element.id}`;
  const name = triggerName(operator, element.id);
  const full: TriggerSpec = {
    table: spec.table,
    event: spec.event,
    body: spec.body(id),
    name,
    comment: `qarth ${operator} of ${element.id}`,
  };
  return {
    id,
    operator,
    element: element.id,
    table: spec.table,
    install: installSql(full),
    remove: removeSql(full),
    spec: {
      operator,
      table: spec.table,
      column:
        element.kind === "relational"
          ? element.childColumn
          : element.kind === "columnar"
            ? element.column
            : "",
      values: element.values,
    },
  };
}

/**
 * The transition is silently refused: the row is written, the value does not move.
 *
 * Reports firing only when the application actually tried to move the value.
 * An update that leaves the column alone is not an attack on this element, and
 * counting it as one is exactly how round 02 scored untouched mutations
 * `escaped`.
 */
function freezeBody(column: string, id: string): string {
  const c = quoteIdent(column);
  return [
    `  IF NEW.${c} IS DISTINCT FROM OLD.${c} THEN`,
    `    ${firedSql(id)}`,
    `    NEW.${c} := OLD.${c};`,
    "  END IF;",
    "  RETURN NEW;",
  ].join("\n");
}

/**
 * Each declared value is rewritten to the next one, declaration order, wrapping.
 *
 * The cast through `text` keeps this inside the domain: the result is one of the
 * column's own declared values, so the write succeeds and lands in a legal but
 * wrong state.
 *
 * Round 03 narrows when it acts: on INSERT whenever a declared value is written,
 * on UPDATE only when the application is changing this column. Round 02 rotated
 * the column on every update, including ones that never touched it — rewriting
 * state the application did not ask to change, which is not the declared
 * transition. The nested IF is deliberate: `OLD` is unassigned on INSERT, and
 * plpgsql does not promise to short-circuit an OR.
 */
function divertBody(column: string, values: readonly string[], id: string): string {
  const c = quoteIdent(column);
  const inRotation = `NEW.${c}::text IN (${values.map(quoteLiteral).join(", ")})`;
  const arms = values.map(
    (value, index) =>
      `      WHEN ${quoteLiteral(value)} THEN ${quoteLiteral(values[(index + 1) % values.length] ?? value)}`,
  );
  const rotate = [
    `      ${firedSql(id)}`,
    `      NEW.${c} := CASE NEW.${c}::text`,
    ...arms.map((arm) => `  ${arm}`),
    `        ELSE NEW.${c}::text`,
    "      END;",
  ];
  return [
    `  IF ${inRotation} THEN`,
    "    IF TG_OP = 'INSERT' THEN",
    ...rotate,
    `    ELSIF NEW.${c} IS DISTINCT FROM OLD.${c} THEN`,
    ...rotate,
    "    END IF;",
    "  END IF;",
    "  RETURN NEW;",
  ].join("\n");
}

function columnarMutation(element: ColumnarElement): Mutation | Inapplicable[] {
  if (element.subkind === "enum" || element.subkind === "boolean") {
    return mutationOf("freeze", element, {
      table: element.table,
      event: "BEFORE UPDATE",
      body: (id) => freezeBody(element.column, id),
    });
  }
  if (element.subkind === "numeric") {
    // The design's `stale`: a counter or timestamp pinned to its previous
    // value. The mechanism is freeze's; the name is kept separate because what
    // it attacks, and what a report should say about it, are different.
    return mutationOf("stale", element, {
      table: element.table,
      event: "BEFORE UPDATE",
      body: (id) => freezeBody(element.column, id),
    });
  }
  if (element.subkind === "nullable_fk") {
    const c = quoteIdent(element.column);
    // A key that is already null cannot be orphaned: no fire, nothing changed.
    return mutationOf("orphan", element, {
      table: element.table,
      event: "BEFORE INSERT",
      body: (id) =>
        `  IF NEW.${c} IS NOT NULL THEN\n    ${firedSql(id)}\n    NEW.${c} := NULL;\n  END IF;\n  RETURN NEW;`,
    });
  }
  return [
    {
      element: element.id,
      operator: "divert",
      reason: `no operator attacks a ${element.subkind} element: an array member has no next declared value to rotate to`,
    },
  ];
}

/**
 * `drop` suppresses the child insert that carries the edge, and only that one.
 *
 * Suppressing every insert into the child table would break rows that have
 * nothing to do with this element, and a kill would then say nothing about the
 * transition under test. The `IS NOT NULL` guard keeps the blast radius at the
 * edge the element names — and is also the only path on which it fires.
 */
function relationalMutation(element: RelationalElement): Mutation {
  const child = quoteIdent(element.childColumn);
  return mutationOf("drop", element, {
    table: element.childTable,
    event: "BEFORE INSERT",
    body: (id) =>
      `  IF NEW.${child} IS NOT NULL THEN\n    ${firedSql(id)}\n    RETURN NULL;\n  END IF;\n  RETURN NEW;`,
  });
}

export interface OperatorResult {
  readonly mutation: Mutation | null;
  readonly inapplicable: readonly Inapplicable[];
}

/**
 * One element in, at most one mutation out.
 *
 * A derived element is skipped on purpose: `fk_existence` is `cardinality !=
 * zero`, so mutating both would count one transition twice and measure the
 * schema's encoding freedom rather than the suite.
 */
export function operatorFor(element: Element): OperatorResult {
  if (element.derivedFrom !== null) {
    return {
      mutation: null,
      inapplicable: [
        {
          element: element.id,
          operator: element.kind === "relational" ? "drop" : "freeze",
          reason: `derived from ${element.derivedFrom} — mutating both would count one transition twice`,
        },
      ],
    };
  }
  if (element.kind === "columnar") {
    const result = columnarMutation(element);
    return Array.isArray(result)
      ? { mutation: null, inapplicable: result }
      : { mutation: result, inapplicable: [] };
  }
  if (element.kind === "relational") {
    return { mutation: relationalMutation(element), inapplicable: [] };
  }
  return {
    mutation: null,
    inapplicable: [
      {
        element: element.id,
        operator: "freeze",
        reason: `an invariant is a rule across columns, not a value to pin; ${element.subkind} needs an operator this experiment has not designed`,
      },
    ],
  };
}

/**
 * The second operator on an enum: rotate rather than pin.
 *
 * Kept apart from `operatorFor` because an element can carry two mutations and
 * they are independent findings — a suite may notice a value that stopped
 * moving and miss one that moved to the wrong place.
 */
export function divertFor(element: Element): Mutation | null {
  if (element.kind !== "columnar" || element.subkind !== "enum" || element.derivedFrom !== null) {
    return null;
  }
  if (element.values.length < 2) {
    return null;
  }
  return mutationOf("divert", element, {
    table: element.table,
    event: "BEFORE INSERT OR UPDATE",
    body: (id) => divertBody(element.column, element.values, id),
  });
}
