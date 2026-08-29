import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GENERATED_MARKER, type ComposeResolution } from "#src/compose.ts";

/**
 * The overlay. Never edits their file.
 *
 * `!override` is load-bearing and was verified rather than assumed. Compose
 * merges `ports` as a keyed sequence, so a plain overlay entry **appends**:
 *
 *   base    "54320:5432"
 *   overlay "0:5432"
 *   merged  BOTH — their fixed host binding survives and still collides
 *
 * `ports: []` does not clear it either, which is why the technical spec's
 * overlay would not have done what it claimed. `!override` replaces the
 * sequence outright, and that is what makes an ephemeral port actually
 * ephemeral.
 *
 * The same applies to `command`: a target that already sets one would otherwise
 * have ours appended rather than substituted.
 */

export interface OverlayOptions {
  /** Postgres settings the capture stage needs. Slots default to 4. */
  readonly maxReplicationSlots?: number;
}

export function renderOverlay(resolution: ComposeResolution, options: OverlayOptions = {}): string {
  const slots = options.maxReplicationSlots ?? 4;
  return [
    `# ${GENERATED_MARKER}: overlay — theirs is never edited`,
    `# rung: ${resolution.rung}  service: ${resolution.service}  image: ${resolution.image}`,
    "services:",
    `  ${resolution.service}:`,
    // `!override`, not a bare sequence. A bare sequence appends and their fixed
    // host port survives the merge.
    "    ports: !override",
    '      - "0:5432"',
    "    command: !override",
    '      - "postgres"',
    '      - "-c"',
    '      - "wal_level=logical"',
    '      - "-c"',
    `      - "max_replication_slots=${String(slots)}"`,
    '      - "-c"',
    `      - "max_wal_senders=${String(slots)}"`,
    // Drop their named volume and mount nothing in its place.
    //
    // The specification's overlay mounts tmpfs at /var/lib/postgresql/data.
    // That path is version-dependent — Postgres 15 keeps PGDATA there, 18 keeps
    // it in a subdirectory and the entrypoint refuses a mount at the data
    // directory itself — so the corpus's two targets need two different paths.
    //
    // Mounting nothing needs neither. A container with no volume writes to its
    // own copy-on-write layer, which `down -v` destroys, so every run still
    // starts in an identical world and no leaked slot can pin WAL across runs.
    // The overlay ends up simpler than the specification assumed.
    "    volumes: !reset []",
    "",
  ].join("\n");
}

export async function writeOverlay(
  workspace: string,
  resolution: ComposeResolution,
  options: OverlayOptions = {},
): Promise<string> {
  const path = join(workspace, "qarth.overlay.yml");
  await writeFile(path, renderOverlay(resolution, options), "utf8");
  return path;
}
