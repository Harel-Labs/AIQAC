import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createPrismock as realCreatePrismock } from "qarth-prismock-real";
import { applyToData, physicalNames, resolveSpec } from "./store-operators.ts";

/**
 * prismock, with one mutation applied inside it (E3 round 04).
 *
 * Our generated vitest config aliases the target's import of
 * `prismock/build/main/lib/client` to this file, and `qarth-prismock-real` to
 * the original — so no file of the target is edited (R8). Everything else the
 * target does with prismock is untouched.
 *
 * Two jobs:
 *   observe  — at every span boundary the runner announces, diff the store
 *              against the snapshot taken when the span opened, and record
 *              which tables and columns changed. This sees nested writes too.
 *   mutate   — when `QARTH_STORE_MUTATION` names one, wrap that model's write
 *              methods so the operator acts on the data before the store sees
 *              it. prismock's `generate()` reassigns every delegate method on
 *              construction *and* on every `reset()`, so the wrap is re-applied
 *              after each one.
 *
 * Records go to `QARTH_STORE_LOG` as JSON lines, keyed by the test the runner
 * says is current. The operators themselves are pure and live in
 * `store-operators.ts`; this file is only the glue.
 */

const LOG = process.env.QARTH_STORE_LOG;
const MUTATION = process.env.QARTH_STORE_MUTATION
  ? JSON.parse(process.env.QARTH_STORE_MUTATION)
  : null;

/** Where a record goes: the pass log by default; a parity test passes its own. */
function fileSink(entry) {
  if (LOG) {
    appendFileSync(LOG, `${JSON.stringify(entry)}\n`, "utf8");
  }
}

function stamp(entry) {
  const where = globalThis.__qarthSpan ?? {};
  return {
    testId: where.testId ?? null,
    span: where.span ?? null,
    file: where.file ?? null,
    ...entry,
  };
}

/** Every store constructed in this worker, with the test file that built it. */
const stores = (globalThis.__qarthStores ??= []);

/**
 * The module prismock's client builds its stores with, as Node's require cache
 * holds it — the same object the client calls through.
 */
const builder = createRequire(join(process.cwd(), "package.json"))(
  "prismock/build/main/lib/prismock",
);

/**
 * Run prismock's own generate() and keep the getData of the store it built.
 *
 * reset() builds a new store, but assigns its getData onto the old function
 * with Object.assign, which copies nothing — so the client's getData() goes on
 * returning the first, emptied store. The target keeps that behaviour; only
 * the shim reads through the getData that matches the live store.
 */
function generateKeepingData(run) {
  const original = builder.generateDelegates;
  let getData = null;
  builder.generateDelegates = (options) => {
    const built = original(options);
    getData = built.getData;
    return built;
  };
  try {
    run();
  } finally {
    builder.generateDelegates = original;
  }
  if (getData === null) {
    throw new Error(
      "qarth: prismock built its store without generateDelegates — the store arm cannot read it",
    );
  }
  return getData;
}

function rowsOf(store) {
  return JSON.parse(JSON.stringify(store.getData()));
}

/** Tables and columns that differ between two snapshots, in the alphabet's names. */
function diff(before, after, names) {
  const changes = [];
  for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    const a = before?.[key] ?? [];
    const b = after?.[key] ?? [];
    if (JSON.stringify(a) === JSON.stringify(b)) {
      continue;
    }
    const byId = (rows) => new Map(rows.map((row, i) => [row?.id ?? `#${i}`, row]));
    const old = byId(a);
    const columns = new Set();
    for (const [id, row] of byId(b)) {
      const prior = old.get(id);
      for (const [field, value] of Object.entries(row ?? {})) {
        if (
          prior === undefined
            ? value !== null && value !== undefined
            : JSON.stringify(prior[field]) !== JSON.stringify(value)
        ) {
          columns.add(names.column(key, field) ?? field);
        }
      }
    }
    changes.push({
      table: names.table(key) ?? key,
      model: key,
      columns: [...columns].sort(),
      rows: Math.abs(b.length - a.length) || 1,
    });
  }
  return changes;
}

/** The runner calls this at every span boundary. */
globalThis.__qarthOnSpan = (event) => {
  for (const store of stores) {
    if (store.file !== null && event.file !== null && store.file !== event.file) {
      continue;
    }
    if (event.kind === "begin") {
      store.snapshot = rowsOf(store);
      store.intercepted = 0;
    } else if (store.snapshot !== null) {
      for (const change of diff(store.snapshot, rowsOf(store), store.names)) {
        store.sink(
          stamp({ kind: "write", table: change.table, columns: change.columns, rows: change.rows }),
        );
        if (
          store.resolved !== null &&
          change.model === store.resolved.key &&
          store.intercepted === 0
        ) {
          // The mutated model changed in this span without passing through a
          // method we wrap: a nested write the operator could not act on.
          store.sink(
            stamp({ kind: "notInterceptable", mutation: store.mutation.id, table: change.table }),
          );
        }
      }
      store.snapshot = null;
    }
  }
};

