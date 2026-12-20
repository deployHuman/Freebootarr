/**
 * JSONL sink: one record per line, so a shell can follow it with `tail -f` on
 * a device where SQLite must not be opened by anything but the writer.
 *
 * Rotation has two triggers and one retention policy:
 *
 * - **Size** — before the append that would cross `maxBytes`, so the live file
 *   stays under the bound.
 * - **Age** — a file that has been open for `rotateDays` is closed with the
 *   next append. A week of lines becomes one archive, which is what makes the
 *   on-disk shape a set of weekly files rather than a set of similar sizes.
 * - **Retention** — archives older than `retentionDays`, or beyond `maxFiles`,
 *   are deleted at rotation time. Whichever bound is reached first prunes; a
 *   month of weekly archives sits inside both defaults.
 *
 * A rotated file is gzipped to `<name>.<YYYY-MM-DD>.gz` (a second rotation on
 * the same day appends the time). It is a diagnostic copy, so it is compressed
 * with the runtime's own gzip rather than kept as plain text: a week of `debug`
 * is the case this exists for, and gzip keeps it to a fraction of the space.
 *
 * Failures go to stderr — a diagnostic sink must not take a request down.
 */

import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { describeError } from "../errors.js";
import { integerOption } from "./numbers.js";
import { report } from "./report.js";
import path from "node:path";
import { createGzip } from "node:zlib";

import { BYTES_PER_MB, CONFIG } from "../config/index.js";
import { safeStringify } from "./redact.js";
import type { LogRecord, LogSink } from "./types.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const APPEND_FLAGS = fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY;

export interface FileSinkOptions {
  filePath: string;
  maxBytes?: number;
  maxFiles?: number;
  /** Age that triggers a rotation of the live file. */
  rotateDays?: number;
  /** Age after which a rotated archive is deleted. */
  retentionDays?: number;
  /** Test seam: the clock. Defaults to `Date.now`. */
  now?: () => number;
}

/** The file sink always exposes flush and close; only the seam itself is optional. */
export interface FileSink extends LogSink {
  write(records: readonly LogRecord[]): Promise<void> | void;
  flush(): Promise<void>;
  close(): Promise<void>;
}



function stampOf(ms: number): { date: string; time: string } {
  const iso = new Date(ms).toISOString();
  return {
    date: iso.slice(0, 10),
    time: `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`,
  };
}

