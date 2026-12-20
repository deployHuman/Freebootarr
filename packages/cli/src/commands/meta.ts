/**
 * The discovery commands. `commands` is the machine-readable registry; `help`
 * is the same table rendered for a person. Neither touches the network, which
 * is what lets an agent learn the surface before a server exists.
 */

import type {
  ArgSpec,
  CommandDefinition,
  CommandResult,
  TableSpec,
} from "../command.js";
import { UsageError } from "../errors.js";
import { EXIT_CODES, GLOBAL_OPTIONS } from "../globals.js";

export interface ArgManifest {
  name: string;
  required: boolean;
  type: ArgSpec["type"];
  positional?: true;
  repeatable?: true;
  description?: string;
}

export interface CommandManifest {
  name: string;
  summary: string;
  mutates: boolean;
  args: ArgManifest[];
  example: string;
  usage: string;
  /** Exact server route(s); null for local commands. */
  endpoint: string | null;
  /** False when the route does not exist on the server yet. */
  available: boolean;
  unavailableReason?: string;
}

export function argManifest(arg: ArgSpec): ArgManifest {
  return {
    name: arg.name,
    required: arg.required,
    type: arg.type,
    ...(arg.positional === true ? { positional: true as const } : {}),
    ...(arg.repeatable === true ? { repeatable: true as const } : {}),
    ...(arg.description === undefined ? {} : { description: arg.description }),
  };
}

export function usageOf(command: CommandDefinition): string {
  const parts = [`freebootarr ${command.name}`];
  for (const arg of command.args) {
    if (arg.positional === true) {
      parts.push(arg.required ? `<${arg.name}>` : `[<${arg.name}>]`);
    } else if (arg.type === "boolean") {
      parts.push(arg.required ? arg.name : `[${arg.name}]`);
    } else {
      const repeat = arg.repeatable === true ? "..." : "";
      parts.push(
        arg.required
          ? `${arg.name} <${arg.type}>${repeat}`
          : `[${arg.name} <${arg.type}>${repeat}]`,
      );
    }
  }
  if (command.variadic === true) parts.push("[...]");
  parts.push("[options]");
  return parts.join(" ");
}

export function commandManifest(command: CommandDefinition): CommandManifest {
  return {
    name: command.name,
    summary: command.summary,
    mutates: command.mutates,
    args: command.args.map(argManifest),
    example: command.example,
    usage: usageOf(command),
    endpoint: command.endpoint,
    available: command.available !== false,
    ...(command.unavailableReason === undefined
      ? {}
      : { unavailableReason: command.unavailableReason }),
  };
}

function pad(value: string, width: number): string {
  return value.padEnd(width, " ");
}

function commandLines(commands: readonly CommandDefinition[]): string[] {
  const width = Math.max(...commands.map((command) => command.name.length), 1);
  return commands.map((command) => `  ${pad(command.name, width)}  ${command.summary}`);
}

function globalLines(): string[] {
  const width = Math.max(...GLOBAL_OPTIONS.map((option) => option.name.length), 1);
  return GLOBAL_OPTIONS.map(
    (option) => `  ${pad(option.name, width)}  ${option.description ?? ""}`,
  );
}

export function renderRootHelp(commands: readonly CommandDefinition[]): string {
  const lines = [
    "freebootarr — thin client over the Freebootarr HTTP API",
    "",
    "Usage:",
    "  freebootarr <command> [options]",
    "  freebootarr help <command>",
    "  freebootarr commands --json",
    "",
    "Commands:",
    ...commandLines(commands),
    "",
    "Global options:",
    ...globalLines(),
    "",
    "Auth:",
    "  --api-key or FREEBOOTARR_API_KEY. The key is sent as ?apikey= and is never printed.",
    "",
    "Exit codes:",
    ...EXIT_CODES.map((entry) => `  ${entry.code}  ${entry.meaning}`),
    "",
    "Examples:",
    "  freebootarr health --json",
    "  freebootarr decisions list --limit 5 --json",
    "  freebootarr settings set logging.level debug",
    "  freebootarr commands --json",
  ];
  return lines.join("\n");
}

