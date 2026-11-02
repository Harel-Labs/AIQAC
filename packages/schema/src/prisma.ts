import { byteCompare } from "@qarth/core";
import { assemble, type FieldDraft, type RelationEdge } from "#src/assemble.ts";
import { type Constraint, type EnumDecl, type SchemaFacts, type Unparsed } from "#src/facts.ts";

/**
 * Prisma schema adapter — the parser half.
 *
 * Hand-written rather than delegating to @prisma/internals: the census must be
 * reproducible from a pinned commit years from now, and a version-coupled
 * dependency that reformats its own AST would silently change the number.
 *
 * Every line it cannot account for is recorded. "The schema has no CHECK
 * constraints" and "our parser cannot see CHECK constraints" must never look the
 * same in the output — and for Prisma the first is true by construction, since
 * the schema language cannot express them at all. They come from raw migration
 * SQL, handled in sql.ts.
 */

const BLOCK_OPEN = /^\s*(model|enum|view|type|datasource|generator)\s+(\w+)\s*\{/;
const BLOCK_CLOSE = /^\s*\}\s*$/;
const FIELD = /^\s*(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$/;
const BLOCK_ATTR = /^\s*@@(\w+)\s*\((.*)\)\s*$/;
const ENUM_VALUE = /^\s*(\w+)\s*(@.*)?$/;
/**
 * Prisma accepts both `@map("x")` and `@map(name: "x")`, and they mean the same
 * thing. Only the first was matched. formbricks writes the second 85 times and
 * the first never, so every mapped column kept its Prisma field name — and E4's
 * baseline query asked the database for `feedbackSourceId`, a column that does
 * not exist, on the first run that ever compared the two.
 *
 * The lookbehind keeps `@@map` out: a block attribute contains this one as a
 * substring.
 */
const MAP_ATTR = /(?<!@)@map\(\s*(?:name\s*:\s*)?"([^"]+)"\)/;
const MAP_BODY = /^\s*(?:name\s*:\s*)?"([^"]+)"\s*$/;
const RELATION_ATTR = /@relation\(([^)]*)\)/;
const LIST_ARG = /(\w+)\s*:\s*\[([^\]]*)\]/g;

function listArgs(attr: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of attr.matchAll(LIST_ARG)) {
    const key = m[1];
    const raw = m[2];
    if (key === undefined || raw === undefined) {
      continue;
    }
    out.set(
      key,
      raw
        .split(",")
        .map((s) => s.trim().replace(/^"|"$/g, ""))
        .filter((s) => s.length > 0),
    );
  }
  return out;
}

/** The model and enum names declared in a chunk of schema text. */
export interface PrismaNames {
  readonly enumNames: ReadonlySet<string>;
  readonly modelNames: ReadonlySet<string>;
}

/**
 * Names only, so a caller can union them across files before parsing any.
 *
 * Classifying a field needs to know whether its type is an enum or a model, and
 * either may be declared after its first use — or, in a split schema, in a
 * different file entirely.
 */
export function collectPrismaNames(text: string): PrismaNames {
  const enumNames = new Set<string>();
  const modelNames = new Set<string>();
  for (const line of text.split("\n")) {
    const open = BLOCK_OPEN.exec(line);
    const kind = open?.[1];
    const name = open?.[2];
    if (name === undefined) {
      continue;
    }
    if (kind === "enum") {
      enumNames.add(name);
    } else if (kind === "model" || kind === "view") {
      modelNames.add(name);
    }
  }
  return { enumNames, modelNames };
}

/**
 * Parse one schema.prisma. `source` is the repo-relative path, for provenance.
 *
 * `scope` is the union of names across every file of a split schema. Without it
 * a relation whose target model lives in another file is silently dropped — dub
 * declares 191 relations across 30 files and a per-file parse resolved 28, while
 * single-file documenso resolved 64 of 64 and looked like proof the parser
 * worked. Partial extraction is the failure mode `flat-alphabet` cannot see,
 * because a partial result is not flat.
 */
