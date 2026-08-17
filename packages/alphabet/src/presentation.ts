import { byteCompare } from "@qarth/core";
import type { AlphabetBody } from "#src/elements.ts";

/**
 * How the alphabet is shown — to a human reading a summary, and to the model
 * doing selection.
 *
 * This is not cosmetic. A decomposed enum array contributes one element per
 * member, so `Webhook.eventTriggers` becomes 14 lines and Webhook reads as the
 * most important table in a document-signing product. **Count implies weight**,
 * and a model handed the raw list will over-attend accordingly.
 *
 * Collapsing set members to one line per column removes that signal without
 * touching the alphabet: the elements still exist and are still individually
 * referenceable, they are simply not presented as fourteen separate things.
 *
 * Derived elements are shown against their base for the same reason — a
 * coarsening should not read as an independent choice.
 */

export interface DisplayLine {
  /** The id to reference, or a `[*]` family stand-in for a collapsed set. */
  readonly id: string;
  readonly values: readonly string[];
  /** How many real elements this line stands for. */
  readonly covers: number;
  readonly derivedFrom: string | null;
}

export interface DisplayGroup {
  readonly table: string;
  readonly lines: readonly DisplayLine[];
  /** Real element count for the table, before collapsing. */
  readonly elements: number;
}

function tableOf(id: string, fallback: string): string {
  return fallback === "" ? id : fallback;
}

/**
 * Group by table, collapse set members, sort byte-wise.
 *
 * Deliberately NOT sorted by element count. Ordering by size would reintroduce
 * exactly the salience the collapse exists to remove.
 */
export function groupForDisplay(body: AlphabetBody): DisplayGroup[] {
  const byTable = new Map<string, DisplayLine[]>();
  const counts = new Map<string, number>();

  const add = (table: string, line: DisplayLine): void => {
    const lines = byTable.get(table) ?? [];
    lines.push(line);
    byTable.set(table, lines);
    counts.set(table, (counts.get(table) ?? 0) + line.covers);
  };

  // Set members collapse into one family line carrying every member.
  const sets = new Map<string, { table: string; members: string[]; source: string }>();
  for (const element of body.columnar) {
    if (element.subkind !== "enum_set") {
      continue;
    }
    const family = `col:${element.table}.${element.column}`;
    const entry = sets.get(family) ?? { table: element.table, members: [], source: element.source };
    const member = /\[(.+)\]$/.exec(element.id)?.[1];
    if (member !== undefined) {
      entry.members.push(member);
    }
    sets.set(family, entry);
  }
  for (const [family, entry] of sets) {
    add(entry.table, {
      id: `${family}[*]`,
      values: [...entry.members].sort(byteCompare),
      covers: entry.members.length,
      derivedFrom: null,
    });
  }

  for (const element of body.columnar) {
    if (element.subkind === "enum_set") {
      continue;
    }
    add(element.table, {
      id: element.id,
      values: element.values,
      covers: 1,
      derivedFrom: element.derivedFrom,
    });
  }
  for (const element of body.relational) {
    add(tableOf(element.id, element.parentTable), {
      id: element.id,
      values: element.values,
      covers: 1,
      derivedFrom: element.derivedFrom,
    });
  }
  for (const element of body.invariant) {
    add(element.table, {
      id: element.id,
      values: element.values,
      covers: 1,
      derivedFrom: element.derivedFrom,
    });
  }

  return [...byTable.entries()]
    .map(([table, lines]) => ({
      table,
      lines: [...lines].sort((a, b) => byteCompare(a.id, b.id)),
      elements: counts.get(table) ?? 0,
    }))
    .sort((a, b) => byteCompare(a.table, b.table));
}

/** Lines a reader or a model sees, after collapsing. Always ≤ element count. */
export function displayLineCount(groups: readonly DisplayGroup[]): number {
  return groups.reduce((total, group) => total + group.lines.length, 0);
}
