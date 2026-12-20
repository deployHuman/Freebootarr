/**
 * Declarative indexer definitions: the route's five operations as commands.
 *
 * The commands speak HTTP only. `definitions add` reads the document the
 * operator names — a path, or `-` for stdin — and posts it unchanged; it never
 * reads the server's definitions directory, and the server validates before it
 * stores. Under `--dry-run` the shared client refuses to send, so the preview
 * shows the body and nothing is written.
 *
 * A probe that reaches the site and is refused answers 200 with `ok: false`.
 * That is a failed test, not a successful command: the command prints the
 * refusal's kind and reason and exits 1.
 *
 * `definitions list` publishes `broken` beside the rows. A stored file that no
 * longer validates is the thing an operator most needs to see, so it gets a
 * row with its first error rather than disappearing from the table.
 */

import type { CommandContext, CommandDefinition } from "../command.js";
import type {
  DefinitionRemovedResponse,
  DefinitionResponse,
  DefinitionSavedResponse,
  DefinitionSummaryView,
  DefinitionTestResponse,
  DefinitionsResponse,
} from "../api-types.js";
import { CliError, UsageError } from "../errors.js";
import { readFileText, requirePositional } from "./helpers.js";

const BASE = "/api/definitions";

function itemPath(id: string): string {
  return `${BASE}/${encodeURIComponent(id)}`;
}

/** A broken file is reported by path; its base name is the id it meant to have. */
function fileId(file: string): string {
  const name = file.split("/").pop() ?? file;
  return name.endsWith(".json") ? name.slice(0, -".json".length) : name;
}

function summaryCells(definition: DefinitionSummaryView): readonly unknown[] {
  return [
    definition.id,
    definition.name,
    definition.modes.join(", "),
    definition.categories.join(", "),
  ];
}

/**
 * The document as the operator wrote it. Only JSON syntax is checked here: the
 * schema belongs to the server, which refuses with a code per rule and writes
 * nothing.
 */
async function readDocument(context: CommandContext, source: string): Promise<unknown> {
  const fromStdin = source === "-";
  const text = fromStdin ? await context.readStdin() : await readFileText(source);

  if (text.trim().length === 0) {
    throw new UsageError(
      fromStdin ? "stdin is empty; expected a definition document" : `${source} is empty; expected a definition document`,
    );
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UsageError(fromStdin ? "stdin is not valid JSON" : `${source} is not valid JSON`);
  }
}

export const definitionsListCommand: CommandDefinition = {
  name: "definitions list",
  summary:
    "List declarative indexer definitions and every stored file that does not validate, with its first error.",
  mutates: false,
  endpoint: `GET ${BASE}`,
  args: [],
  example: "freebootarr definitions list --json",
  async run({ client }) {
    const payload = await client.get<DefinitionsResponse>(BASE);

    return {
      data: payload,
      table: {
        columns: ["id", "name", "modes", "categories", "status"],
        rows: [
          ...payload.definitions.map((definition) => [...summaryCells(definition), "ok"]),
          ...payload.broken.map((entry) => {
            const first = entry.errors[0];
            return [
              fileId(entry.file),
              "(broken file)",
              "",
              "",
              first === undefined ? "does not validate" : `${first.code}: ${first.message}`,
            ];
          }),
        ],
      },
      quiet: payload.definitions.map((definition) => definition.id),
    };
  },
};

export const definitionsShowCommand: CommandDefinition = {
  name: "definitions show",
  summary: "Print one definition's validated document, pretty-printed.",
  mutates: false,
  endpoint: "GET /api/definitions/:id",
  args: [
    {
      name: "id",
      required: true,
      type: "string",
      positional: true,
      description: "definition id",
    },
  ],
  example: "freebootarr definitions show my-site --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<DefinitionResponse>(itemPath(id));

    return {
      data: payload,
      text: JSON.stringify(payload.definition, null, 2),
      quiet: [payload.definition.id],
    };
  },
};

export const definitionsAddCommand: CommandDefinition = {
  name: "definitions add",
  summary:
    "Validate and store a definition document from a JSON file or stdin; --dry-run prints the request and stores nothing.",
  mutates: true,
  endpoint: `POST ${BASE}`,
  args: [
    {
      name: "file",
      required: true,
      type: "string",
      positional: true,
      description: "path to the JSON document, or - for stdin",
    },
  ],
  example: "freebootarr definitions add ./my-site.json --json",
  async run(context, args) {
    const source = requirePositional(args, 0, "file");
    const document = await readDocument(context, source);
    const payload = await context.client.request<DefinitionSavedResponse>("POST", BASE, {
      body: document,
    });

    return {
      data: payload,
      table: {
        columns: ["id", "name", "modes", "categories"],
        rows: [summaryCells(payload.definition)],
      },
      quiet: [payload.definition.id],
    };
  },
};

export const definitionsRemoveCommand: CommandDefinition = {
  name: "definitions remove",
  summary: "Delete a stored definition file; --dry-run prints the request and removes nothing.",
  mutates: true,
  endpoint: "DELETE /api/definitions/:id",
  args: [
    {
      name: "id",
      required: true,
      type: "string",
      positional: true,
      description: "definition id",
    },
  ],
  example: "freebootarr definitions remove my-site --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<DefinitionRemovedResponse>("DELETE", itemPath(id));

    return {
      data: payload,
      table: { columns: ["removed"], rows: [[payload.removed]] },
      quiet: [payload.removed],
    };
  },
};

export const definitionsTestCommand: CommandDefinition = {
  name: "definitions test",
  summary:
    "Make one request through a stored definition; a refusal from the site exits 1 with its kind and reason.",
  mutates: false,
  endpoint: "POST /api/definitions/:id/test",
  args: [
    {
      name: "id",
      required: true,
      type: "string",
      positional: true,
      description: "definition id",
    },
  ],
  example: "freebootarr definitions test my-site --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<DefinitionTestResponse>("POST", `${itemPath(id)}/test`);

    if (!payload.ok) {
      // The probe answered; the definition did not. A refusal from the site is
      // the failure the operator asked about, so it must not exit 0.
      throw new CliError(
        `definition ${id} failed its probe: ${payload.kind ?? "refused"} — ${payload.reason ?? "no reason reported"}`,
      );
    }

    return {
      data: payload,
      table: { columns: ["id", "answer"], rows: [[payload.id, "ok"]] },
      quiet: [payload.id],
    };
  },
};
