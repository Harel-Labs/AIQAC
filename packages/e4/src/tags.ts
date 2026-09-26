import { byteCompare } from "@qarth/core";
import type { DecodedTransaction, RowChange } from "@qarth/capture";

/**
 * Run tags: how a decoded change is matched to the operation that wrote it.
 *
 * Every row a probe writes carries `qarth-e4:<group>:<n>` in a text column —
 * `qarth-e4:W4:3`, `qarth-e4:C7.2:0`. Matching by value rather than by timing
 * matters because timing is the thing under test: a split transaction and two
 * adjacent transactions look identical to a clock.
 */

const TAG = /qarth-e4:([A-Za-z0-9.]+):\d+/g;

export function tag(group: string, n: number): string {
  return `qarth-e4:${group}:${String(n)}`;
}

export function groupsOf(change: RowChange): readonly string[] {
  const groups = new Set<string>();
  for (const image of [change.before, change.after]) {
    for (const value of Object.values(image ?? {})) {
      for (const match of (value ?? "").matchAll(TAG)) {
        if (match[1] !== undefined) {
          groups.add(match[1]);
        }
      }
    }
  }
  return [...groups].sort(byteCompare);
}

export interface TaggedIndex {
  /** Distinct xids per group, in stream order. */
  readonly xidsByGroup: ReadonlyMap<string, readonly string[]>;
  /** Distinct groups per xid. */
  readonly groupsByXid: ReadonlyMap<string, readonly string[]>;
  readonly rowsByGroup: ReadonlyMap<string, number>;
  /** Stream position of each xid. */
  readonly position: ReadonlyMap<string, number>;
  readonly untagged: readonly RowChange[];
  /** Changes carrying two groups' tags, which belong to neither. */
  readonly ambiguous: readonly RowChange[];
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key) ?? [];
  if (!list.includes(value)) {
    list.push(value);
  }
  map.set(key, list);
}

export function indexByTag(transactions: readonly DecodedTransaction[]): TaggedIndex {
  const xidsByGroup = new Map<string, string[]>();
  const groupsByXid = new Map<string, string[]>();
  const rowsByGroup = new Map<string, number>();
  const position = new Map<string, number>();
  const untagged: RowChange[] = [];
  const ambiguous: RowChange[] = [];

  transactions.forEach((transaction, index) => {
    position.set(transaction.xid, index);
    for (const change of transaction.changes) {
      const groups = groupsOf(change);
      const [group] = groups;
      if (group === undefined) {
        untagged.push(change);
      } else if (groups.length > 1) {
        ambiguous.push(change);
      } else {
        push(xidsByGroup, group, transaction.xid);
        push(groupsByXid, transaction.xid, group);
        rowsByGroup.set(group, (rowsByGroup.get(group) ?? 0) + 1);
      }
    }
  });
  return { xidsByGroup, groupsByXid, rowsByGroup, position, untagged, ambiguous };
}
