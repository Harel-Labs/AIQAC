import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
import kyselyExtension from "prisma-extension-kysely";
import { databaseUrl, ExpectedAbort, tag, Unsupported } from "./harness.mjs";

export const PACKAGES = ["prisma", "@prisma/client", "kysely", "prisma-extension-kysely"];

/**
 * documenso's packages/prisma/index.ts, reproduced: the client's transaction
 * options, and `kyselyPrisma` as an extension of that same client. Read
 * replicas and the logging client are not reproduced (E4 protocol §01).
 */
export function connect() {
  const prisma = new PrismaClient({
    datasourceUrl: databaseUrl(),
    transactionOptions: { maxWait: 5000, timeout: 10000 },
  });
  return prisma.$extends(
    kyselyExtension({
      kysely: (driver) =>
        new Kysely({
          dialect: {
            createAdapter: () => new PostgresAdapter(),
            createDriver: () => driver,
            createIntrospector: (db) => new PostgresIntrospector(db),
            createQueryCompiler: () => new PostgresQueryCompiler(),
          },
        }),
    }),
  );
}

export const disconnect = (db) => db.$disconnect();

const id = (prefix) => `${prefix}_${randomUUID().replaceAll("-", "")}`;
const recipientFields = (name) => ({
  name,
  email: `${randomUUID()}@e4.invalid`,
  token: randomUUID(),
});
const recipient = (envelopeId, name) => ({ envelopeId, ...recipientFields(name) });

function envelope(fx, title, extra = {}) {
  return {
    id: id("env"),
    secondaryId: id("sec"),
    type: "DOCUMENT",
    title,
    source: "DOCUMENT",
    signatureLevel: "SES",
    internalVersion: 1,
    user: { connect: { id: fx.userId } },
    team: { connect: { id: fx.teamId } },
    documentMeta: { create: {} },
    ...extra,
  };
}

/** A setup row a W later modifies carries that W's tag; every other fixture row is untagged. */
export async function setup(db) {
  const user = await db.user.create({ data: { email: `${randomUUID()}@e4.invalid` } });
  const organisation = await db.organisation.create({
    data: {
      id: id("org"),
      type: "ORGANISATION",
      name: "e4 fixture",
      url: id("org"),
      owner: { connect: { id: user.id } },
      organisationClaim: {
        create: {
          id: id("claim"),
          teamCount: 1,
          memberCount: 1,
          envelopeItemCount: 1,
          recipientCount: 1,
          flags: {},
          documentRateLimits: [],
          emailRateLimits: [],
          apiRateLimits: [],
        },
      },
      organisationGlobalSettings: { create: { id: id("ogs"), emailDocumentSettings: {} } },
      organisationAuthenticationPortal: { create: { id: id("oap") } },
    },
  });
  const team = await db.team.create({
    data: {
      name: "e4 fixture",
      url: id("team"),
      organisation: { connect: { id: organisation.id } },
      teamGlobalSettings: { create: { id: id("tgs") } },
    },
  });
  const fx = { userId: user.id, teamId: team.id };
  const a = await db.envelope.create({ data: envelope(fx, tag("W2", 0)) });
  const b = await db.envelope.create({ data: envelope(fx, "e4 fixture B") });
  const del = await db.recipient.create({ data: recipient(a.id, tag("W3", 0)) });
  const move = await db.recipient.create({ data: recipient(a.id, tag("W12", 0)) });
  const batch = await db.recipient.create({ data: recipient(b.id, tag("W5", 2)) });
  // Random base64 does not compress, so this is stored out of line and W11 can leave it unchanged.
  const data = await db.documentData.create({
    data: {
      type: "BYTES_64",
      data: `${tag("W11", 0)} ${randomBytes(48_000).toString("base64")}`,
      initialData: randomBytes(48_000).toString("base64"),
    },
  });
  return {
    ...fx,
    envelopeA: a.id,
    envelopeB: b.id,
    recipientDelete: del.id,
    recipientMove: move.id,
    recipientBatch: batch.id,
    documentData: data.id,
  };
}

const one = (fn) => async () => {
  await fn();
  return { calls: 1, rows: 1 };
};