export function parsePrismaSchema(text: string, source: string, scope?: PrismaNames): SchemaFacts {
  const lines = text.split("\n");

  const local = collectPrismaNames(text);
  const enumNames = scope?.enumNames ?? local.enumNames;
  const modelNames = scope?.modelNames ?? local.modelNames;

  const tableAlias = new Map<string, string>();
  const columnAlias = new Map<string, string>();
  const drafts: FieldDraft[] = [];
  const edges: RelationEdge[] = [];
  const enums: EnumDecl[] = [];
  const constraints: Constraint[] = [];
  const unparsed: Unparsed[] = [];

  let block: { kind: string; name: string } | null = null;
  let enumValues: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    const line = raw.replace(/\/\/.*$/, "").trimEnd();
    if (line.trim().length === 0) {
      continue;
    }

    const open = BLOCK_OPEN.exec(line);
    if (open !== null && block === null) {
      block = { kind: open[1] ?? "", name: open[2] ?? "" };
      enumValues = [];
      continue;
    }

    if (BLOCK_CLOSE.test(line) && block !== null) {
      if (block.kind === "enum") {
        enums.push({ name: block.name, values: enumValues, source });
      }
      block = null;
      continue;
    }

    if (block === null || block.kind === "datasource" || block.kind === "generator") {
      continue;
    }

    if (block.kind === "enum") {
      const value = ENUM_VALUE.exec(line)?.[1];
      if (value === undefined) {
        unparsed.push({
          kind: "unreadable",
          source,
          line: i + 1,
          text: line.trim(),
          reason: "enum value",
        });
      } else {
        // Physical, like table and column names: `@map` renames the label the
        // database stores, and a value the database never holds cannot be
        // matched in a WAL image or a trigger.
        enumValues.push(MAP_ATTR.exec(line)?.[1] ?? value);
      }
      continue;
    }

    const blockAttr = BLOCK_ATTR.exec(line);
    if (blockAttr !== null) {
      const attrName = blockAttr[1] ?? "";
      const body = blockAttr[2] ?? "";
      if (attrName === "map") {
        tableAlias.set(block.name, MAP_BODY.exec(body)?.[1] ?? body.replace(/^"|"$/g, ""));
      } else if (attrName === "unique") {
        const cols = body
          .replace(/^\[|\].*$/g, "")
          .split(",")
          .map((s) => s.trim());
        constraints.push({
          name: `${block.name}_${cols.join("_")}_unique`,
          table: block.name,
          kind: "unique",
          expression: `UNIQUE (${cols.join(", ")})`,
          columns: [...cols].sort(byteCompare),
          source,
        });
      }
      continue;
    }

    const field = FIELD.exec(line);
    if (field === null) {
      unparsed.push({
        kind: "unreadable",
        source,
        line: i + 1,
        text: line.trim(),
        reason: "unrecognised field",
      });
      continue;
    }

    const name = field[1] ?? "";
    const type = field[2] ?? "";
    const attrs = field[5] ?? "";

    const mapped = MAP_ATTR.exec(attrs)?.[1];
    if (mapped !== undefined) {
      columnAlias.set(`${block.name}.${name}`, mapped);
    }

    const relation = RELATION_ATTR.exec(attrs)?.[1];
    if (relation !== undefined && modelNames.has(type)) {
      const args = listArgs(relation);
      const fields = args.get("fields") ?? [];
      const references = args.get("references") ?? [];
      if (fields.length > 0 && fields.length === references.length) {
        edges.push({ fromModel: block.name, toModel: type, fields, references });
      }
    }

    if (attrs.includes("@unique")) {
      constraints.push({
        name: `${block.name}_${name}_unique`,
        table: block.name,
        kind: "unique",
        expression: `UNIQUE (${name})`,
        columns: [name],
        source,
      });
    }

    drafts.push({
      model: block.name,
      field: name,
      type,
      isList: field[3] !== undefined,
      nullable: field[4] !== undefined,
      line: i + 1,
    });
  }

  return assemble({
    source,
    drafts,
    edges,
    enums,
    constraints,
    unparsed,
    enumNames,
    modelNames,
    tableAlias,
    columnAlias,
  });
}