export function renderCommandHelp(command: CommandDefinition): string {
  const lines = [
    command.name,
    `  ${command.summary}`,
    "",
    `Usage: ${usageOf(command)}`,
    `Mutates: ${command.mutates ? "yes" : "no"}`,
    `Endpoint: ${command.endpoint ?? "local (no server request)"}`,
    ...(command.available === false
      ? [`Unavailable: ${command.unavailableReason ?? "the server has no route for this command yet"}`]
      : []),
    "",
    "Arguments:",
  ];

  if (command.args.length === 0) {
    lines.push("  none");
  } else {
    for (const arg of command.args) {
      const shape = arg.positional === true ? `<${arg.name}>` : arg.name;
      const required = arg.required ? "required" : "optional";
      const description = arg.description === undefined ? "" : `  ${arg.description}`;
      lines.push(`  ${pad(shape, 22)} ${pad(arg.type, 8)} ${required}${description}`);
    }
  }

  lines.push(
    "",
    "Global options:",
    ...globalLines(),
    "",
    `Example: ${command.example}`,
  );
  return lines.join("\n");
}

export function rootHelpResult(commands: readonly CommandDefinition[]): CommandResult {
  return {
    data: rootData(commands),
    text: renderRootHelp(commands),
    quiet: [],
  };
}

export function commandHelpResult(command: CommandDefinition): CommandResult {
  return {
    data: { command: commandManifest(command) },
    text: renderCommandHelp(command),
    quiet: [command.name],
  };
}

function rootData(commands: readonly CommandDefinition[]): unknown {
  return {
    commands: commands.map(commandManifest),
    globalOptions: GLOBAL_OPTIONS.map(argManifest),
    exitCodes: EXIT_CODES,
  };
}

export const commandsCommand: CommandDefinition = {
  name: "commands",
  summary: "List every command, its arguments, route, whether it mutates, and an example.",
  mutates: false,
  endpoint: null,
  args: [],
  example: "freebootarr commands --json",
  run({ commands }) {
    return {
      data: rootData(commands),
      table: {
        columns: ["command", "mutates", "available", "summary"],
        rows: commands.map((command) => [
          command.name,
          command.mutates ? "yes" : "no",
          command.available === false ? "no" : "yes",
          command.summary,
        ]),
      },
      quiet: commands.map((command) => command.name),
    };
  },
};

export const helpCommand: CommandDefinition = {
  name: "help",
  summary: "Print help for the CLI or one command, including its example.",
  mutates: false,
  endpoint: null,
  args: [
    {
      name: "command",
      required: false,
      type: "string",
      positional: true,
      description: "for example: decisions list",
    },
  ],
  example: "freebootarr help decisions list",
  variadic: true,
  run({ commands }, args): CommandResult {
    const target = args.positionals.join(" ").trim();
    if (target.length === 0) {
      return {
        data: rootData(commands),
        text: renderRootHelp(commands),
        quiet: [],
      };
    }

    const exact = commands.find((command) => command.name === target);
    if (exact !== undefined) {
      return {
        data: { command: commandManifest(exact) },
        text: renderCommandHelp(exact),
        quiet: [exact.name],
      };
    }

    const group = commands.filter((command) => command.name.startsWith(`${target} `));
    if (group.length > 0) {
      const table: TableSpec = {
        columns: ["command", "mutates", "available", "summary"],
        rows: group.map((command) => [
          command.name,
          command.mutates ? "yes" : "no",
          command.available === false ? "no" : "yes",
          command.summary,
        ]),
      };
      return {
        data: { commands: group.map(commandManifest) },
        text: [`Commands under ${target}:`, ...commandLines(group)].join("\n"),
        table,
        quiet: group.map((command) => command.name),
      };
    }

    throw new UsageError(`unknown command "${target}"`);
  },
};
