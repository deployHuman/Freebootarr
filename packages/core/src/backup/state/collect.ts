/** Walks the state directory and stages the files that belong in the archive. */

import fs from "node:fs";
import path from "node:path";
import { INTERNAL_PREFIX } from "./types.js";

const ENVIRONMENT_NOTES_VARIABLES = [
  "FREEBOOTARR_PROVIDER_KEY",
  "OVERTURE_PROVIDER_KEY",
  "FREEBOOTARR_DB",
  "OVERTURE_DB",
  "FREEBOOTARR_ARTWORK_DIR",
  "OVERTURE_ARTWORK_DIR",
  "FREEBOOTARR_PLUGINS_DIR",
  "FREEBOOTARR_LOG_FILE",
  "JELLYFIN_URL",
  "JELLYFIN_API_KEY",
];

export function within(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function archivePathForRelative(relative: string): string {
  return relative.split(path.sep).join("/");
}

export interface SourceFile {
  readonly path: string;
  readonly source: string;
  readonly size: number;
  readonly mode: number;
  readonly mtimeMs: number;
}

export interface CollectedState {
  readonly files: SourceFile[];
  readonly omitted: string[];
  readonly environmentNotes: string[];
  readonly notes: string[];
}

export function collectState(
  root: string,
  stagingRoot: string,
  dbFile: string,
  artRoot: string,
): CollectedState {
  const files: SourceFile[] = [];
  const omitted: string[] = [];
  const notes: string[] = [
    "Library media files and paths outside the state directory are not included.",
    "Cached artwork, SQLite sidecars and old migration backups are omitted; app.db is a consistent VACUUM snapshot.",
  ];
  const environmentNotes: string[] = [];
  for (const name of ENVIRONMENT_NOTES_VARIABLES) {
    if ((process.env[name]?.trim().length ?? 0) > 0) {
      environmentNotes.push(`${name} is set in this environment; its value is not stored in the archive.`);
    }
  }

  const dbBase = path.basename(dbFile);
  const dbSidecars = new Set([`${dbFile}-wal`, `${dbFile}-shm`, `${dbFile}-journal`]);
  const omittedPaths = new Set<string>();
  const addOmitted = (entry: string, dedupeKey: string): void => {
    if (omittedPaths.has(dedupeKey)) return;
    omittedPaths.add(dedupeKey);
    omitted.push(entry);
  };

  const walk = (directory: string, relativeDirectory: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = relativeDirectory === "" ? entry.name : path.join(relativeDirectory, entry.name);
      const archivePath = archivePathForRelative(relative);
      if (entry.name.startsWith(INTERNAL_PREFIX)) continue;
      if (absolute === artRoot || within(artRoot, absolute)) {
        addOmitted(`${archivePath}/ (artwork cache)`, `${archivePath}/`);
        continue;
      }
      if (entry.isSymbolicLink()) {
        addOmitted(`${archivePath} (symlink)`, archivePath);
        continue;
      }
      if (entry.isDirectory()) {
        walk(absolute, relative);
        continue;
      }
      if (!entry.isFile()) {
        addOmitted(`${archivePath} (not a regular file)`, archivePath);
        continue;
      }
      if (absolute === dbFile) continue;
      if (dbSidecars.has(absolute)) {
        addOmitted(`${archivePath} (SQLite sidecar; snapshot used)`, archivePath);
        continue;
      }
      if (absolute.startsWith(`${dbFile}.bak-`) || entry.name.startsWith(`${dbBase}.bak-`)) {
        addOmitted(`${archivePath} (old migration backup)`, archivePath);
        continue;
      }

      const stat = fs.statSync(absolute);
      const staged = path.join(stagingRoot, ...relative.split(path.sep));
      fs.mkdirSync(path.dirname(staged), { recursive: true });
      fs.copyFileSync(absolute, staged);
      const stagedStat = fs.statSync(staged);
      files.push({
        path: archivePath,
        source: staged,
        size: stagedStat.size,
        mode: stat.mode & 0o777,
        mtimeMs: Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : Date.now(),
      });
    }
  };

  if (fs.existsSync(root)) walk(root, "");
  else notes.push("The state directory did not exist; the archive contains only the database snapshot.");

  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return { files, omitted, environmentNotes, notes };
}
