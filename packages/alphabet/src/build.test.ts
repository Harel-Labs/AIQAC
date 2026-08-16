import { describe, expect, test } from "bun:test";
import { parsePrismaSchema, replayMigrations, withMigrationConstraints } from "@qarth/schema";
import { buildAlphabet } from "#src/build.ts";

const SCHEMA = `
enum Status {
  DRAFT
  PAID
}

model Cart {
  id       Int        @id
  status   Status
  locked   Boolean
  qty      Int
  ownerId  Int?
  owner    User?      @relation(fields: [ownerId], references: [id])
  items    CartItem[]
}

model CartItem {
  id     Int  @id
  cartId Int
  cart   Cart @relation(fields: [cartId], references: [id])
}

model User {
  id    Int    @id
  carts Cart[]
}
`;

const facts = parsePrismaSchema(SCHEMA, "schema.prisma");
const alphabet = buildAlphabet(facts);

describe("membership", () => {
  test("enum, boolean and nullable FK columns enter", () => {
    expect(alphabet.columnar.map((e) => e.id).sort()).toEqual([
      "col:Cart.locked",
      "col:Cart.ownerId",
      "col:Cart.status",
    ]);
  });

  test("an enum carries its declared values, in declaration order", () => {
    const status = alphabet.columnar.find((e) => e.id === "col:Cart.status");
    expect(status?.values).toEqual(["DRAFT", "PAID"]);
  });

  test("a numeric without a declared boundary does NOT enter", () => {
    // There is no abstract domain without a declared threshold, and inventing
    // buckets would be the model choosing the abstraction.
    expect(alphabet.columnar.find((e) => e.id === "col:Cart.qty")).toBeUndefined();
    // Six numeric columns exist (three `id`, `qty`, `cartId`, `ownerId`) and
    // none of them enter, because nothing declared a boundary for any.
    expect(alphabet.census.numericColumns).toBe(6);
    expect(alphabet.census.numericWithDeclaredThreshold).toBe(0);
  });

  test("a numeric WITH a CHECK boundary enters, tagged as declared", () => {
    const withCheck = withMigrationConstraints(
      facts,
      replayMigrations([
        {
          path: "migrations/0001_a/migration.sql",
          text: `ALTER TABLE "Cart" ADD CONSTRAINT "qty_nonneg" CHECK ("qty" >= 0);`,
        },
      ]),
      1,
    );
    const built = buildAlphabet(withCheck);
    const qty = built.columnar.find((e) => e.id === "col:Cart.qty");
    expect(qty?.subkind).toBe("numeric");
    expect(qty?.thresholdProvenance).toBe("check-constraint");
    expect(qty?.thresholdRef).toContain("qty");
  });
});

describe("relational elements", () => {
  test("are parent-side, and come in existence + cardinality pairs", () => {
    // "Does this cart have items" is count(cart_items WHERE cart_id = X) > 0 —
    // a row, not a flag. A column-only alphabet misses most of the real machine.
    expect(alphabet.relational.map((e) => e.id)).toEqual([
      "rel:Cart.id<-CartItem.cartId:cardinality",
      "rel:Cart.id<-CartItem.cartId:existence",
      "rel:User.id<-Cart.ownerId:cardinality",
      "rel:User.id<-Cart.ownerId:existence",
    ]);
  });

  test("cardinality buckets are zero | one | many", () => {
    const card = alphabet.relational.find((e) => e.subkind === "fk_cardinality");
    expect(card?.values).toEqual(["zero", "one", "many"]);
  });
});

describe("invariant elements", () => {
  const xor = `("templateId" IS NULL AND "documentId" IS NOT NULL) OR ("templateId" IS NOT NULL AND "documentId" IS NULL)`;

  function invariantsFor(expression: string): ReturnType<typeof buildAlphabet>["invariant"] {
    return buildAlphabet(
      withMigrationConstraints(
        facts,
        replayMigrations([
          {
            path: "migrations/0001_a/migration.sql",
            text: `ALTER TABLE "Cart" ADD CONSTRAINT "c" CHECK (${expression});`,
          },
        ]),
        1,
      ),
    ).invariant;
  }

  test("an exclusive-arc CHECK is recognised as such", () => {
    const [element] = invariantsFor(xor);
    expect(element?.subkind).toBe("check_xor");
    expect(element?.values).toEqual(["holds", "violated", "unknown"]);
    expect(element?.columns).toEqual(["documentId", "templateId"]);
  });

  test("any other CHECK still enters, as a generic expression", () => {
    const [element] = invariantsFor(`"qty" >= 0`);
    expect(element?.subkind).toBe("check_expr");
  });

  test("unique constraints are not invariant elements", () => {
    expect(buildAlphabet(facts).invariant).toEqual([]);
  });
});

describe("census", () => {
  test("counts scalar columns, not relation-navigation fields", () => {
    expect(alphabet.census.columns).toBe(8);
    expect(alphabet.census.tables).toBe(3);
  });

  test("the surviving ratio is basis points, because bodies carry no floats", () => {
    // 3 of 8 = 37.5% = 3750bp. A float here renders differently across engines
    // and byte-identity dies with it.
    expect(alphabet.census.survivingColumnRatio).toBe(3750);
    expect(Number.isInteger(alphabet.census.survivingColumnRatio)).toBe(true);
  });

  test("separates CHECK constraints from CHECK constraints that are thresholds", () => {
    // On the first real repo these were 2 and 0 — the named failure mode.
    expect(alphabet.census.checkConstraints).toBe(0);
    expect(alphabet.census.checkConstraintsThatAreThresholds).toBe(0);
  });
});
