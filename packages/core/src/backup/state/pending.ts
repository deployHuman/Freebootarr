/** Applies a staged state restore at server boot, before migrations run. */

import fs from "node:fs";
import path from "node:path";
import { isRecord } from "../../json.js";
import { stateDir } from "../../paths.js";
import { stringList } from "./manifest.js";
import {
  APPLYING_DIR,
  INTERNAL_PREFIX,
  PENDING_DIR,
  PREVIOUS_DIR,
  PREVIOUS_READY_FILE,
  RESTORE_SUMMARY_FILE,
  STATE_PENDING_FORMAT,
  UPLOAD_PREFIX,
  type PendingRestoreApply,
  type StateArchiveSummary,
} from "./types.js";

function readPendingSummary(file: string): StateArchiveSummary | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!isRecord(parsed) || parsed.format !== STATE_PENDING_FORMAT) return null;
    if (!isRecord(parsed.summary)) return null;
    const summary = parsed.summary;
    if (
      typeof summary.createdAt !== "string" ||
      typeof summary.schemaVersion !== "number" ||
      typeof summary.files !== "number" ||
      typeof summary.bytes !== "number"
    ) {
      return null;
    }
    return {
      createdAt: summary.createdAt,
      schemaVersion: summary.schemaVersion,
      files: summary.files,
      bytes: summary.bytes,
      omitted: stringList(summary.omitted, "summary.omitted"),
      environmentNotes: stringList(summary.environmentNotes, "summary.environmentNotes"),
      notes: stringList(summary.notes, "summary.notes"),
    };
  } catch {
    return null;
  }
}

/**
 * Apply a staged state restore at the very start of server boot, before the
 * database opens or migrations run. The move is crash-resumable: old state is
 * moved to a previous directory and a marker is written before any restored
 * entry lands, so a repeat after a crash never moves restored files back.
 */
export function applyPendingStateRestoreSync(
  options: { readonly stateDir?: string } = {},
): PendingRestoreApply | null {
  const root = path.resolve(options.stateDir ?? stateDir());
  const pending = path.join(root, PENDING_DIR);
  const applying = path.join(root, APPLYING_DIR);
  const previous = path.join(root, PREVIOUS_DIR);

  if (!fs.existsSync(root)) return null;
  if (fs.existsSync(pending) && fs.existsSync(applying)) {
    throw new Error(
      `both ${PENDING_DIR} and ${APPLYING_DIR} exist under ${root}; inspect the state directory before starting`,
    );
  }
  if (fs.existsSync(pending)) {
    fs.renameSync(pending, applying);
  }
  if (!fs.existsSync(applying)) {
    fs.rmSync(previous, { recursive: true, force: true });
    for (const entry of fs.readdirSync(root)) {
      if (entry.startsWith(UPLOAD_PREFIX)) {
        fs.rmSync(path.join(root, entry), { recursive: true, force: true });
      }
    }
    return null;
  }

  const payload = path.join(applying, "payload");
  if (!fs.existsSync(payload) || !fs.statSync(payload).isDirectory()) {
    throw new Error(`the staged restore under ${applying} has no payload directory`);
  }
  if (!fs.existsSync(path.join(payload, "app.db"))) {
    throw new Error(`the staged restore under ${applying} has no app.db`);
  }
  const summary = readPendingSummary(path.join(applying, RESTORE_SUMMARY_FILE));
  const marker = path.join(applying, PREVIOUS_READY_FILE);
  fs.mkdirSync(previous, { recursive: true });

  if (!fs.existsSync(marker)) {
    for (const entry of fs.readdirSync(root)) {
      if (entry === path.basename(applying) || entry === path.basename(previous)) continue;
      const full = path.join(root, entry);
      if (entry.startsWith(INTERNAL_PREFIX)) {
        if (entry.startsWith(UPLOAD_PREFIX)) fs.rmSync(full, { recursive: true, force: true });
        continue;
      }
      const destination = path.join(previous, entry);
      fs.rmSync(destination, { recursive: true, force: true });
      fs.renameSync(full, destination);
    }
    fs.writeFileSync(marker, "ready\n", { encoding: "utf8", mode: 0o600 });
  }

  for (const entry of fs.readdirSync(payload)) {
    const source = path.join(payload, entry);
    const destination = path.join(root, entry);
    fs.rmSync(destination, { recursive: true, force: true });
    fs.renameSync(source, destination);
  }
  fs.rmSync(applying, { recursive: true, force: true });
  fs.rmSync(previous, { recursive: true, force: true });
  return {
    applied: true,
    stateDir: root,
    restoredAt: new Date().toISOString(),
    summary,
  };
}
