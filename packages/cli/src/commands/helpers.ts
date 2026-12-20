/**
 * Shared plumbing for commands: file input, query compaction and small table
 * shapes. Nothing here talks to the API or decides an exit code.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CommandContext, ParsedArgs, TableSpec } from "../command.js";
import { CliError, UsageError } from "../errors.js";

export { isRecord } from "../client.js";

export function requirePositional(
  args: ParsedArgs,
  index: number,
  name: string,
): string {
  const value = args.positional(index);
  if (value === undefined || value.length === 0) {
    throw new UsageError(`missing required argument <${name}>`);
  }
  return value;
}

/** The parser enforces `required`, but a command still needs a non-optional string. */
export function requireOption(args: ParsedArgs, name: string): string {
  const value = args.string(name);
  if (value === undefined) throw new UsageError(`missing required option ${name}`);
  return value;
}

/** `a,b` becomes `["a", "b"]`; an option that is absent stays absent. */
export function csvList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length === 0 ? undefined : parts;
}

/** The parser's `number` is an integer; a fractional bound travels as text. */
export function decimalText(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new UsageError(`${name} must be a number`);
  return value;
}

/**
 * The global parser only knows `--flag` as true; a value that the server types
 * as a boolean arrives as text, so it is read here and refused here.
 */
export function booleanText(raw: string | undefined, name: string): boolean | undefined {
  if (raw === undefined) return undefined;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new UsageError(`${name} must be true or false`);
}

/**
 * A command whose router is committed but not mounted refuses before the
 * request. The server would answer a bare 404 that reads like a missing
 * resource; the CLI knows the difference and says which handler is missing.
 */
export function refuseUnavailable(reason: string): never {
  throw new CliError(`${reason}; the CLI sent no request`, 404);
}

/** Build a query object without the undefined keys, preserving argument order. */
export function compactQuery(
  entries: readonly (readonly [string, string | number | undefined])[],
): Record<string, string | number> {
  const query: Record<string, string | number> = {};
  for (const [name, value] of entries) {
    if (value !== undefined) query[name] = value;
  }
  return query;
}

export const FIELD_VALUE_COLUMNS = ["field", "value"] as const;

export function keyValues(entries: readonly (readonly [string, unknown])[]): TableSpec {
  return {
    columns: FIELD_VALUE_COLUMNS,
    rows: entries.map(([field, value]) => [field, value]),
  };
}

export function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

export async function readFileText(file: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new CliError(`cannot read ${file}: no such file`);
    if (code === "EISDIR") throw new CliError(`cannot read ${file}: it is a directory`);
    throw new CliError(`cannot read ${file}`);
  }
}

/**
 * `--file` may name a file, `-`, or be omitted; both of the latter read stdin.
 * A schema error belongs to the server, so only JSON syntax is checked here.
 */
export async function readJsonInput(
  context: CommandContext,
  args: ParsedArgs,
): Promise<unknown> {
  const file = args.string("--file");
  const fromStdin = file === undefined || file === "-";
  const text = fromStdin ? await context.readStdin() : await readFileText(file);

  if (text.trim().length === 0) {
    throw new UsageError(fromStdin ? "stdin is empty; expected JSON" : `${file} is empty; expected JSON`);
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UsageError(fromStdin ? "stdin is not valid JSON" : `${file} is not valid JSON`);
  }
}

export function jsonCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

export function relativeDisplay(file: string): string {
  const relative = path.relative(process.cwd(), file);
  return relative.length === 0 ? "." : relative;
}