function wrap(client, store) {
  const r = store.resolved;
  const spec = store.mutation.spec;
  const d = client[r.key];
  const original = {
    create: d.create,
    createMany: d.createMany,
    update: d.update,
    updateMany: d.updateMany,
    upsert: d.upsert,
  };

  const note = (outcome) => {
    store.intercepted += 1;
    if (outcome.fired) {
      store.sink(stamp({ kind: "fired", mutation: store.mutation.id }));
    }
    if (outcome.unhandled !== null) {
      store.sink(
        stamp({ kind: "unhandled", mutation: store.mutation.id, reason: outcome.unhandled }),
      );
    }
    return outcome;
  };

  d.create = async (args = {}) => {
    const out = note(applyToData(spec, r, "create", args.data ?? {}, null));
    // Measured on cal.com: a Postgres trigger that suppresses the insert makes
    // Prisma's create return null, not throw.
    return out.suppress ? null : original.create({ ...args, data: out.data });
  };
  d.createMany = async (args = {}) => {
    const kept = [];
    for (const item of [].concat(args.data ?? [])) {
      const out = note(applyToData(spec, r, "create", item, null));
      if (!out.suppress) {
        kept.push(out.data);
      }
    }
    // And createMany counts only the rows that landed.
    return original.createMany({ ...args, data: kept });
  };
  d.update = async (args = {}) => {
    const current = await d.findFirst({ where: args.where });
    const out = note(applyToData(spec, r, "update", args.data ?? {}, current));
    return original.update({ ...args, data: out.data });
  };
  d.updateMany = async (args = {}) => {
    const rows = await d.findMany({ where: args.where });
    // One data object is written to every matched row; it fires if it changes
    // any of them, and then the altered data stands for all.
    const outcomes = rows.map((row) => applyToData(spec, r, "update", args.data ?? {}, row));
    const firing = outcomes.find((o) => o.fired);
    note(
      firing ??
        outcomes[0] ?? { fired: false, unhandled: null, data: args.data ?? {}, suppress: false },
    );
    return original.updateMany({ ...args, data: (firing ?? { data: args.data ?? {} }).data });
  };
  d.upsert = async (args = {}) => {
    const current = await d.findFirst({ where: args.where });
    if (current !== null && current !== undefined) {
      const out = note(applyToData(spec, r, "update", args.update ?? {}, current));
      return original.upsert({ ...args, update: out.data });
    }
    const out = note(applyToData(spec, r, "create", args.create ?? {}, null));
    return out.suppress ? null : original.upsert({ ...args, create: out.data });
  };
}

/** What the target imports: the mutation, if any, comes from the pass environment. */
export function createPrismock(instance) {
  return createPrismockWith(instance, MUTATION, fileSink);
}

/**
 * The same, with the mutation and the record sink given explicitly — so a
 * parity check can try each operator in one process. `mutation` is
 * `{ id, spec }` or null.
 */
export function createPrismockWith(instance, mutation, sink) {
  const Base = realCreatePrismock(instance);
  const names = physicalNames(instance.dmmf);
  const resolved = mutation === null ? null : resolveSpec(mutation.spec, instance.dmmf);
  if (mutation !== null && resolved === null) {
    // The store has no such model or field: nothing can fire, and the reason is
    // recorded rather than discovered as an unexplained "never fired".
    sink(stamp({ kind: "unresolved", mutation: mutation.id }));
  }
  return class QarthPrismock extends Base {
    generate() {
      const getData = generateKeepingData(() => super.generate());
      // The base constructor calls generate() before this subclass has run any
      // of its own code, so the bookkeeping is created here, on first use.
      if (this.__qarth === undefined) {
        this.__qarth = {
          getData,
          file: globalThis.__qarthCollecting ?? null,
          names,
          resolved,
          mutation,
          sink,
          snapshot: null,
          intercepted: 0,
        };
        stores.push(this.__qarth);
        sink(stamp({ kind: "store", collected: this.__qarth.file }));
      }
      this.__qarth.getData = getData;
      if (resolved !== null) {
        wrap(this, this.__qarth);
      }
    }
  };
}
