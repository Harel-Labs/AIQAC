import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as ts from "typescript";
import { byteCompare } from "@qarth/core";

/**
 * Program construction and decorator resolution for the TypeORM adapter.
 *
 * A grep cannot read this stack, and n8n is the proof. Its entities inherit from
 * mixins built by higher-order functions —
 * `WithTimestampsAndStringId = mixinStringId(WithTimestamps)` — so the `id`,
 * `createdAt` and `updatedAt` columns live in anonymous classes inside function
 * bodies. The type checker resolves them; a regex over the entity file sees
 * nothing at all.
 *
 * The same applies to custom column factories: n8n defines `JsonColumn` as a
 * function returning `Column({type: …})`, so the set of "column decorators" is
 * not enumerable by name in advance.
 */

const ENTITY_MARKER = "@Entity";

/**
 * Directories that hold fixtures rather than declarations.
 *
 * This is the library-versus-application boundary again, and n8n proved it the
 * hard way: it vendors the whole TypeORM repository at `packages/@n8n/typeorm`,
 * whose test suite contains **1107 files with `@Entity`** — none of which
 * declare anything about n8n. A content scan without this exclusion reported
 * 1059 tables for a repository with 61 entities.
 *
 * > An application declares a schema to model a domain. A library uses entities
 * > as fixtures for testing its own ORM.
 *
 * The same sentence that separates bun from a target, applied inside a repo.
 */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  // fixture trees
  "test",
  "tests",
  "__tests__",
  "spec",
  "specs",
  "fixtures",
  "__fixtures__",
  "sample",
  "samples",
  "example",
  "examples",
  "benchmark",
  "benchmarks",
]);

/** A vendored copy of the ORM itself declares no domain. */
const VENDORED_ORM_DIRS = new Set([
  "typeorm",
  "drizzle-orm",
  "sequelize",
  "mikro-orm",
  "prisma",
  "knex",
]);

const MAX_DEPTH = 8;

/** TypeORM's own column decorators. Custom factories are resolved separately. */
const BUILTIN_COLUMN_DECORATORS = new Set([
  "Column",
  "PrimaryColumn",
  "PrimaryGeneratedColumn",
  "CreateDateColumn",
  "UpdateDateColumn",
  "DeleteDateColumn",
  "VersionColumn",
  "ObjectIdColumn",
]);

const RELATION_DECORATORS = new Set(["ManyToOne", "OneToMany", "ManyToMany", "OneToOne"]);

export async function findEntityFiles(root: string, depth = 0): Promise<string[]> {
  if (depth > MAX_DEPTH) {
    return [];
  }
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !VENDORED_ORM_DIRS.has(entry.name)) {
        found.push(...(await findEntityFiles(path, depth + 1)));
      }
      continue;
    }
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) {
      continue;
    }
    try {
      const text = await readFile(path, "utf8");
      if (text.includes(ENTITY_MARKER)) {
        found.push(path);
      }
    } catch {
      /* unreadable file is not an entity file */
    }
  }
  return found.sort(byteCompare);
}

export function createProgram(files: readonly string[]): ts.Program {
  return ts.createProgram([...files], {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    experimentalDecorators: true,
    emitDecoratorMetadata: true,
    skipLibCheck: true,
    strict: false,
    noEmit: true,
    allowJs: false,
  });
}

export function decoratorName(decorator: ts.Decorator): string {
  const expression = ts.isCallExpression(decorator.expression)
    ? decorator.expression.expression
    : decorator.expression;
  return expression.getText().split(".").pop() ?? "";
}

export function decoratorArgs(decorator: ts.Decorator): readonly ts.Expression[] {
  return ts.isCallExpression(decorator.expression) ? decorator.expression.arguments : [];
}

/**
 * Is this decorator a column decorator?
 *
 * Built-in by name, or a locally declared function whose body returns a call to
 * one. The second case is what a name-list misses: `@JsonColumn()` is a column
 * and nothing about its identifier says so.
 */
export function isColumnDecorator(decorator: ts.Decorator, checker: ts.TypeChecker): boolean {
  const name = decoratorName(decorator);
  if (BUILTIN_COLUMN_DECORATORS.has(name)) {
    return true;
  }
  const expression = ts.isCallExpression(decorator.expression)
    ? decorator.expression.expression
    : decorator.expression;
  const symbol = checker.getSymbolAtLocation(expression);
  const declaration = symbol?.declarations?.[0];
  if (declaration === undefined || !ts.isFunctionDeclaration(declaration)) {
    return false;
  }
  return returnsColumnCall(declaration);
}

function returnsColumnCall(declaration: ts.FunctionDeclaration): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) {
      return;
    }
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      const returned = node.expression;
      if (ts.isCallExpression(returned)) {
        const callee = returned.expression.getText().split(".").pop() ?? "";
        if (BUILTIN_COLUMN_DECORATORS.has(callee)) {
          found = true;
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(declaration);
  return found;
}

export function isRelationDecorator(decorator: ts.Decorator): boolean {
  return RELATION_DECORATORS.has(decoratorName(decorator));
}

/** `@Entity()` / `@Entity('physical_name')` — the physical name when given. */
export function entityTableName(node: ts.ClassDeclaration): string | null {
  const decorators = ts.getDecorators(node) ?? [];
  for (const decorator of decorators) {
    if (decoratorName(decorator) !== "Entity") {
      continue;
    }
    const first = decoratorArgs(decorator)[0];
    if (first !== undefined && ts.isStringLiteral(first)) {
      return first.text;
    }
    return node.name?.text ?? null;
  }
  return null;
}

export function isEntityClass(node: ts.Node): node is ts.ClassDeclaration {
  if (!ts.isClassDeclaration(node) || node.name === undefined) {
    return false;
  }
  return (ts.getDecorators(node) ?? []).some((d) => decoratorName(d) === "Entity");
}
