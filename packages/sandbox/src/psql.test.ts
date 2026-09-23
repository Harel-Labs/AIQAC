import { describe, expect, test } from "bun:test";
import { psqlCommand } from "#src/psql.ts";

describe("which database psql is pointed at", () => {
  test("defaults to the one the entrypoint created, expanded inside the container", () => {
    const command = psqlCommand(null);
    expect(command).toContain('-d "${POSTGRES_DB:-$U}"');
    expect(command).toContain("-v ON_ERROR_STOP=1");
  });

  test("names a database the suite provisioned for itself", () => {
    expect(psqlCommand("formbricks-test")).toContain('-d "formbricks-test"');
    expect(psqlCommand("qarth_e3")).toContain('-d "qarth_e3"');
  });

  test("carries the same flags either way — one line, one set", () => {
    const flags = (command: string): string => command.replace(/-d "[^"]*"/, "-d X");
    expect(flags(psqlCommand("other"))).toBe(flags(psqlCommand(null)));
  });

  test("refuses a name the shell would read as anything but a name", () => {
    expect(() => psqlCommand('"; DROP DATABASE postgres; #')).toThrow(/identifier characters only/);
    expect(() => psqlCommand("$POSTGRES_DB")).toThrow();
    expect(() => psqlCommand("db name")).toThrow();
    expect(() => psqlCommand("")).toThrow();
    expect(() => psqlCommand("x".repeat(64))).toThrow();
  });
});
