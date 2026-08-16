import * as ts from "typescript";
import { byteCompare, toRepoRelative } from "@qarth/core";
import {
  emptyFacts,
  type Column,
  type EnumDecl,
  type ScalarKind,
  type SchemaFacts,
  type Fidelity,
  type Table,
  type Unparsed,
} from "#src/facts.ts";
import {
  createProgram,
  decoratorArgs,
  decoratorName,
  entityTableName,
  isColumnDecorator,
  isEntityClass,
  isRelationDecorator,
} from "#src/typeorm-program.ts";

/**
 * TypeORM adapter.
 *
 * Recovers the LOGICAL schema — what entities and fields were declared. It does
 * not and cannot recover the physical one: n8n interpolates `${tablePrefix}`
 * into its migration SQL 532 times, and that value arrives from the environment
 * at deploy time. The catalog is what resolves that, and until it does, tables
 * here carry their declared names.
 */

function scalarKindOf(type: ts.Type, checker: ts.TypeChecker): ScalarKind {
  const flags = type.getFlags();
  if (flags & ts.TypeFlags.EnumLike) {
    return "enum";
  }
  if (flags & ts.TypeFlags.BooleanLike) {
    return "boolean";
  }
  if (flags & ts.TypeFlags.NumberLike) {
    return "numeric";
  }
  if (flags & ts.TypeFlags.StringLike) {
    return "string";
  }
  if (type.isUnion()) {
    // `'a' | 'b'` is a declared value space, same as an enum.
    const nullish = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
    const parts = type.types.filter((t) => (t.getFlags() & nullish) === 0);
    if (parts.length > 1 && parts.every((t) => t.isStringLiteral())) {
      return "enum";
    }
    for (const part of parts) {
      const kind = scalarKindOf(part, checker);
      if (kind !== "unknown") {
        return kind;
      }
    }
  }
  if (checker.typeToString(type) === "Date") {
    return "datetime";
  }
  return "unknown";
}

function unionMembers(type: ts.Type): string[] {
  if (!type.isUnion()) {
    return [];
  }
  return type.types
    .filter((t) => t.isStringLiteral())
    .map((t) => (t.isStringLiteral() ? t.value : ""))
    .filter((v) => v !== "");
}

