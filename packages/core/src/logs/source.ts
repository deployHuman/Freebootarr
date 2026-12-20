/**
 * Call-site capture for log records.
 *
 * The reported frame must be the caller, not the logger's own wrapper, so
 * `captureStackTrace` gets the capture function as its constructor option and
 * frames inside this directory are skipped as well — the public logger has
 * several frames between the caller and here.
 *
 * A missing or unparseable stack is normal (non-V8 engines, synthetic
 * contexts), and diagnostics must never be the reason a request fails, so it
 * degrades to nulls instead of throwing.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LogSource } from "./types.js";

const LOGS_DIR = path.dirname(fileURLToPath(import.meta.url));

const FRAME = /^\s*at\s+(.+)$/;
const LOCATION = /^(.*):(\d+):(\d+)$/;

const EMPTY: LogSource = { file: null, line: null, method: null };

interface ParsedFrame {
  name: string;
  file: string;
  line: number;
}

function fileFromLocation(location: string): string | null {
  if (!location.startsWith("file://")) return location;
  try {
    return fileURLToPath(location);
  } catch {
    return null;
  }
}

function parseFrame(line: string): ParsedFrame | null {
  const frame = FRAME.exec(line);
  if (frame === null) return null;

  let rest = (frame[1] ?? "").trim();
  let name = "";
  const open = rest.lastIndexOf("(");
  if (open !== -1 && rest.endsWith(")")) {
    name = rest.slice(0, open).trim();
    rest = rest.slice(open + 1, -1);
  } else if (rest.startsWith("async ")) {
    rest = rest.slice("async ".length);
  }

  const location = LOCATION.exec(rest);
  if (location === null) return null;
  const file = fileFromLocation(location[1] ?? "");
  if (file === null) return null;
  return { name, file, line: Number(location[2] ?? "") };
}

/** `node:internal/...` and bare markers such as `<anonymous>` are not user files. */
function isInternal(file: string): boolean {
  return file.startsWith("node:") || !/[\\/]/.test(file);
}

function isLogsFrame(file: string): boolean {
  const resolved = path.resolve(file);
  return resolved === LOGS_DIR || resolved.startsWith(LOGS_DIR + path.sep);
}

function relativeOrAbsolute(file: string, rootDir: string | undefined): string {
  if (rootDir === undefined) return file;
  const relative = path.relative(path.resolve(rootDir), file);
  if (relative.length === 0 || relative.startsWith("..") || path.isAbsolute(relative)) return file;
  return relative.split(path.sep).join("/");
}

function methodName(name: string, file: string): string {
  // `TestContext.<anonymous>` and `Object.<anonymous>` carry no function name;
  // the basename still tells a reader where the line came from.
  const cleaned = name.replace(/ \[as [^\]]+\]$/, "").replace(/^(?:async|new) /, "").trim();
  const usable = cleaned.length > 0 && !cleaned.includes("<anonymous>") && !/[\\/]/.test(cleaned);
  return usable ? cleaned : path.basename(file);
}

/**
 * `rootDir` exists so a hosted deployment can log `src/engine/rank.ts` instead
 * of an absolute path that changes with the install prefix — and so a test can
 * assert the file without hard-coding a machine path.
 */
export function captureSource(rootDir?: string): LogSource {
  const holder: { stack?: string } = {};
  if (typeof Error.captureStackTrace !== "function") return { ...EMPTY };

  try {
    Error.captureStackTrace(holder, captureSource);
  } catch {
    return { ...EMPTY };
  }

  const stack = holder.stack;
  if (typeof stack !== "string") return { ...EMPTY };

  const lines = stack.split("\n");
  for (let index = 1; index < lines.length; index += 1) {
    const parsed = parseFrame(lines[index] ?? "");
    if (parsed === null) continue;
    if (isInternal(parsed.file) || isLogsFrame(parsed.file)) continue;
    return {
      file: relativeOrAbsolute(parsed.file, rootDir),
      line: parsed.line,
      method: methodName(parsed.name, parsed.file),
    };
  }

  return { ...EMPTY };
}
