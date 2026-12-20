#!/usr/bin/env node
/**
 * argv parsing, dispatch and exit codes.
 *
 * The dispatcher is intentionally boring: find the longest registered command
 * name, parse its declared arguments, build one client, call one run function.
 * Anything that is not in `registry.ts` cannot reach the network.
 */

import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { CommandDefinition, ParsedArgs, ArgValue } from "./command.js";
import { ParsedArgs as Args } from "./command.js";
import { ApiClient, DEFAULT_API_URL, DEFAULT_TIMEOUT_MS, DryRunError } from "./client.js";
import { CliError, ApiError, UnreachableError, UsageError } from "./errors.js";
import { GLOBAL_OPTIONS, SECRET_OPTION_NAMES } from "./globals.js";
import { Output } from "./output.js";
import { COMMANDS, commandsUnder, findCommand } from "./registry.js";
import { commandHelpResult, rootHelpResult } from "./commands/meta.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: Readonly<Record<string, string | undefined>>;
  readStdin: () => Promise<string>;
  color: boolean;
}

async function readAllStdin(): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of process.stdin as AsyncIterable<unknown>) {
    if (chunk instanceof Uint8Array) chunks.push(chunk);
    else if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
    else throw new CliError("stdin produced a value that is not text");
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createIo(): CliIo {
  return {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    env: process.env,
    readStdin: readAllStdin,
    color:
      process.stdout.isTTY === true &&
      !("NO_COLOR" in process.env) &&
      process.env.TERM !== "dumb",
  };
}

function rawBoolean(argv: readonly string[], name: string): boolean {
  for (const token of argv) {
    if (token === name) return true;
    if (token.startsWith(`${name}=`)) return token.slice(name.length + 1) === "true";
  }
  return false;
}

/**
 * A secret must be redactable even when parsing fails before the flags are
 * read, so the raw argv is scanned rather than the parsed arguments.
 *
 * `--api-key`, `--secret` and `--source-key` are the flags that carry one. A
 * provider secret is written `field=value`, so both the whole token and the
 * value after the first `=` are redacted: the listener sees the submitted text
 * in the same process, and a server that echoed it back would otherwise print
 * it.
 */
function rawSecrets(argv: readonly string[], env: CliIo["env"]): string[] {
  const found: string[] = [];

  const add = (value: string): void => {
    const equals = value.indexOf("=");
    found.push(value);
    if (equals > 0 && equals < value.length - 1) found.push(value.slice(equals + 1));
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) continue;
    for (const name of SECRET_OPTION_NAMES) {
      if (token === name) {
        const value = argv[index + 1];
        if (value !== undefined && !value.startsWith("--")) add(value);
      } else if (token.startsWith(`${name}=`)) {
        const value = token.slice(name.length + 1);
        if (value.length > 0) add(value);
      }
    }
  }

  const envKey = env.FREEBOOTARR_API_KEY;
  if (envKey !== undefined && envKey.length > 0) found.push(envKey);
  const backupPassphrase = env.FREEBOOTARR_BACKUP_PASSPHRASE;
  if (backupPassphrase !== undefined && backupPassphrase.length > 0) found.push(backupPassphrase);
  return found;
}

interface SplitArgv {
  leading: string[];
  rest: string[];
}

/**
 * Consume global options before the command name.
 *
 * Command options may appear after the command only; that keeps the command
 * name unambiguous without a second grammar.
 */
function splitLeadingGlobals(argv: readonly string[]): SplitArgv {
  const leading: string[] = [];
  let index = 0;

  while (index < argv.length) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "-h") {
      leading.push(token);
      index += 1;
      continue;
    }
    if (!token.startsWith("--")) break;

    const name = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
    const spec = GLOBAL_OPTIONS.find((option) => option.name === name);
    if (spec === undefined) break;

    leading.push(token);
    index += 1;
    if (spec.type !== "boolean" && !token.includes("=") && index < argv.length) {
      const value = argv[index];
      if (value !== undefined) {
        leading.push(value);
        index += 1;
      }
    }
  }

  return { leading, rest: argv.slice(index) };
}

interface ParseSpecs {
  options: Map<string, { type: "string" | "number" | "boolean"; repeatable?: boolean }>;
  positionals: { name: string; required: boolean }[];
}

function specsFor(definition: CommandDefinition): ParseSpecs {
  const options = new Map<string, { type: "string" | "number" | "boolean"; repeatable?: boolean }>();
  for (const option of GLOBAL_OPTIONS) options.set(option.name, { type: option.type });

  const positionals: { name: string; required: boolean }[] = [];
  for (const arg of definition.args) {
    if (arg.positional === true) {
      positionals.push({ name: arg.name, required: arg.required });
    } else {
      options.set(arg.name, { type: arg.type, repeatable: arg.repeatable === true });
    }
  }

  return { options, positionals };
}

