import { describe, expect, test } from "bun:test";
import { checkIdentity, type DeclaredColumn } from "#src/identity.ts";
import type { CatalogTable } from "#src/catalog.ts";

function table(name: string, columns: readonly string[]): CatalogTable {
  return { table: name, columns: [...columns], primaryKey: ["id"], replicaIdentity: "d" };
}

const declared: readonly DeclaredColumn[] = [
  { table: "User", column: "id" },
  { table: "User", column: "email" },
  { table: "Post", column: "id" },
];
const user = table("User", ["id", "email"]);
const post = table("Post", ["id", "title"]);

describe("checkIdentity — the planted-rename control", () => {
  test("a catalog that holds every declared column passes, extras allowed", () => {
    expect(checkIdentity(declared, [user, post])).toEqual([]);
  });

  test("renaming one column in the catalog fails and names it", () => {
    // A rename keeps every count the same, which is the whole point.
    const problems = checkIdentity(declared, [table("User", ["id", "email_address"]), post]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("User.email");
  });

  test("a missing table reports each of its declared columns", () => {
    const problems = checkIdentity(declared, [user]);
    expect(problems[0]).toContain("Post.id");
  });

  test("every missing name is listed, sorted, not just a count", () => {
    const problems = checkIdentity(declared, []);
    expect(problems[0]).toContain("Post.id, User.email, User.id");
    expect(problems[0]).toContain("3 declared");
  });
});

describe("checkIdentity — formbricks regression", () => {
  // The exact eleven names are not in tracked files (e4-review-02 gives only
  // "3 columnar + 4 relational edges"). One is: the Prisma field name
  // feedbackSourceId stood in for the physical column feedback_source_id.
  test("a Prisma field name declared where the catalog has the mapped column fails", () => {
    const problems = checkIdentity(
      [{ table: "Response", column: "feedbackSourceId" }],
      [table("Response", ["id", "feedback_source_id"])],
    );
    expect(problems[0]).toContain("Response.feedbackSourceId");
  });

  test("the mapped physical name passes", () => {
    expect(
      checkIdentity(
        [{ table: "Response", column: "feedback_source_id" }],
        [table("Response", ["id", "feedback_source_id"])],
      ),
    ).toEqual([]);
  });
});
