import { describe, expect, test } from "bun:test";
import { collectPrismaNames, parsePrismaSchema } from "#src/prisma.ts";

const SCHEMA = `
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum DocumentStatus {
  DRAFT
  PENDING
  COMPLETED
}

model Document {
  id         String          @id @default(cuid())
  status     DocumentStatus  @default(DRAFT)
  archived   Boolean         @default(false)
  qty        Int
  deletedAt  DateTime?
  ownerId    Int
  owner      User            @relation(fields: [ownerId], references: [id])
  teamId     Int?
  team       Team?           @relation(fields: [teamId], references: [id])
  recipients Recipient[]
  @@unique([ownerId, status])
  @@map("documents")
}

model User {
  id        Int        @id
  email     String     @unique
  documents Document[]
}

model Team {
  id        Int        @id
  documents Document[]
}

model Recipient {
  id         Int      @id
  documentId Int
  document   Document @relation(fields: [documentId], references: [id])
}
`;

const facts = parsePrismaSchema(SCHEMA, "schema.prisma");

describe("parsePrismaSchema", () => {
  test("accounts for every line", () => {
    expect(facts.unparsed).toEqual([]);
  });

  test("applies @@map, so table names match what the catalog will report", () => {
    expect(facts.tables.map((t) => t.name)).toEqual(["Recipient", "Team", "User", "documents"]);
  });

  test("excludes relation-navigation fields, which are not columns", () => {
    // `owner`, `team`, `recipients`, `documents` are navigation. Counting them
    // would inflate the census by roughly a quarter.
    const documentCols = facts.columns.filter((c) => c.table === "documents").map((c) => c.name);
    expect(documentCols).toEqual([
      "archived",
      "deletedAt",
      "id",
      "ownerId",
      "qty",
      "status",
      "teamId",
    ]);
  });

  test("classifies scalar kinds", () => {
    const kind = (table: string, name: string): string | undefined =>
      facts.columns.find((c) => c.table === table && c.name === name)?.kind;
    expect(kind("documents", "status")).toBe("enum");
    expect(kind("documents", "archived")).toBe("boolean");
    expect(kind("documents", "qty")).toBe("numeric");
    expect(kind("documents", "deletedAt")).toBe("datetime");
    expect(kind("documents", "id")).toBe("string");
  });

  test("resolves foreign keys to the mapped target table", () => {
    const fk = facts.columns.find((c) => c.name === "documentId")?.foreignKey;
    expect(fk).toEqual({ table: "documents", column: "id" });
  });

  test("tracks nullability, which is what separates a nullable FK element", () => {
    const nullable = facts.columns.filter((c) => c.foreignKey !== null && c.nullable);
    expect(nullable.map((c) => c.name)).toEqual(["teamId"]);
  });

  test("keeps enum values in declaration order", () => {
    // Sorting them would destroy the ordering the enum itself declares.
    expect(facts.enums[0]?.values).toEqual(["DRAFT", "PENDING", "COMPLETED"]);
  });

  test("an enum value is its physical label — @map renames it, in both spellings", () => {
    // cal.com's BookingStatus stores `pending`, not `PENDING`. A value the
    // database never holds can never be matched: E3 round 03 found divert
    // silently inert on every such enum.
    const mapped = parsePrismaSchema(
      `enum BookingStatus {\n  PENDING  @map("pending")\n  ACCEPTED @map(name: "accepted")\n  REJECTED\n}\n`,
      "schema.prisma",
    );
    expect(mapped.enums[0]?.values).toEqual(["pending", "accepted", "REJECTED"]);
  });

  test("collects unique constraints from both @unique and @@unique", () => {
    expect(facts.constraints.map((c) => c.name).sort()).toEqual([
      "Document_ownerId_status_unique",
      "User_email_unique",
    ]);
  });

  test("sorts deterministically, independent of declaration order", () => {
    const reordered = parsePrismaSchema(
      SCHEMA.split("\n\n").reverse().join("\n\n"),
      "schema.prisma",
    );
    expect(reordered.columns.map((c) => `${c.table}.${c.name}`)).toEqual(
      facts.columns.map((c) => `${c.table}.${c.name}`),
    );
  });

  test("records a line it cannot account for rather than dropping it", () => {
    const odd = parsePrismaSchema("model A {\n  !!! nonsense\n}\n", "schema.prisma");
    expect(odd.unparsed).toHaveLength(1);
    expect(odd.unparsed[0]?.line).toBe(2);
  });
});