function parseTokens(
  tokens: readonly string[],
  definition: CommandDefinition,
): ParsedArgs {
  const specs = specsFor(definition);
  const values = new Map<string, ArgValue | readonly string[]>();
  const positionals: string[] = [];
  let terminated = false;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;

    if (terminated) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      terminated = true;
      continue;
    }
    if (token === "-h") {
      values.set("--help", true);
      continue;
    }
    if (token.startsWith("--")) {
      const equals = token.indexOf("=");
      const name = equals === -1 ? token : token.slice(0, equals);
      const spec = specs.options.get(name);
      if (spec === undefined) throw new UsageError(`unknown option ${name}`);

      if (spec.type === "boolean") {
        if (equals === -1) {
          values.set(name, true);
        } else {
          const raw = token.slice(equals + 1);
          if (raw !== "true" && raw !== "false") {
            throw new UsageError(`${name} must be true or false`);
          }
          values.set(name, raw === "true");
        }
        continue;
      }

      let raw: string;
      if (equals !== -1) {
        raw = token.slice(equals + 1);
      } else {
        const next = tokens[index + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new UsageError(`${name} requires a value`);
        }
        raw = next;
        index += 1;
      }
      if (spec.repeatable === true) {
        const current = values.get(name);
        const list: readonly string[] = Array.isArray(current) ? (current as readonly string[]) : [];
        values.set(name, [...list, raw]);
      } else {
        values.set(name, raw);
      }
      continue;
    }
    if (token.startsWith("-") && token.length > 1 && !/^-\d/.test(token)) {
      throw new UsageError(`unknown option ${token}`);
    }
    positionals.push(token);
  }

  for (const arg of definition.args) {
    if (arg.positional !== true && arg.required && !values.has(arg.name)) {
      throw new UsageError(`missing required option ${arg.name}`);
    }
  }

  if (definition.variadic !== true && positionals.length > specs.positionals.length) {
    const extra = positionals[specs.positionals.length];
    throw new UsageError(`unexpected argument "${extra ?? ""}"`);
  }
  for (let index = 0; index < specs.positionals.length; index += 1) {
    const spec = specs.positionals[index];
    if (spec === undefined) continue;
    if (spec.required && positionals[index] === undefined) {
      throw new UsageError(`missing required argument <${spec.name}>`);
    }
  }

  return new Args(values, positionals);
}

function normalizeApiUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new UsageError("--api-url must be an absolute http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UsageError("--api-url must be an absolute http(s) URL");
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new UsageError("--api-url must not contain a query string or fragment");
  }
  return value;
}

interface Invocation {
  definition: CommandDefinition;
  args: ParsedArgs;
  json: boolean;
  quiet: boolean;
  help: boolean;
  dryRun: boolean;
  apiUrl: string;
  apiKey: string | undefined;
  timeoutMs: number;
}

type ParsedInvocation =
  | { kind: "root-help"; json: boolean; quiet: boolean }
  | ({ kind: "command" } & Invocation);

function parseInvocation(argv: readonly string[], env: CliIo["env"]): ParsedInvocation {
  const { leading, rest } = splitLeadingGlobals(argv);

  if (rest.length === 0) {
    if (leading.includes("-h") || leading.includes("--help") || argv.length === 0) {
      return {
        kind: "root-help",
        json: rawBoolean(argv, "--json"),
        quiet: rawBoolean(argv, "--quiet"),
      };
    }
    throw new UsageError("no command given");
  }

  const match = findCommand(rest);
  if (match === null) {
    const first = rest[0] ?? "";
    if (first.startsWith("-")) throw new UsageError(`unknown option ${first}`);
    const group = commandsUnder(first);
    if (group.length > 0) {
      const names = group.map((command) => command.name).join(", ");
      throw new UsageError(`"${first}" needs a subcommand: ${names}`);
    }
    throw new UsageError(`unknown command "${first}"`);
  }

  const tokens = [...leading, ...rest.slice(match.consumed)];
  const args = parseTokens(tokens, match.definition);

  const timeoutMs = args.number("--timeout") ?? DEFAULT_TIMEOUT_MS;
  if (timeoutMs <= 0) throw new UsageError("--timeout must be a positive number of milliseconds");

  return {
    kind: "command",
    definition: match.definition,
    args,
    json: args.boolean("--json"),
    quiet: args.boolean("--quiet"),
    help: args.boolean("--help"),
    dryRun: args.boolean("--dry-run"),
    apiUrl: normalizeApiUrl(args.string("--api-url") ?? DEFAULT_API_URL),
    apiKey: args.string("--api-key") ?? env.FREEBOOTARR_API_KEY,
    timeoutMs,
  };
}

