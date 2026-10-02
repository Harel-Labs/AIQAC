import { byteCompare } from "@qarth/core";
import {
  foldMove,
  foldRow,
  instanceMapKey,
  parentInstanceKey,
  type CountFold,
  type RowFold,
} from "#src/fold.ts";
import type { InstanceMirror } from "#src/mirror.ts";
import type { RelationalCounts } from "#src/relational.ts";
import { checkImages, columnValue, type Row, type RowChange } from "#src/row.ts";
import {
  compareOutOfVocabulary,
  compareValuations,
  compareWrites,
  deltasOf,
  type DerivedTransition,
} from "#src/transitions.ts";
import {
  readRelational,
  readRowScoped,
  type InstanceImages,
  type ValuationSink,
} from "#src/valuation.ts";
import type { ColumnarSpec, InvariantSpec, RelationalSpec, Vocabulary } from "#src/vocabulary.ts";

/**
 * One transaction's changes → one transition per touched instance.
 *
 * Folds each row, moves child counts onto their parents, then reads every
 * element anchored on each touched instance — unchanged ones too, because a
 * state is a predicate over several elements. A parent the transaction reached
 * only through a child write has no image in the stream; its own columns come
 * from the mirror, which is brought up to date only after the transaction's
 * transitions are derived.
 */

export class MixedTransactionError extends Error {
  constructor(expected: string, found: string) {
    super(
      `deriveTransitions takes one transaction at a time: expected ${expected}, found ${found}`,
    );
    this.name = "MixedTransactionError";
  }
}

interface Instance {
  readonly anchorTable: string;
  readonly instanceKey: string;
  readonly row: RowFold | null;
  /** Set when the instance was reached only through a count move. */
  readonly via: { readonly column: string; readonly value: string } | null;
}

function collectInstances(
  rows: ReadonlyMap<string, RowFold>,
  moves: ReadonlyMap<string, CountFold>,
): Instance[] {
  const instances = new Map<string, Instance>();
  for (const fold of rows.values()) {
    instances.set(instanceMapKey(fold.table, fold.instanceKey), {
      anchorTable: fold.table,
      instanceKey: fold.instanceKey,
      row: fold,
      via: null,
    });
  }
  for (const fold of moves.values()) {
    const instanceKey = parentInstanceKey(fold.spec, fold.parentValue);
    const key = instanceMapKey(fold.spec.parentTable, instanceKey);
    if (!instances.has(key)) {
      instances.set(key, {
        anchorTable: fold.spec.parentTable,
        instanceKey,
        row: null,
        via: { column: fold.spec.parentColumn, value: fold.parentValue },
      });
    }
  }
  return [...instances.values()];
}

export function deriveTransitions(
  changes: readonly RowChange[],
  vocabulary: Vocabulary,
  counts: RelationalCounts,
  mirror: InstanceMirror,
): DerivedTransition[] {
  const first = changes[0];
  if (first === undefined) {
    return [];
  }
  const relations = vocabulary.elements.filter((e): e is RelationalSpec => e.kind === "relational");
  const rowScoped = vocabulary.elements.filter(
    (e): e is ColumnarSpec | InvariantSpec => e.kind !== "relational",
  );

  const rows = new Map<string, RowFold>();
  const moves = new Map<string, CountFold>();
  for (const change of changes) {
    if (change.txId !== first.txId) {
      throw new MixedTransactionError(first.txId, change.txId);
    }
    checkImages(change);
    foldRow(rows, change, vocabulary);
    for (const move of counts.apply(change, relations)) {
      foldMove(moves, move);
    }
  }

  const transitions: DerivedTransition[] = [];
  for (const instance of collectInstances(rows, moves)) {
    const table = instance.anchorTable;
    const tableRowScoped = rowScoped.filter((e) => e.table === table);
    const tableRelations = relations.filter((r) => r.parentTable === table);

    // Written this transaction: its own images. Reached only through a child:
    // the mirror, unchanged across the transaction — and only when the table
    // has row-scoped elements to read at all.
    const images: InstanceImages | null =
      instance.row === null ? null : { before: instance.row.before, after: instance.row.after };
    const mirrored: Row | null =
      images === null && tableRowScoped.length > 0
        ? mirror.require(table, instance.instanceKey)
        : null;

    const sink: ValuationSink = { valuations: new Map(), outOfVocabulary: new Map() };
    if (images !== null) {
      readRowScoped(tableRowScoped, images, sink);
    } else if (mirrored !== null) {
      readRowScoped(tableRowScoped, { before: mirrored, after: mirrored }, sink);
    }

    const parentValueOf = (spec: RelationalSpec): string | null => {
      if (images !== null) {
        const image = images.after ?? images.before;
        return image === null ? null : columnValue(image, table, spec.parentColumn);
      }
      if (instance.via !== null && instance.via.column === spec.parentColumn) {
        return instance.via.value;
      }
      return mirrored === null ? null : columnValue(mirrored, table, spec.parentColumn);
    };
    readRelational(tableRelations, images, parentValueOf, counts, moves, sink);

    const transition: DerivedTransition = {
      txId: first.txId,
      anchorTable: table,
      instanceKey: instance.instanceKey,
      valuations: [...sink.valuations.values()].sort(compareValuations),
      writes: instance.row === null ? [] : [...instance.row.writes.values()].sort(compareWrites),
      outOfVocabulary: [...sink.outOfVocabulary.values()].sort(compareOutOfVocabulary),
    };
    if (
      deltasOf(transition).length > 0 ||
      transition.writes.length > 0 ||
      transition.outOfVocabulary.length > 0
    ) {
      transitions.push(transition);
    }
  }

  // After, not during: a parent reached through a child in this transaction
  // must read its row as it stood when the transaction began.
  for (const fold of rows.values()) {
    mirror.put(fold.table, fold.instanceKey, fold.after);
  }

  return transitions.sort(
    (a, b) =>
      byteCompare(a.anchorTable, b.anchorTable) || byteCompare(a.instanceKey, b.instanceKey),
  );
}
