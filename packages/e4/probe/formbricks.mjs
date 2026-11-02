import { randomBytes, randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.ts";
import { databaseUrl, ExpectedAbort, poolSize, tag } from "./harness.mjs";

export const PACKAGES = ["prisma", "@prisma/client", "@prisma/adapter-pg", "pg", "tsx"];

/**
 * formbricks' packages/database/src/prisma-adapter.ts for a URL with no Prisma
 * parameters: pool max 2 x CPUs + 1, connect timeout 5 s, idle 300 s. Its
 * parameter parsing, SSL translation and schema option are not reproduced.
 */
export function connect() {
  const adapter = new PrismaPg({
    connectionString: databaseUrl(),
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 300_000,
    max: poolSize(),
  });
  return new PrismaClient({ adapter });
}

export const disconnect = (db) => db.$disconnect();

const response = (surveyId, group, n) => ({ surveyId, singleUseId: tag(group, n) });

/** Random base64 does not compress, so this JSON is stored out of line and W11 can leave it unchanged. */
const largeQuestions = () =>
  Array.from({ length: 400 }, () => ({
    id: randomUUID(),
    headline: randomBytes(96).toString("base64"),
  }));

/** A setup row a W later modifies carries that W's tag; every other fixture row is untagged. */
export async function setup(db) {
  const organization = await db.organization.create({ data: { name: "e4 fixture" } });
  const workspace = await db.workspace.create({
    data: { name: `e4 fixture ${randomUUID()}`, organizationId: organization.id },
  });
  const survey = (name, extra = {}) => ({ name, workspaceId: workspace.id, ...extra });
  const a = await db.survey.create({ data: survey(tag("W2", 0)) });
  const b = await db.survey.create({ data: survey("e4 fixture B") });
  const toast = await db.survey.create({
    data: survey(tag("W11", 0), { questions: largeQuestions() }),
  });
  const del = await db.response.create({ data: response(a.id, "W3", 0) });
  const move = await db.response.create({ data: response(a.id, "W12", 0) });
  const batch = await db.response.create({ data: response(b.id, "W5", 2) });
  return {
    workspaceId: workspace.id,
    surveyA: a.id,
    surveyB: b.id,
    surveyToast: toast.id,
    responseDelete: del.id,
    responseMove: move.id,
    responseBatch: batch.id,
  };
}

const one = (fn) => async () => {
  await fn();
  return { calls: 1, rows: 1 };
};

export function operations(db, fx) {
  const toB = (group, n) => response(fx.surveyB, group, n);
  return [
    { id: "W1", run: one(() => db.response.create({ data: toB("W1", 0) })) },
    {
      id: "W2",
      run: one(() =>
        db.survey.update({ where: { id: fx.surveyA }, data: { status: "inProgress" } }),
      ),
    },
    { id: "W3", run: one(() => db.response.delete({ where: { id: fx.responseDelete } })) },
    {
      id: "W4",
      run: async () => {
        const children = [1, 2, 3].map((n) => ({ singleUseId: tag("W4", n) }));
        await db.survey.create({
          data: {
            name: tag("W4", 0),
            workspaceId: fx.workspaceId,
            responses: { create: children },
          },
        });
        return { calls: 1, rows: 4 };
      },
    },
    {
      id: "W5",
      run: async () => {
        await db.$transaction([
          db.response.create({ data: toB("W5", 0) }),
          db.response.create({ data: toB("W5", 1) }),
          db.response.update({
            where: { id: fx.responseBatch },
            data: { singleUseId: tag("W5", 3) },
          }),
        ]);
        return { calls: 1, rows: 3 };
      },
    },
    {
      id: "W6",
      run: async () => {
        await db.$transaction(async (tx) => {
          const s = await tx.survey.findUniqueOrThrow({ where: { id: fx.surveyB } });
          await tx.response.create({ data: response(s.id, "W6", 0) });
          await tx.response.create({ data: response(s.id, "W6", 1) });
        });
        return { calls: 1, rows: 2 };
      },
    },
    {
      id: "W7",
      run: async () => {
        const r = await db.response.create({ data: toB("W7", 0) });
        await db.response.create({ data: toB("W7", 1) });
        await db.response.update({ where: { id: r.id }, data: { singleUseId: tag("W7", 2) } });
        return { calls: 3, rows: 3 };
      },
    },
    {
      id: "W8",
      run: async () => {
        await db.response.createMany({ data: [0, 1, 2, 3].map((n) => toB("W8", n)) });
        return { calls: 1, rows: 4 };
      },
    },
    {
      id: "W10",
      run: async () => {
        await db.$transaction(async (tx) => {
          await tx.response.create({ data: toB("W10", 0) });
          throw new ExpectedAbort(1, 1);
        });
        return { calls: 1, rows: 1 };
      },
    },
    {
      id: "W11",
      run: one(() =>
        db.survey.update({ where: { id: fx.surveyToast }, data: { status: "paused" } }),
      ),
    },
    {
      id: "W12",
      run: one(() =>
        db.response.update({ where: { id: fx.responseMove }, data: { surveyId: fx.surveyB } }),
      ),
    },
  ];
}

export async function transaction(db, fx, group) {
  await db.$transaction(async (tx) => {
    const s = await tx.survey.findUniqueOrThrow({ where: { id: fx.surveyB } });
    const r = await tx.response.create({ data: response(s.id, group, 0) });
    await tx.response.create({ data: response(s.id, group, 1) });
    await tx.response.update({ where: { id: r.id }, data: { singleUseId: tag(group, 2) } });
  });
  return 3;
}

export async function bulk(db, fx, batch, rows) {
  for (let i = 0; i < rows; i += 100) {
    const n = Math.min(100, rows - i);
    await db.response.createMany({
      data: Array.from({ length: n }, (_, k) => response(fx.surveyB, `L${batch}`, i + k)),
    });
  }
  return rows;
}