function exitCodeFor(error: unknown): { exit: number; status: number; message: string } {
  if (error instanceof UsageError) {
    return { exit: 2, status: error.status, message: error.message };
  }
  if (error instanceof UnreachableError) {
    return { exit: 3, status: error.status, message: error.message };
  }
  if (error instanceof ApiError) {
    return { exit: 1, status: error.status, message: withDetails(error) };
  }
  if (error instanceof CliError) {
    return { exit: 1, status: error.status, message: error.message };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { exit: 1, status: 0, message: message.length === 0 ? "unexpected error" : message };
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = createIo(),
): Promise<number> {
  const secrets = rawSecrets(argv, io.env);
  const makeOutput = (json: boolean, quiet: boolean): Output =>
    new Output({
      stdout: io.stdout,
      stderr: io.stderr,
      json,
      quiet,
      color: io.color,
      secrets,
    });

  let output = makeOutput(rawBoolean(argv, "--json"), rawBoolean(argv, "--quiet"));
  let activeEndpoint: string | null = null;

  try {
    const invocation = parseInvocation(argv, io.env);

    if (invocation.kind === "root-help") {
      output = makeOutput(invocation.json, invocation.quiet);
      output.success(rootHelpResult(COMMANDS));
      return 0;
    }

    output = makeOutput(invocation.json, invocation.quiet);
    activeEndpoint = invocation.definition.endpoint;

    if (invocation.help) {
      output.success(commandHelpResult(invocation.definition));
      return 0;
    }

    const client = new ApiClient({
      baseUrl: invocation.apiUrl,
      ...(invocation.apiKey === undefined ? {} : { apiKey: invocation.apiKey }),
      timeoutMs: invocation.timeoutMs,
      dryRun: invocation.dryRun,
    });

    const result = await invocation.definition.run(
      {
        client,
        readStdin: io.readStdin,
        commands: COMMANDS,
        dryRun: invocation.dryRun,
        json: invocation.json,
        quiet: invocation.quiet,
        emit: (text) => output.emit(text),
      },
      invocation.args,
    );
    output.success(result);
    return 0;
  } catch (error) {
    if (error instanceof DryRunError) {
      const { method, path, query, body } = error.preview;
      const data = {
        dryRun: true,
        method,
        path,
        ...(query === undefined ? {} : { query }),
        ...(body === undefined ? {} : { body }),
      };
      const queryText =
        query === undefined
          ? ""
          : Object.entries(query)
              .map(
                ([name, value]) =>
                  `query.${name}: ${Array.isArray(value) ? value.join(", ") : String(value)}`,
              )
              .join("\n") + "\n";
      const text =
        `DRY RUN ${method} ${path}\n` +
        queryText +
        (body === undefined ? "" : JSON.stringify(body, null, 2));
      output.success({ data, text, always: true, quiet: [] });
      return 0;
    }

    const mapped = exitCodeFor(error);
    const routeMissing =
      error instanceof ApiError &&
      error.status === 404 &&
      /^not found$/i.test(error.message) &&
      activeEndpoint !== null;
    output.failure(
      routeMissing
        ? `the server did not match ${activeEndpoint} (HTTP 404); it may be older than this CLI`
        : mapped.message,
      mapped.status,
    );
    return mapped.exit;
  }
}

/**
 * An API refusal, with the server's structured detail appended when it sent one.
 *
 * A refusal that names nothing is not actionable: the definition validator has 22
 * codes, and "the definition was refused; nothing was written" is the envelope's
 * summary, not the reason. Each detail is rendered as `field: message (code)`, in
 * the order the server listed them, and the message is unchanged when there is no
 * detail — so this cannot change an existing output.
 */
function withDetails(error: ApiError): string {
  const details = error.details;
  if (!Array.isArray(details) || details.length === 0) return error.message;
  const lines = details.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return String(entry);
    const record = entry as { field?: unknown; code?: unknown; message?: unknown };
    const field = typeof record.field === "string" && record.field.length > 0 ? record.field : "(root)";
    const message =
      typeof record.message === "string"
        ? record.message
        : typeof record.code === "string"
          ? record.code
          : "refused";
    const code = typeof record.code === "string" ? ` (${record.code})` : "";
    return `  ${field}: ${message}${code}`;
  });
  return `${error.message}\n${lines.join("\n")}`;
}

function isDirectInvocation(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    // npm links the bin to a symlink; argv[1] keeps that path while
    // import.meta.url is the real file, so compare real paths.
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
