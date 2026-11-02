/**
 * The round-03 mutation operators, applied to the `data` a test's code hands an
 * in-memory Prisma store (E3 round 04).
 *
 * Each operator is defined by the outcome the Postgres trigger produces, so the
 * two arms break the same thing: freeze leaves the stored value where it was,
 * divert lands it on the next declared value, orphan nulls a foreign key the
 * schema allows to be null, drop makes the insert carrying the edge not happen.
 * And each reports firing only on the path where it changes something.
 *
 * Pure, and importing nothing: it is copied into the target with the rest of
 * the hook, and the glue in `prismock.mjs` does the I/O.
 */

export interface DmmfField {
  readonly name: string;
  readonly dbName?: string | null;
  readonly kind: string;
  readonly type: string;
  readonly relationFromFields?: readonly string[];
}

export interface DmmfModel {
  readonly name: string;
  readonly dbName?: string | null;
  readonly fields: readonly DmmfField[];
}

export interface DmmfEnum {
  readonly name: string;
  readonly values: readonly { readonly name: string; readonly dbName?: string | null }[];
}

export interface DmmfLike {
  readonly datamodel: {
    readonly models: readonly DmmfModel[];
    readonly enums: readonly DmmfEnum[];
  };
}

export interface StoreSpec {
  readonly operator: "freeze" | "stale" | "divert" | "orphan" | "drop";
  /** Physical, as the alphabet holds it. */
  readonly table: string;
  readonly column: string;
  readonly values: readonly string[];
}

/** The spec in the store's own spelling. */
export interface Resolved {
  /** The model's delegate on the client — `prisma.booking`. */
  readonly key: string;
  readonly field: string;
  /** The relation field carrying this foreign key, when there is one. */
  readonly relation: string | null;
  /** The declared values as the store holds them, same order as the spec. */
  readonly values: readonly string[];
}

/** prismock's `camelize`, reproduced: the store keys its delegates by it. */
export function delegateKey(modelName: string): string {
  return modelName
    .replace(/(?:^\w|[A-Z]|\b\w)/g, (word, index: number) =>
      index === 0 ? word.toLowerCase() : word.toUpperCase(),
    )
    .replace(/\s+/g, "");
}

const physicalOf = (named: { readonly name: string; readonly dbName?: string | null }): string =>
  named.dbName ?? named.name;

/**
 * Physical names to the store's. Null when the store has no such model or
 * field — the element is then not mutable in this arm, which is a fact to
 * record, not a reason to guess the nearest name.
 */
export function resolveSpec(spec: StoreSpec, dmmf: DmmfLike): Resolved | null {
  const model = dmmf.datamodel.models.find((m) => physicalOf(m) === spec.table);
  const field = model?.fields.find((f) => f.kind !== "object" && physicalOf(f) === spec.column);
  if (model === undefined || field === undefined) {
    return null;
  }
  const relation = model.fields.find(
    (f) => f.kind === "object" && (f.relationFromFields ?? []).includes(field.name),
  );
  const enumDecl =
    field.kind === "enum" ? dmmf.datamodel.enums.find((e) => e.name === field.type) : undefined;
  const values =
    enumDecl === undefined
      ? spec.values
      : spec.values.map(
          (label) => enumDecl.values.find((v) => physicalOf(v) === label)?.name ?? label,
        );
  return {
    key: delegateKey(model.name),
    field: field.name,
    relation: relation?.name ?? null,
    values,
  };
}

/** The reverse, for observation: what a store write means in the alphabet's names. */
export function physicalNames(dmmf: DmmfLike): {
  table: (key: string) => string | null;
  column: (key: string, field: string) => string | null;
} {
  const byKey = new Map(dmmf.datamodel.models.map((m) => [delegateKey(m.name), m]));
  return {
    table: (key) => {
      const model = byKey.get(key);
      return model === undefined ? null : physicalOf(model);
    },
    column: (key, fieldName) => {
      const field = byKey.get(key)?.fields.find((f) => f.name === fieldName);
      return field === undefined ? null : physicalOf(field);
    },
  };
}

export interface Outcome {
  readonly data: Record<string, unknown>;
  /** The operator changed what would have been stored. */
  readonly fired: boolean;
  /** drop: the write must not happen, and the call answers as Prisma does. */
  readonly suppress: boolean;
  /** A spelling of the edge the operator does not handle — recorded, never guessed. */
  readonly unhandled: string | null;
}

/** `{ set: v }` is the same write as `v`. */
function written(value: unknown): unknown {
  return typeof value === "object" && value !== null && "set" in value
    ? (value as { set: unknown }).set
    : value;
}

function nested(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

const unchanged = (data: Record<string, unknown>, unhandled: string | null = null): Outcome => ({
  data,
  fired: false,
  suppress: false,
  unhandled,
});

/**
 * One write's data, before the store sees it.
 *
 * `current` is the row as stored before an update — freeze and divert compare
 * against it, because an update that writes the value already there is not an
 * attack on the transition.
 */
export function applyToData(
  spec: StoreSpec,
  r: Resolved,
  kind: "create" | "update",
  data: Record<string, unknown>,
  current: Record<string, unknown> | null,
): Outcome {
  const has = Object.prototype.hasOwnProperty.call(data, r.field);
  const next = written(data[r.field]);

  if (spec.operator === "freeze" || spec.operator === "stale") {
    if (kind !== "update" || !has || current === null || next === current[r.field]) {
      return unchanged(data);
    }
    const rest = { ...data };
    delete rest[r.field];
    return { data: rest, fired: true, suppress: false, unhandled: null };
  }

  if (spec.operator === "divert") {
    const at = typeof next === "string" ? r.values.indexOf(next) : -1;
    if (!has || at < 0 || (kind === "update" && (current === null || next === current[r.field]))) {
      return unchanged(data);
    }
    const rotated = r.values[(at + 1) % r.values.length] ?? next;
    const value = nested(data[r.field]) === null ? rotated : { set: rotated };
    return { data: { ...data, [r.field]: value }, fired: true, suppress: false, unhandled: null };
  }

  // orphan and drop act on inserts carrying the edge, in either spelling.
  if (kind !== "create") {
    return unchanged(data);
  }
  const link = r.relation === null ? null : nested(data[r.relation]);
  const scalarEdge = has && next !== null && next !== undefined;
  const connectEdge = link !== null && "connect" in link;
  if (link !== null && !connectEdge) {
    // connectOrCreate / create: the parent is written too, and the edge sits
    // inside a nested write this arm cannot split from it.
    return unchanged(data, "connectOrCreate" in link ? "connectOrCreate" : "nested create");
  }
  if (!scalarEdge && !connectEdge) {
    return unchanged(data);
  }
  if (spec.operator === "drop") {
    return { data, fired: true, suppress: true, unhandled: null };
  }
  const rest = { ...data };
  if (connectEdge && r.relation !== null) {
    delete rest[r.relation];
  }
  if (scalarEdge) {
    rest[r.field] = null;
  }
  return { data: rest, fired: true, suppress: false, unhandled: null };
}
