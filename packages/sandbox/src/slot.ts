import { z } from "zod";
import { onInterrupt } from "#src/interrupt.ts";
import { psqlJson, psqlScript } from "#src/psql.ts";

/**
 * A logical replication slot, and the guarantee that it goes away.
 *
 * A slot left behind pins WAL until the disk fills. The bootstrap plan requires
 * a drop on crash, timeout and SIGINT, so opening a slot registers its drop on
 * the interrupt stack — ahead of the teardown that would otherwise destroy the
 * database first and make the drop unobservable.
 *
 * Reads go through the SQL interface, which assembles each transaction whole
 * and emits it at commit. `include-xids` frames every transaction with its id;
 * `skip-empty-xacts` keeps the frames to transactions that changed something.
 * In-progress streaming is a replication-protocol option and is off here.
 */

export const DECODING_PLUGIN = "test_decoding";

const SLOT_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export function assertSlotName(name: string): void {
  if (!SLOT_NAME.test(name)) {
    throw new Error(
      `refusing slot name ${JSON.stringify(name)}: lowercase identifier characters only`,
    );
  }
}

export function createSlotSql(name: string): string {
  assertSlotName(name);
  return `SELECT json_build_object('lsn', lsn::text) FROM pg_create_logical_replication_slot('${name}', '${DECODING_PLUGIN}');`;
}

/** Idempotent: dropping a slot that is already gone is not an error. */
export function dropSlotSql(name: string): string {
  assertSlotName(name);
  return `SELECT json_build_object('dropped', count(pg_drop_replication_slot(slot_name))) FROM pg_replication_slots WHERE slot_name = '${name}';`;
}

/** `peek` leaves the slot where it is; `consume` advances `confirmed_flush_lsn` past what it returns. */
export function changesSql(name: string, mode: "peek" | "consume"): string {
  assertSlotName(name);
  const fn = mode === "peek" ? "pg_logical_slot_peek_changes" : "pg_logical_slot_get_changes";
  return [
    "SELECT coalesce(json_agg(json_build_object('lsn', c.lsn::text, 'xid', c.xid::text, 'data', c.data) ORDER BY c.n), '[]'::json)",
    `FROM ${fn}('${name}', NULL, NULL, 'include-xids', '1', 'skip-empty-xacts', '1') WITH ORDINALITY AS c(lsn, xid, data, n);`,
  ].join("\n");
}

export function slotStateSql(name: string): string {
  assertSlotName(name);
  return [
    "SELECT coalesce((SELECT json_build_object(",
    "  'retainedBytes', pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint,",
    "  'walStatus', wal_status, 'safeWalSize', safe_wal_size,",
    "  'restartLsn', restart_lsn::text, 'confirmedFlushLsn', confirmed_flush_lsn::text)",
    `FROM pg_replication_slots WHERE slot_name = '${name}'), 'null'::json);`,
  ].join("\n");
}

export const decodedRowSchema = z.strictObject({
  lsn: z.string().min(1),
  xid: z.string().min(1),
  data: z.string(),
});
export type DecodedRow = z.infer<typeof decodedRowSchema>;

export const slotStateSchema = z.strictObject({
  retainedBytes: z.number().int(),
  walStatus: z.string().nullable(),
  safeWalSize: z.number().int().nullable(),
  restartLsn: z.string().nullable(),
  confirmedFlushLsn: z.string().nullable(),
});
export type SlotState = z.infer<typeof slotStateSchema>;

export interface Slot {
  readonly name: string;
  peek(): Promise<readonly DecodedRow[]>;
  consume(): Promise<readonly DecodedRow[]>;
  /** Null once the slot no longer exists. */
  state(): Promise<SlotState | null>;
  drop(): Promise<void>;
}

export async function slotExists(
  files: readonly string[],
  service: string,
  name: string,
  database: string | null = null,
): Promise<boolean> {
  return (await readSlotState(files, service, name, database)) !== null;
}

export async function readSlotState(
  files: readonly string[],
  service: string,
  name: string,
  database: string | null = null,
): Promise<SlotState | null> {
  return psqlJson(
    files,
    service,
    slotStateSql(name),
    slotStateSchema.nullable(),
    120_000,
    database,
  );
}

/** `database` names the database the slot lives in; slots are per-database, and so is everything read through one. */
export async function openSlot(
  files: readonly string[],
  service: string,
  name: string,
  database: string | null = null,
): Promise<Slot> {
  await psqlJson(
    files,
    service,
    createSlotSql(name),
    z.strictObject({ lsn: z.string() }),
    120_000,
    database,
  );

  let dropped = false;
  const drop = async (): Promise<void> => {
    if (dropped) {
      return;
    }
    await psqlScript(files, service, dropSlotSql(name), 120_000, database);
    dropped = true;
    release();
  };
  const release = onInterrupt(`drop slot ${name}`, drop);

  const read = (mode: "peek" | "consume"): Promise<readonly DecodedRow[]> =>
    psqlJson(files, service, changesSql(name, mode), z.array(decodedRowSchema), 600_000, database);

  return {
    name,
    peek: () => read("peek"),
    consume: () => read("consume"),
    state: () => readSlotState(files, service, name, database),
    drop,
  };
}