export function createFileSink(options: FileSinkOptions): FileSink {
  const filePath = path.resolve(options.filePath);
  const directory = path.dirname(filePath);
  const base = path.basename(filePath);
  // Every bound has one home, `CONFIG.logs`; the sink only applies it.
  const maxBytes = integerOption(options.maxBytes, CONFIG.logs.fileMaxMb.default * BYTES_PER_MB, 1);
  // One is the floor: zero would delete every archive the moment it was made,
  // which reads as "rotation is off" while the sink still rotates.
  const maxFiles = integerOption(options.maxFiles, CONFIG.logs.fileMaxFiles.default, 1);
  const rotateMs = integerOption(options.rotateDays, CONFIG.logs.fileRotateDays.default, 1) * MS_PER_DAY;
  const retentionMs =
    integerOption(options.retentionDays, CONFIG.logs.fileRetentionDays.default, 1) * MS_PER_DAY;
  const now = options.now ?? Date.now;

  let closed = false;
  let prepared = false;
  let size: number | null = null;
  let fd: number | null = null;
  let openedAt: number | null = null;

  const closeFd = (): void => {
    if (fd === null) return;
    try {
      fs.closeSync(fd);
    } catch {
      // A failed close on an exiting process is not worth a second failure path.
    }
    fd = null;
  };

  /**
   * Archive names this base owns, oldest first.
   *
   * The date in the name is the rotation date, and it is what retention reads:
   * a file's mtime can be anything after a copy or a restore, while the name is
   * the fact the sink wrote. A name that does not parse falls back to mtime.
   * The tail is `<date>[-<HHMMSS>][-<n>].gz`, where the time appears when the
   * day already had an archive and the counter when the second collided too.
   */
  const archives = (): { readonly path: string; readonly at: number }[] => {
    const prefix = `${base}.`;
    const mtime = (full: string): number => fs.statSync(full).mtimeMs;
    return fs
      .readdirSync(directory)
      .filter((name) => name.startsWith(prefix) && name.endsWith(".gz"))
      .map((name) => {
        const full = path.join(directory, name);
        const rest = name.slice(prefix.length, name.length - ".gz".length);
        const stamp = /^(\d{4}-\d{2}-\d{2})(?:-(\d{6}))?(?:-(\d+))?$/.exec(rest);
        if (stamp === null) return { path: full, at: mtime(full) };
        const hhmmss =
          stamp[2] === undefined
            ? "00:00:00"
            : `${stamp[2].slice(0, 2)}:${stamp[2].slice(2, 4)}:${stamp[2].slice(4, 6)}`;
        const parsed = Date.parse(`${stamp[1]}T${hhmmss}Z`);
        return { path: full, at: Number.isFinite(parsed) ? parsed : mtime(full) };
      })
      .sort((left, right) => left.at - right.at);
  };

  const prune = (): void => {
    const cutoff = now() - retentionMs;
    const kept: string[] = [];
    for (const archive of archives()) {
      if (archive.at < cutoff) {
        fs.rmSync(archive.path, { force: true });
        continue;
      }
      kept.push(archive.path);
    }
    // A crash between the staging write and the rename leaves a `.tmp` that no
    // reader owns; a day is long enough to be sure it is not the current write.
    for (const name of fs.readdirSync(directory)) {
      if (!name.startsWith(`${base}.`) || !name.endsWith(".gz.tmp")) continue;
      const full = path.join(directory, name);
      if (now() - fs.statSync(full).mtimeMs > MS_PER_DAY) fs.rmSync(full, { force: true });
    }
    // The count bound is the second backstop: a busy week can rotate on size
    // several times, and an operator who asked for five files gets five.
    while (kept.length > maxFiles) {
      const oldest = kept.shift();
      if (oldest !== undefined) fs.rmSync(oldest, { force: true });
    }
  };

  const archivePath = (at: number): string => {
    const stamp = stampOf(at);
    const daily = path.join(directory, `${base}.${stamp.date}.gz`);
    if (!fs.existsSync(daily)) return daily;
    const timed = path.join(directory, `${base}.${stamp.date}-${stamp.time}.gz`);
    if (!fs.existsSync(timed)) return timed;
    // Two rotations in the same second would otherwise truncate each other.
    for (let attempt = 2; ; attempt += 1) {
      const candidate = path.join(directory, `${base}.${stamp.date}-${stamp.time}-${attempt}.gz`);
      if (!fs.existsSync(candidate)) return candidate;
    }
  };

  const rotate = async (): Promise<void> => {
    closeFd();
    let archived = false;
    let staging: string | null = null;
    try {
      if (size !== null && size > 0 && fs.existsSync(filePath)) {
        const target = archivePath(openedAt ?? now());
        // Staged then renamed: a crash mid-compression leaves a `.tmp` that the
        // name-based reader ignores, never a short `.gz` that looks complete.
        staging = `${target}.tmp`;
        // Streamed, not `readFileSync(gzipSync(...))`: `file_max_mb` allows a
        // gigabyte, and compression that holds both copies in memory blocks
        // the event loop a log sink shares with the request that logged.
        await pipeline(
          fs.createReadStream(filePath),
          createGzip(),
          fs.createWriteStream(staging),
        );
        fs.renameSync(staging, target);
        staging = null;
        fs.rmSync(filePath, { force: true });
        archived = true;
      }
    } catch (failure) {
      report(`file rotation failed: ${describeError(failure)}`);
      if (staging !== null) {
        try {
          fs.rmSync(staging, { force: true });
        } catch {
          // The prune sweep will pick it up after a day.
        }
      }
      // Keep the live file *and* its true accounting: the size is re-read from
      // the filesystem and the age keeps the moment the file was first seen, so
      // the next append retries instead of treating a full file as empty.
      size = null;
      return;
    }
    size = 0;
    openedAt = null;
    if (archived) {
      try {
        prune();
      } catch (failure) {
        report(`log archive pruning failed: ${describeError(failure)}`);
      }
    }
  };

  const currentSize = (): number => {
    if (size !== null) return size;
    try {
      const stat = fs.statSync(filePath);
      size = stat.size;
      openedAt ??= stat.mtimeMs;
    } catch {
      size = 0;
    }
    return size;
  };

  const append = async (records: readonly LogRecord[]): Promise<void> => {
    if (!prepared) {
      fs.mkdirSync(directory, { recursive: true });
      prepared = true;
    }

    // The file can be removed under an open descriptor — logrotate, an
    // operator, a restore — and every later write would then go to an inode
    // nothing reads. Reopen instead of writing into the void.
    if (fd !== null && !fs.existsSync(filePath)) {
      closeFd();
      size = null;
      openedAt = null;
    }

    for (const record of records) {
      const line = safeStringify(record);
      if (line === null) {
        report("skipped a record that could not be serialised");
        continue;
      }
      const text = `${line}\n`;
      const bytes = Buffer.byteLength(text);
      // Size first: it is also what learns `openedAt` for a file this process
      // inherited, and an age check before that would miss its first append.
      const current = currentSize();
      const aged = openedAt !== null && now() - openedAt >= rotateMs;
      if (current > 0 && (current + bytes > maxBytes || aged)) {
        // Awaited: the rotation has already removed the live file by the time
        // the next append opens it, and a caller that did not wait would be
        // writing into a file the rename is about to delete.
        await rotate();
      }
      if (fd === null) {
        fd = fs.openSync(filePath, APPEND_FLAGS);
        openedAt ??= now();
      }
      fs.writeSync(fd, text);
      size = (size ?? 0) + bytes;
    }
  };

  /**
   * The queue behind the sink.
   *
   * Rotation is a stream now, so an append can outlive the call that started
   * it. Chaining every batch through one promise keeps the append-after-rotate
   * ordering the synchronous version had, whether or not a caller awaits.
   */
  let pending: Promise<void> = Promise.resolve();

  return {
    write(records) {
      if (closed || records.length === 0) return;
      pending = pending.then(async () => {
        if (closed) return;
        try {
          await append(records);
        } catch (failure) {
          report(`file sink write failed: ${describeError(failure)}`);
        }
      });
      return pending;
    },
    async flush() {
      await pending;
      closeFd();
    },
    async close() {
      // A batch queued before this call still belongs in the file. Draining
      // first and only then refusing later writes keeps the ordering the
      // synchronous sink had; a write that arrives during the await is chained
      // after it and sees `closed`, which is the deliberate drop.
      await pending;
      closed = true;
      closeFd();
    },
  };
}
