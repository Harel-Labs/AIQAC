import { readFileSync } from "node:fs";
import { getDMMF } from "@prisma/internals";
import { beforeAll, describe, expect, test } from "vitest";
import { createPrismockWith } from "./prismock.mjs";

/**
 * Parity: the store arm must break a transition the way the Postgres arm does
 * (E3 round 04 §06). Every expectation below is an outcome already measured on
 * Postgres — `scripts/mutation-operator-smoke.ts` for freeze, divert and
 * orphan, and a probe through cal.com's own client for drop: a suppressed
 * insert makes `create` return null and `createMany` count only what landed.
 *
 * Copied into the target with the hook and run against the target's real
 * prismock, built from its real schema, by explicit path only — every measured
 * pass excludes this directory. Skipped unless the driver supplies the specs,
 * which it takes from the real mutation plan rather than from this file.
 */

const SPECS = process.env.QARTH_PARITY_SPECS ? JSON.parse(process.env.QARTH_PARITY_SPECS) : null;

describe.skipIf(SPECS === null)("store parity with Postgres", () => {
  let dmmf;
  beforeAll(async () => {
    dmmf = await getDMMF({ datamodel: readFileSync("packages/prisma/schema.prisma", "utf8") });
  });

  const open = (id) => {
    const records = [];
    const Client = createPrismockWith({ dmmf }, { id, spec: SPECS[id] }, (entry) =>
      records.push(entry),
    );
    return {
      db: new Client(),
      fires: () => records.filter((r) => r.kind === "fired").length,
      records,
    };
  };
  let serial = 0;
  const booking = (extra) => ({
    uid: `parity-${String((serial += 1))}`,
    title: "t",
    startTime: new Date(),
    endTime: new Date(),
    ...extra,
  });

  test("freeze: an update moving the status is accepted and the status does not move", async () => {
    const { db, fires } = open("freeze:col:Booking.status");
    const b = await db.booking.create({ data: booking({ status: "ACCEPTED" }) });
    await db.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
    expect((await db.booking.findFirst({ where: { id: b.id } })).status).toBe("ACCEPTED");
    expect(fires()).toBe(1);
    await db.booking.update({ where: { id: b.id }, data: { title: "other" } });
    await db.booking.update({ where: { id: b.id }, data: { status: "ACCEPTED" } });
    expect(fires()).toBe(1);
  });

  test("divert: a legal value lands on the next declared one; an untouched column is left alone", async () => {
    const { db, fires } = open("divert:col:Booking.status");
    const b = await db.booking.create({ data: booking({ status: "PENDING" }) });
    expect(b.status).toBe("AWAITING_HOST");
    await db.booking.update({ where: { id: b.id }, data: { title: "other" } });
    expect((await db.booking.findFirst({ where: { id: b.id } })).status).toBe("AWAITING_HOST");
    await db.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
    expect((await db.booking.findFirst({ where: { id: b.id } })).status).toBe("ACCEPTED");
    expect(fires()).toBe(2);
  });

  test("orphan: the key is nulled whether written as a scalar or as connect", async () => {
    const { db, fires } = open("orphan:col:Booking.userId");
    const user = await db.user.create({ data: { email: "parity@qarth.dev" } });
    const scalar = await db.booking.create({ data: booking({ userId: user.id }) });
    const connected = await db.booking.create({
      data: booking({ user: { connect: { id: user.id } } }),
    });
    expect(scalar.userId ?? null).toBeNull();
    expect((await db.booking.findFirst({ where: { id: connected.id } })).userId ?? null).toBeNull();
    expect(fires()).toBe(2);
    await db.booking.create({ data: booking({ userId: null }) });
    expect(fires()).toBe(2);
  });

  test("drop: the insert carrying the edge returns null and is not stored, as on Postgres", async () => {
    const { db, fires } = open("drop:rel:Booking.id<-Attendee.bookingId:cardinality");
    const b = await db.booking.create({ data: booking({}) });
    const attendee = { email: "a@qarth.dev", name: "a", timeZone: "UTC" };
    expect(await db.attendee.create({ data: { ...attendee, bookingId: b.id } })).toBeNull();
    expect(
      await db.attendee.createMany({ data: [{ ...attendee, bookingId: b.id }, attendee] }),
    ).toEqual({ count: 1 });
    expect(await db.attendee.count()).toBe(1);
    expect(fires()).toBe(2);
  });

  test("after reset(), writes are still observed and the operator still applies", async () => {
    // cal.com resets the store before every test. prismock's reset() replaces
    // the data but its getData() keeps returning the first, emptied store — a
    // diff read through it sees no write at all. Measured: round 04's first
    // clean pass, 48 stores built, zero writes recorded.
    const { db, fires, records } = open("freeze:col:Booking.status");
    db.reset();
    const event = { span: "body", testId: "parity-reset", file: null };
    globalThis.__qarthOnSpan?.({ ...event, kind: "begin" });
    const b = await db.booking.create({ data: booking({ status: "ACCEPTED" }) });
    await db.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
    globalThis.__qarthOnSpan?.({ ...event, kind: "end" });
    expect((await db.booking.findFirst({ where: { id: b.id } })).status).toBe("ACCEPTED");
    expect(fires()).toBe(1);
    expect(records.some((r) => r.kind === "write" && r.table === "Booking")).toBe(true);
  });

  test("a nested create of the mutated model is recorded as not interceptable", async () => {
    const { db, records } = open("drop:rel:Booking.id<-Attendee.bookingId:cardinality");
    const event = { span: "body", testId: "parity", file: null };
    globalThis.__qarthOnSpan?.({ ...event, kind: "begin" });
    await db.booking.create({
      data: booking({
        attendees: { create: [{ email: "n@qarth.dev", name: "n", timeZone: "UTC" }] },
      }),
    });
    globalThis.__qarthOnSpan?.({ ...event, kind: "end" });
    expect(await db.attendee.count()).toBe(1);
    expect(records.some((r) => r.kind === "notInterceptable" && r.table === "Attendee")).toBe(true);
  });
});