function isNullableType(type: ts.Type): boolean {
  if (!type.isUnion()) {
    return false;
  }
  return type.types.some(
    (t) => (t.getFlags() & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0,
  );
}

/** `@Column({ nullable: true })` — the declaration's own claim. */
function nullableFromOptions(decorator: ts.Decorator): boolean | null {
  for (const argument of decoratorArgs(decorator)) {
    if (!ts.isObjectLiteralExpression(argument)) {
      continue;
    }
    for (const property of argument.properties) {
      if (!ts.isPropertyAssignment(property) || property.name.getText() !== "nullable") {
        continue;
      }
      const value = property.initializer.getText();
      return value === "true";
    }
  }
  return null;
}

interface ExtractContext {
  readonly checker: ts.TypeChecker;
  readonly repoRoot: string;
  readonly columns: Column[];
  readonly tables: Table[];
  readonly enums: EnumDecl[];
  readonly unparsed: Unparsed[];
}

function extractClass(node: ts.ClassDeclaration, context: ExtractContext): void {
  const table = entityTableName(node);
  const name = node.name;
  if (table === null || name === undefined) {
    return;
  }
  const source = toRepoRelative(context.repoRoot, node.getSourceFile().fileName);
  context.tables.push({ name: table, source });

  const symbol = context.checker.getSymbolAtLocation(name);
  if (symbol === undefined) {
    context.unparsed.push({
      kind: "unreadable",
      source,
      line: 0,
      text: table,
      reason: "entity class has no resolvable symbol",
    });
    return;
  }

  // The checker's property list, not the class body's. This is what reaches
  // through mixin base classes that a regex cannot see.
  const properties = context.checker.getPropertiesOfType(
    context.checker.getDeclaredTypeOfSymbol(symbol),
  );

  for (const property of properties) {
    const declaration = property.declarations?.[0];
    if (declaration === undefined || !ts.isPropertyDeclaration(declaration)) {
      continue;
    }
    const decorators = ts.getDecorators(declaration) ?? [];
    if (decorators.length === 0) {
      continue;
    }

    const line =
      declaration.getSourceFile().getLineAndCharacterOfPosition(declaration.getStart()).line + 1;
    const declSource = toRepoRelative(context.repoRoot, declaration.getSourceFile().fileName);

    if (decorators.some(isRelationDecorator)) {
      // Relations are recorded as unresolved for now: TypeORM's foreign-key
      // column is frequently implicit, and guessing at it would invent an
      // element. Better a visible gap than a fabricated edge.
      context.unparsed.push({
        kind: "unreadable",
        source: declSource,
        line,
        text: `${table}.${property.getName()}`,
        reason: `relation (${decorators.map(decoratorName).join(",")}) — FK column not resolved`,
      });
      continue;
    }

    const columnDecorator = decorators.find((d) => isColumnDecorator(d, context.checker));
    if (columnDecorator === undefined) {
      continue;
    }

    const type = context.checker.getTypeOfSymbolAtLocation(property, declaration);
    const kind = scalarKindOf(type, context.checker);
    const declaredNullable = nullableFromOptions(columnDecorator);
    const typeNullable = isNullableType(type);

    if (declaredNullable !== null && declaredNullable !== typeNullable) {
      // The declaration disagrees with itself. That is a finding about the
      // target, not about us, so it is recorded rather than silently resolved.
      context.unparsed.push({
        kind: "observation",
        source: declSource,
        line,
        text: `${table}.${property.getName()}`,
        reason: `nullability disagrees: decorator says ${String(declaredNullable)}, type says ${String(typeNullable)}`,
      });
    }

    const members = unionMembers(type);
    if (kind === "enum" && members.length > 0) {
      context.enums.push({
        name: `${table}.${property.getName()}`,
        values: members,
        source: declSource,
      });
    }

    context.columns.push({
      table,
      name: property.getName(),
      kind,
      rawType: context.checker.typeToString(type),
      enumRef: kind === "enum" && members.length > 0 ? `${table}.${property.getName()}` : null,
      nullable: declaredNullable ?? typeNullable,
      isList: false,
      foreignKey: null,
      source: declSource,
    });
  }
}

export function extractTypeOrm(
  files: readonly string[],
  repoRoot: string,
  fidelity: Fidelity = "full",
): { readonly facts: SchemaFacts; readonly entityCount: number } {
  const program = createProgram(files);
  const context: ExtractContext = {
    checker: program.getTypeChecker(),
    repoRoot,
    columns: [],
    tables: [],
    enums: [],
    unparsed: [],
  };

  let entityCount = 0;
  for (const file of files) {
    const sourceFile = program.getSourceFile(file);
    if (sourceFile === undefined) {
      context.unparsed.push({
        kind: "unreadable",
        source: toRepoRelative(repoRoot, file),
        line: 0,
        text: file,
        reason: "file could not be loaded into the program",
      });
      continue;
    }
    for (const statement of sourceFile.statements) {
      if (isEntityClass(statement)) {
        entityCount += 1;
        extractClass(statement, context);
      }
    }
  }

  const byTableName = (a: { table: string; name: string }, b: { table: string; name: string }) =>
    byteCompare(a.table, b.table) || byteCompare(a.name, b.name);

  return {
    entityCount,
    facts: {
      ...emptyFacts("typeorm", fidelity),
      tables: context.tables.sort((a, b) => byteCompare(a.name, b.name)),
      columns: context.columns.sort(byTableName),
      enums: context.enums.sort((a, b) => byteCompare(a.name, b.name)),
      unparsed: context.unparsed.sort((a, b) => byteCompare(a.source, b.source) || a.line - b.line),
    },
  };
}
