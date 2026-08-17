import { describe, expect, test } from "bun:test";
import { parsePrismaSchema } from "@qarth/schema";
import { buildAlphabet } from "#src/build.ts";
import { displayLineCount, groupForDisplay } from "#src/presentation.ts";

const SCHEMA = `
enum Trigger {
  CREATED
  SENT
  SIGNED
  OPENED
}

enum Only {
  SHA512
}

model Webhook {
  id       Int       @id
  enabled  Boolean
  algo     Only
  triggers Trigger[]
  ownerId  Int?
  owner    User?     @relation(fields: [ownerId], references: [id])
}

model User {
  id       Int       @id
  webhooks Webhook[]
}
`;

const alphabet = buildAlphabet(parsePrismaSchema(SCHEMA, "schema.prisma"));

describe("constants are excluded", () => {
  test("a single-valued enum yields no element", () => {
    // `Only` has one member. A symbol that cannot vary carries zero bits and is
    // not part of a state alphabet, however properly it was declared.
    expect(alphabet.columnar.map((e) => e.id)).not.toContain("col:Webhook.algo");
  });

  test("and the exclusion is recorded rather than silent", () => {
    const note = alphabet.notes.find((n) => n.text === "col:Webhook.algo");
    expect(note?.kind).toBe("observation");
    expect(note?.reason).toContain("single declared value");
  });
});

describe("derived elements", () => {
  test("fk_existence points at the cardinality it coarsens", () => {
    const existence = alphabet.relational.find((e) => e.subkind === "fk_existence");
    expect(existence?.derivedFrom).toBe("rel:User.id<-Webhook.ownerId:cardinality");
  });

  test("cardinality is not derived from anything", () => {
    const card = alphabet.relational.find((e) => e.subkind === "fk_cardinality");
    expect(card?.derivedFrom).toBeNull();
  });

  test("independent count excludes them", () => {
    const c = alphabet.census;
    // existence == (cardinality != zero), so it adds length and no information.
    expect(c.independentElements).toBe(c.totalElements - 1);
  });
});

describe("groupForDisplay", () => {
  const groups = groupForDisplay(alphabet);

  test("collapses set members to one line carrying every member", () => {
    // 4 elements from Trigger[] must read as one column with four values, not
    // as four separate things — count implies weight to a reader and a model.
    const webhook = groups.find((g) => g.table === "Webhook");
    const family = webhook?.lines.find((l) => l.id === "col:Webhook.triggers[*]");
    expect(family?.covers).toBe(4);
    expect(family?.values).toEqual(["CREATED", "OPENED", "SENT", "SIGNED"]);
  });

  test("display lines are fewer than elements once a set is present", () => {
    expect(displayLineCount(groups)).toBeLessThan(alphabet.census.totalElements);
  });

  test("the table's real element count survives the collapse", () => {
    const webhook = groups.find((g) => g.table === "Webhook");
    const real = alphabet.columnar.filter((e) => e.table === "Webhook").length;
    expect(webhook?.elements).toBe(real);
  });

  test("tables are ordered byte-wise, never by size", () => {
    // Ordering by element count would reintroduce exactly the salience the
    // collapse exists to remove.
    expect(groups.map((g) => g.table)).toEqual([...groups.map((g) => g.table)].sort());
  });
});
