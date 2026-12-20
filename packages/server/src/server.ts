/**
 * Process entry point.
 *
 * This process is the single database writer. Workers get an HTTP port, never
 * the file. Migrations run once at startup and the listener is acknowledged
 * only after they succeed.
 */

import { createServer } from "node:http";
import {
  BYTES_PER_MB,
  CONFIG,
  closeDb,
  closeLogs,
  effectiveSettings,
  enableFileSink,
  fileLogPath,
  loggerFor,
  setRootLogLevel,
  setRootRetention,
  applyPendingStateRestoreSync,
  migrate,
  recoverInterruptedScans,
  recoverInterruptedSubtitleRuns,
  sealPendingSettings,
  userVersion,
} from "@freebootarr/core";
import { createApp } from "./app.js";
import { integrationStore } from "./integrations.js";
import { defaultJobsDeps } from "./jobs.js";

function readPort(): number {
  const raw = process.env.PORT ?? process.env.FREEBOOTARR_PORT ?? "8484";
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be an integer between 0 and 65535 (got ${raw})`);
  }
  return port;
}

function describe(failure: unknown): string {
  if (failure instanceof Error) return `${failure.name}: ${failure.message}`;
  try {
    return String(failure);
  } catch {
    return "unknown error";
  }
}

const host = process.env.FREEBOOTARR_HOST ?? "127.0.0.1";
const port = readPort();

// A staged full-state restore replaces the files this process is about to
// open. It must run before SQLite opens and before migrations decide whether
// the restored database needs upgrading.
let pendingRestore: ReturnType<typeof applyPendingStateRestoreSync> = null;
try {
  pendingRestore = applyPendingStateRestoreSync();
} catch (failure) {
  // Refusing to start is the safe answer: starting on a half-applied state
  // would hide the problem and could overwrite the backup.
  // eslint-disable-next-line no-console -- startup failure before the logger exists
  console.error(`could not apply the staged state restore: ${describe(failure)}`);
  process.exit(1);
}

migrate();

const log = loggerFor("server");
if (pendingRestore !== null) {
  log.info("staged state restore applied", {
    stateDir: pendingRestore.stateDir,
    restoredAt: pendingRestore.restoredAt,
    files: pendingRestore.summary?.files ?? null,
    schemaVersion: pendingRestore.summary?.schemaVersion ?? null,
  });
}

// A restart leaves any in-flight scan's row saying `running`, because the
// process that would have finished it is gone. Repair it before the listener
// answers: a preview that never advances is worse than one that says it stopped.
try {
  const interrupted = recoverInterruptedScans();
  if (interrupted > 0) log.warn("scans marked interrupted at start", { scans: interrupted });
} catch (failure) {
  log.warn("could not close interrupted scans", { reason: describe(failure) });
}

// A subtitle lookup run has the same problem as a scan: a restart leaves a row
// saying `running`. Close it before the listener answers so the journal is
// honest; the writes it planned are failed alongside it.
try {
  const interrupted = recoverInterruptedSubtitleRuns(new Date().toISOString());
  if (interrupted > 0) {
    log.warn("subtitle runs marked interrupted at start", { runs: interrupted });
  }
} catch (failure) {
  log.warn("could not close interrupted subtitle runs", { reason: describe(failure) });
}

// The operator's level is a setting, and the root is built before settings can
// be read, so the entry point applies it once the database is migrated. The
// settings route re-applies it on every write, so the dashboard control is the
// one that decides without a restart.
try {
  setRootLogLevel(effectiveSettings().logs.level);
} catch (failure) {
  log.warn("log level left at its default", { reason: describe(failure) });
}

// Write-only settings written before encryption at rest are sealed here, once.
// This changes storage, not a value, so it emits no `settings.changed` event.
// A failure is a warning: the plaintext rows still resolve, and the Encryption
// page reports them by key.
try {
  const sealed = sealPendingSettings();
  if (sealed.sealed.length > 0) {
    log.info("sealed settings written before encryption at rest", {
      keys: sealed.sealed.length,
      fields: sealed.sealed,
    });
  }
} catch (failure) {
  log.warn("sealing pending secrets failed", { reason: describe(failure) });
}

// The SQLite integrations table replaces the old JSON document. Loading the
// store before the listener answers imports and removes a legacy file once (or
// refuses to start on a corrupt one) rather than doing it on the first request.
try {
  integrationStore();
} catch (failure) {
  log.error("stored integrations could not be loaded", { reason: describe(failure) });
  process.exit(1);
}

// The JSONL copy is a diagnostic, and the database stays the record: it exists
// for the case where the database is what failed. The root logger cannot read
// settings without an import cycle, so the process entry point reads them here —
// after `migrate()`, before the listener answers. A broken sink is a warning,
// never a reason not to start.
try {
  const settings = effectiveSettings().logs;
  if (settings.file_enabled) {
    // Retention is read at prune time, so the values a running sink applies are
    // the ones in force now. Registering the reader here keeps the logs layer
    // free of an import back into settings.
    setRootRetention(() => {
      const now = effectiveSettings().logs;
      return { retentionDays: now.retention_days, maxRows: now.max_rows };
    });

    const result = enableFileSink({
      maxBytes: settings.file_max_mb * BYTES_PER_MB,
      maxFiles: settings.file_max_files,
      rotateDays: settings.file_rotate_days,
      retentionDays: settings.file_retention_days,
    });
    if (result.enabled) {
      log.info("log file sink enabled", {
        path: result.filePath,
        maxBytes: settings.file_max_mb * BYTES_PER_MB,
        maxFiles: settings.file_max_files,
      });
    } else {
      log.warn("log file sink off", { path: result.filePath, reason: result.reason ?? "unknown" });
    }
  } else {
    log.info("log file sink off", {
      path: fileLogPath(),
      reason: "logs.file_enabled is false",
    });
  }
} catch (failure) {
  log.warn("log file sink off", { path: fileLogPath(), reason: describe(failure) });
}

// An unhandled rejection or synchronous throw outside a handler is a process
// crash either way. Record it through the logger and close the sinks before
// exiting, so the failure is in the diagnostic record and not only on stderr.
let fatalHandled = false;
function fatalUnhandled(kind: string, failure: unknown): void {
  if (fatalHandled) return;
  fatalHandled = true;
  try {
    log.logError(failure, kind);
  } catch {
    // Nothing else can be done; the exit below must still happen.
  }
  const forced = setTimeout(() => process.exit(1), 1_000);
  forced.unref();
  void closeLogs()
    .catch(() => undefined)
    .finally(() => process.exit(1));
}
process.on("uncaughtException", (failure) => fatalUnhandled("uncaught exception; shutting down", failure));
process.on("unhandledRejection", (reason) => fatalUnhandled("unhandled rejection; shutting down", reason));

// The access log's destination is the process's own stderr: this file is the
// entry point, the logger registry is being configured here, and a server that
// swallowed its own transport lines would be undebuggable in a container.
const jobs = defaultJobsDeps();
// eslint-disable-next-line no-console -- the log sink's destination, not a stray print
const app = createApp({ jobs, log: (line) => console.error(line) });
const requests = new Set<Promise<void>>();
let closing = false;
const server = createServer((request, response) => {
  if (closing) {
    response.writeHead(503, { connection: "close" });
    response.end();
    return;
  }
  // A disconnected client does not cancel an async handler (an import can
  // still be placing files). Track the handler, not the response's close event.
  const handled = app(request, response);
  requests.add(handled);
  void handled.then(
    () => { requests.delete(handled); },
    (failure: unknown) => {
      requests.delete(handled);
      log.error("a request failed outside the HTTP handler", { reason: describe(failure) });
      response.destroy();
    },
  );
});

// Socket-level bounds. Node defaults leave an idle or slow client open with no
// ceiling, and every open socket is memory plus a file descriptor — a dashboard
// holding a live event stream is precisely the client that makes this matter.
// `requestTimeout` bounds the whole exchange (a slowloris body included),
// `headersTimeout` bounds a half-open socket, and `keepAliveTimeout` stops an
// idle connection being held for the OS default.
server.requestTimeout = CONFIG.listener.requestTimeoutMs.default;
server.headersTimeout = CONFIG.listener.headersTimeoutMs.default;
server.keepAliveTimeout = CONFIG.listener.keepAliveTimeoutMs.default;
server.maxConnections = CONFIG.listener.maxConnections.default;

// The scheduler is part of the writer process: a job that needs the database
// runs here, never in a worker.
void jobs.scheduler.start();

server.listen(port, host, () => {
  const address = server.address();
  const where =
    typeof address === "object" && address !== null
      ? `${address.address}:${address.port}`
      : String(address);
  // eslint-disable-next-line no-console -- the startup banner has to reach the supervisor's stdout
  console.log(`freebootarr api listening on http://${where} (schema v${userVersion()})`);
});

async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  // eslint-disable-next-line no-console -- a shutdown notice must survive the logger closing
  console.log(`received ${signal}; shutting down`);

  // Do not close the database under a handler that outlived the deadline.
  // Forced exit releases the writer, and the next boot reconciles interrupted work.
  const deadline = setTimeout(() => {
    // eslint-disable-next-line no-console -- the logger may not drain before a forced exit
    console.error("shutdown grace expired before active work drained");
    process.exit(1);
  }, CONFIG.listener.shutdownGraceMs.default);

  try {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.all([jobs.scheduler.shutdown(), Promise.allSettled(requests)]);
    // In particular a live event stream owns a socket after its handler returns.
    server.closeAllConnections();
    await closed;
    closeDb();
    clearTimeout(deadline);
    process.exit(0);
  } catch (failure) {
    // eslint-disable-next-line no-console -- the logger may not drain before a forced exit
    console.error(`shutdown failed: ${describe(failure)}`);
    process.exit(1);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
