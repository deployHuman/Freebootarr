/**
 * One document on stdout, diagnostics on stderr, and no colour when the
 * environment says not to have any.
 *
 * The JSON envelope is intentionally tiny: an agent should be able to parse
 * one object and decide what happened without understanding any command.
 */

import type { CommandResult, TableSpec } from "./command.js";

export interface OutputStreams {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface OutputOptions extends OutputStreams {
  json: boolean;
  quiet: boolean;
  /** False for pipes, `NO_COLOR` and `TERM=dumb`; there is no ANSI then. */
  color?: boolean;
  /** Every form of every secret the invocation carries; each is redacted. */
  secrets?: readonly string[];
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function renderTable(table: TableSpec, color: boolean): string {
  const rows = table.rows.map((row) => table.columns.map((_, index) => cell(row[index])));
  const widths = table.columns.map((column, index) =>
    Math.max(column.length, ...rows.map((row) => row[index]?.length ?? 0)),
  );

  const pad = (value: string, width: number): string => value.padEnd(width, " ");
  const header = table.columns.map((column, index) => pad(column, widths[index] ?? 0)).join("  ");
  const divider = widths.map((width) => "-".repeat(width)).join("  ");
  const body = rows.map((row) => row.map((value, index) => pad(value, widths[index] ?? 0)).join("  "));

  const head = color ? `\u001b[1m${header}\u001b[0m` : header;
  return [head, divider, ...body].join("\n");
}

export class Output {
  private readonly options: OutputOptions;
  private readonly secrets: readonly string[];

  constructor(options: OutputOptions) {
    this.options = options;
    const variants = new Set<string>();
    for (const secret of options.secrets ?? []) {
      if (secret.length === 0) continue;
      const encoded = encodeURIComponent(secret);
      variants.add(secret);
      variants.add(encoded);
      variants.add(encoded.replace(/%20/g, "+"));
    }
    this.secrets = [...variants];
  }

  /** Defence in depth: a caller that accidentally includes a key still cannot print it. */
  private clean(text: string): string {
    let cleaned = text;
    for (const secret of this.secrets) cleaned = cleaned.replaceAll(secret, "[redacted]");
    return cleaned;
  }

  private write(stream: "stdout" | "stderr", text: string): void {
    this.options[stream](this.clean(text));
  }

  success(result: CommandResult): void {
    // A stream wrote its documents as it ran; there is no closing document.
    if (result.silent === true) return;

    if (this.options.json) {
      this.write("stdout", `${JSON.stringify({ ok: true, data: result.data })}\n`);
      return;
    }

    if (result.always === true && result.text !== undefined) {
      this.write("stdout", `${result.text.replace(/\n$/, "")}\n`);
      return;
    }

    if (this.options.quiet) {
      const lines = result.quiet ?? [];
      if (lines.length > 0) this.write("stdout", `${lines.join("\n")}\n`);
      return;
    }

    if (result.text !== undefined) {
      this.write("stdout", `${result.text.replace(/\n$/, "")}\n`);
      return;
    }

    if (result.table !== undefined) {
      this.write("stdout", `${renderTable(result.table, this.options.color ?? false)}\n`);
      return;
    }

    this.write("stdout", `${JSON.stringify(result.data, null, 2)}\n`);
  }

  /**
   * One line on stdout for a command that writes while it runs. Redaction is
   * the same `clean` every other write uses, so a stream cannot leak a value a
   * table would have hidden.
   */
  emit(text: string): void {
    this.write("stdout", `${text.replace(/\n$/, "")}\n`);
  }

  failure(message: string, status: number): void {
    if (this.options.json) {
      this.write(
        "stderr",
        `${JSON.stringify({ ok: false, error: { message, status } })}\n`,
      );
      return;
    }

    const hint = status === 2 ? "\nRun 'freebootarr help' for usage." : "";
    this.write("stderr", `error: ${message}${hint}\n`);
  }
}