describe("split schemas", () => {
  const LINK = `model Link {
  id        String   @id
  userId    String
  user      User     @relation(fields: [userId], references: [id])
  status    LinkKind
}`;
  const USER = `model User {
  id    String @id
  links Link[]
}

enum LinkKind {
  ACTIVE
  ARCHIVED
}`;

  // dub declares 191 relations across 30 files; a per-file parse resolved 28.
  // documenso is one file and resolved 64 of 64, so the parser looked correct.
  test("a relation whose target lives in another file still resolves", () => {
    const perFile = parsePrismaSchema(LINK, "link.prisma");
    expect(perFile.columns.filter((c) => c.foreignKey !== null)).toHaveLength(0);

    const scope = {
      enumNames: new Set([
        ...collectPrismaNames(LINK).enumNames,
        ...collectPrismaNames(USER).enumNames,
      ]),
      modelNames: new Set([
        ...collectPrismaNames(LINK).modelNames,
        ...collectPrismaNames(USER).modelNames,
      ]),
    };
    const scoped = parsePrismaSchema(LINK, "link.prisma", scope);
    const fk = scoped.columns.filter((c) => c.foreignKey !== null);
    expect(fk).toHaveLength(1);
    expect(fk[0]?.name).toBe("userId");
  });

  test("an enum declared in another file is classified as an enum", () => {
    const perFile = parsePrismaSchema(LINK, "link.prisma");
    expect(perFile.columns.find((c) => c.name === "status")?.kind).not.toBe("enum");

    const scope = {
      enumNames: collectPrismaNames(USER).enumNames,
      modelNames: new Set([
        ...collectPrismaNames(LINK).modelNames,
        ...collectPrismaNames(USER).modelNames,
      ]),
    };
    expect(
      parsePrismaSchema(LINK, "link.prisma", scope).columns.find((c) => c.name === "status")?.kind,
    ).toBe("enum");
  });
});

describe("@map, in both spellings Prisma accepts", () => {
  const MAPPED = `
model FeedbackSourceFormbricksMapping {
  id               String  @id @default(cuid())
  feedbackSourceId String  @map(name: "feedback_source_id")
  workspaceId      String  @map("workspace_id")
  enabled          Boolean @default(false)
  workspace        Workspace @relation(fields: [workspaceId], references: [id])

  @@map(name: "feedback_source_formbricks_mapping")
}

model Workspace {
  id String @id
}
`;

  // formbricks writes @map(name: "x") 85 times and @map("x") never. Matching
  // only the second left every mapped column under its Prisma field name, and
  // E4's baseline asked the database for a column that does not exist.
  const facts = parsePrismaSchema(MAPPED, "schema/main.prisma");
  const columnsOf = (table: string): string[] =>
    facts.columns.filter((c) => c.table === table).map((c) => c.name);

  test("the table takes its @@map name in the name: form", () => {
    expect(facts.tables.map((t) => t.name)).toContain("feedback_source_formbricks_mapping");
  });

  test("both column spellings resolve to the physical name", () => {
    const columns = columnsOf("feedback_source_formbricks_mapping");
    expect(columns).toContain("feedback_source_id");
    expect(columns).toContain("workspace_id");
    expect(columns).not.toContain("feedbackSourceId");
  });

  test("the relation's foreign key is carried on the physical column", () => {
    const fk = facts.columns.find((c) => c.name === "workspace_id");
    expect(fk?.foreignKey).toEqual({ table: "Workspace", column: "id" });
  });
});
