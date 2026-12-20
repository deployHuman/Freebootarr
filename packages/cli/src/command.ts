/**
 * The contracts shared by the registry, the dispatcher and every command.
 *
 * A command is a value: metadata an agent can discover plus a function that
 * turns parsed arguments into one payload. Nothing here knows about process
 * exit, stdout or HTTP, which is what makes the same table usable by
 * `commands --json` and by the dispatcher.
 */

import type { ApiClient } from "./client.js";
import { UsageError } from "./errors.js";

export type ArgType = "string" | "number" | "boolean";

export interface ArgSpec {
  /** `--flag` for options, a bare name for positionals. */
  name: string;
  required: boolean;
  type: ArgType;
  positional?: boolean;
  description?: string;
  /** Query parameter or body field this argument feeds, when it is not the name. */
  target?: string;
  /** Collect every occurrence instead of keeping the last; read with `strings`. */
  repeatable?: boolean;
}

export interface CommandDefinition {
  name: string;
  summary: string;
  mutates: boolean;
  args: readonly ArgSpec[];
  example: string;
  /**
   * The exact server route(s) behind this command. Null only for local
   * commands (`commands`, `help`). Agent discovery needs the route to tell a
   * real capability from a stub.
   */
  endpoint: string | null;
  /** False when the server has no route for this command yet. Defaults true. */
  available?: boolean;
  /** Required when `available` is false: what the server must add. */
  unavailableReason?: string;
  /** `help` accepts a multi-word command name and must not reject the extras. */
  variadic?: boolean;
  run: (context: CommandContext, args: ParsedArgs) => Promise<CommandResult> | CommandResult;
}

export interface CommandContext {
  client: ApiClient;
  readStdin: () => Promise<string>;
  /** The registry itself, so `commands` and `help` never re-type the table. */
  commands: readonly CommandDefinition[];
  /** When true, commands must not perform a preflight read they can avoid. */
  dryRun: boolean;
  /** `--json`: the caller parses output. */
  json: boolean;
  /** `--quiet`: identifiers only. */
  quiet: boolean;
  /**
   * One line on stdout, redacted like every other write. A command that never
   * returns one document (a stream) writes document-by-document through this
   * and returns `silent`.
   */
  emit: (text: string) => void;
}

export interface TableSpec {
  columns: readonly string[];
  rows: readonly (readonly unknown[])[];
}

export interface CommandResult {
  /** The raw API payload, or a stable composite with the raw payload nested. */
  data: unknown;
  table?: TableSpec | undefined;
  /** The identifiers `--quiet` prints, one per line. */
  quiet?: readonly string[] | undefined;
  /** Human text that is not a table. */
  text?: string | undefined;
  /** Print `text` even under `--quiet` (dry-run must never be silent). */
  always?: boolean;
  /** The command already wrote its output; print no closing document. */
  silent?: boolean;
}

export type ArgValue = string | boolean;

function isInteger(text: string): boolean {
  return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text));
}

export class ParsedArgs {
  private readonly values: ReadonlyMap<string, ArgValue | readonly string[]>;
  readonly positionals: readonly string[];

  constructor(
    values: ReadonlyMap<string, ArgValue | readonly string[]>,
    positionals: readonly string[],
  ) {
    this.values = values;
    this.positionals = positionals;
  }

  has(name: string): boolean {
    return this.values.has(name);
  }

  raw(name: string): ArgValue | readonly string[] | undefined {
    return this.values.get(name);
  }

  /** A repeated option reads as its last value; use `strings` for all of them. */
  string(name: string): string | undefined {
    const value = this.values.get(name);
    if (value === undefined) return undefined;
    if (Array.isArray(value)) {
      const list = value as readonly string[];
      return list[list.length - 1];
    }
    if (typeof value !== "string") {
      throw new UsageError(`${name} expects a value`);
    }
    return value;
  }

  /** Every occurrence of a repeatable option, in the order given. */
  strings(name: string): string[] {
    const value = this.values.get(name);
    if (value === undefined) return [];
    if (Array.isArray(value)) return [...(value as readonly string[])];
    if (typeof value === "string") return [value];
    throw new UsageError(`${name} expects a value`);
  }

  number(name: string): number | undefined {
    const value = this.string(name);
    if (value === undefined) return undefined;
    if (!isInteger(value)) {
      throw new UsageError(`${name} must be an integer`);
    }
    return Number(value);
  }

  boolean(name: string): boolean {
    return this.values.get(name) === true;
  }

  positional(index: number): string | undefined {
    return this.positionals[index];
  }
}
