import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findEntityFiles } from "#src/typeorm-program.ts";
import { extractTypeOrm } from "#src/typeorm.ts";

const ENTITY = `
import { Column, Entity, ManyToOne, PrimaryColumn } from "typeorm";

function JsonColumn(options?: object) {
  return Column({ ...options, type: "json" });
}

class Base {
  @PrimaryColumn("varchar")
  id: string;
}

@Entity("documents")
export class DocumentEntity extends Base {
  @Column()
  active: boolean;

  @Column({ type: "text", nullable: true })
  note: string | null;

  @Column()
  status: "draft" | "pending" | "signed";

  @JsonColumn()
  payload: object;

  @ManyToOne(() => DocumentEntity)
  parent: DocumentEntity;
}
`;

async function fixture(source: string): Promise<{ root: string; files: string[] }> {
  const root = await mkdtemp(join(tmpdir(), "qarth-typeorm-"));
  await mkdir(join(root, "src"), { recursive: true });
  const file = join(root, "src", "document.entity.ts");
  await writeFile(file, source, "utf8");
  return { root, files: [file] };
}

describe("extractTypeOrm", () => {
  test("reads the physical table name from @Entity('…')", async () => {
    const { root, files } = await fixture(ENTITY);
    const { facts, entityCount } = extractTypeOrm(files, root);
    expect(entityCount).toBe(1);
    expect(facts.tables.map((t) => t.name)).toEqual(["documents"]);
  });

  test("classifies scalar kinds from the TypeScript type", async () => {
    const { root, files } = await fixture(ENTITY);
    const { facts } = extractTypeOrm(files, root);
    const kind = (name: string): string | undefined =>
      facts.columns.find((c) => c.name === name)?.kind;
    expect(kind("active")).toBe("boolean");
    expect(kind("note")).toBe("string");
    expect(kind("status")).toBe("enum");
  });

  test("treats a string-literal union as a declared value space", async () => {
    // A union is a value space a human wrote outside the handler, same as a
    // schema-level enum. It passes the membership rule on the same grounds.
    const { root, files } = await fixture(ENTITY);
    const { facts } = extractTypeOrm(files, root);
    expect(facts.enums.find((e) => e.name.endsWith("status"))?.values).toEqual([
      "draft",
      "pending",
      "signed",
    ]);
  });

  test("resolves a custom column factory a name-list would miss", async () => {
    // `@JsonColumn()` says nothing about being a column. It is one because its
    // declaration returns Column({…}), which only the checker can see.
    const { root, files } = await fixture(ENTITY);
    const { facts } = extractTypeOrm(files, root);
    expect(facts.columns.map((c) => c.name)).toContain("payload");
  });

  test("reaches a base-class column the class body does not contain", async () => {
    const { root, files } = await fixture(ENTITY);
    const { facts } = extractTypeOrm(files, root);
    expect(facts.columns.map((c) => c.name)).toContain("id");
  });

  test("records an unresolved relation rather than inventing an edge", async () => {
    const { root, files } = await fixture(ENTITY);
    const { facts } = extractTypeOrm(files, root);
    expect(facts.columns.find((c) => c.name === "parent")).toBeUndefined();
    expect(facts.unparsed.some((u) => u.reason.includes("relation"))).toBe(true);
  });

  test("nullability comes from the decorator and the type together", async () => {
    const { root, files } = await fixture(ENTITY);
    const { facts } = extractTypeOrm(files, root);
    expect(facts.columns.find((c) => c.name === "note")?.nullable).toBe(true);
    expect(facts.columns.find((c) => c.name === "active")?.nullable).toBe(false);
  });
});

describe("findEntityFiles", () => {
  test("skips fixture trees and vendored ORM copies", async () => {
    // n8n vendors the whole TypeORM repo; its test suite has 1107 files with
    // @Entity and none of them declare anything about n8n. Without this, a
    // 61-entity repository reported 1059 tables.
    const root = await mkdtemp(join(tmpdir(), "qarth-scan-"));
    for (const dir of ["src", join("packages", "typeorm", "src"), join("src", "__tests__")]) {
      await mkdir(join(root, dir), { recursive: true });
      await writeFile(join(root, dir, "e.ts"), "@Entity() class X {}", "utf8");
    }
    const found = await findEntityFiles(root);
    expect(found).toHaveLength(1);
    expect(found[0]?.endsWith(join("src", "e.ts"))).toBe(true);
  });
});