export function operations(db, fx) {
  const toB = (group, n) => recipient(fx.envelopeB, tag(group, n));
  return [
    { id: "W1", run: one(() => db.recipient.create({ data: toB("W1", 0) })) },
    {
      id: "W2",
      run: one(() =>
        db.envelope.update({ where: { id: fx.envelopeA }, data: { status: "PENDING" } }),
      ),
    },
    { id: "W3", run: one(() => db.recipient.delete({ where: { id: fx.recipientDelete } })) },
    {
      id: "W4",
      run: async () => {
        const children = [2, 3, 4].map((n) => recipientFields(tag("W4", n)));
        await db.envelope.create({
          data: envelope(fx, tag("W4", 0), {
            documentMeta: { create: { subject: tag("W4", 1) } },
            recipients: { create: children },
          }),
        });
        return { calls: 1, rows: 5 };
      },
    },
    {
      id: "W5",
      run: async () => {
        await db.$transaction([
          db.recipient.create({ data: toB("W5", 0) }),
          db.recipient.create({ data: toB("W5", 1) }),
          db.recipient.update({ where: { id: fx.recipientBatch }, data: { name: tag("W5", 3) } }),
        ]);
        return { calls: 1, rows: 3 };
      },
    },
    {
      id: "W6",
      run: async () => {
        await db.$transaction(async (tx) => {
          const e = await tx.envelope.findUniqueOrThrow({ where: { id: fx.envelopeB } });
          await tx.recipient.create({ data: recipient(e.id, tag("W6", 0)) });
          await tx.recipient.create({ data: recipient(e.id, tag("W6", 1)) });
        });
        return { calls: 1, rows: 2 };
      },
    },
    {
      id: "W7",
      run: async () => {
        const r = await db.recipient.create({ data: toB("W7", 0) });
        await db.recipient.create({ data: toB("W7", 1) });
        await db.recipient.update({ where: { id: r.id }, data: { name: tag("W7", 2) } });
        return { calls: 3, rows: 3 };
      },
    },
    {
      id: "W8",
      run: async () => {
        await db.recipient.createMany({ data: [0, 1, 2, 3].map((n) => toB("W8", n)) });
        return { calls: 1, rows: 4 };
      },
    },
    {
      id: "W9a",
      run: async () => {
        if (db.$kysely === undefined) {
          throw new Unsupported("the extended client has no $kysely");
        }
        await db.$kysely.insertInto("Recipient").values(toB("W9a", 0)).execute();
        return { calls: 1, rows: 1 };
      },
    },
    {
      id: "W9b",
      run: async () => {
        await db.$transaction(async (tx) => {
          if (tx.$kysely === undefined) {
            throw new Unsupported("no $kysely on the interactive transaction client");
          }
          await tx.$kysely.insertInto("Recipient").values(toB("W9b", 0)).execute();
          await tx.recipient.create({ data: toB("W9b", 1) });
        });
        return { calls: 1, rows: 2 };
      },
    },
    {
      id: "W10",
      run: async () => {
        await db.$transaction(async (tx) => {
          await tx.recipient.create({ data: toB("W10", 0) });
          throw new ExpectedAbort(1, 1);
        });
        return { calls: 1, rows: 1 };
      },
    },
    {
      id: "W11",
      run: one(() =>
        db.documentData.update({ where: { id: fx.documentData }, data: { type: "S3_PATH" } }),
      ),
    },
    {
      id: "W12",
      run: one(() =>
        db.recipient.update({
          where: { id: fx.recipientMove },
          data: { envelopeId: fx.envelopeB },
        }),
      ),
    },
  ];
}

export async function transaction(db, fx, group) {
  await db.$transaction(async (tx) => {
    const e = await tx.envelope.findUniqueOrThrow({ where: { id: fx.envelopeB } });
    const r = await tx.recipient.create({ data: recipient(e.id, tag(group, 0)) });
    await tx.recipient.create({ data: recipient(e.id, tag(group, 1)) });
    await tx.recipient.update({ where: { id: r.id }, data: { name: tag(group, 2) } });
  });
  return 3;
}

export async function bulk(db, fx, batch, rows) {
  for (let i = 0; i < rows; i += 100) {
    const n = Math.min(100, rows - i);
    await db.recipient.createMany({
      data: Array.from({ length: n }, (_, k) => recipient(fx.envelopeB, tag(`L${batch}`, i + k))),
    });
  }
  return rows;
}
