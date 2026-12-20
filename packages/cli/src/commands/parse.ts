/**
 * Release-name parsing.
 *
 * The parser is pure and answers "why did it think this was season 2", which is
 * the question every import bug starts with. A name it cannot read is still a
 * successful request: the server answers 200 with `ok: false` and a reason, and
 * the CLI exits 0 with that reason in the payload. Only a transport failure is
 * an error.
 *
 * `handleParse` is mounted, so the command is live. A refusal from the parser
 * is a successful request with `ok: false`: exit 0, and the reason on stdout.
 */

import type { CommandDefinition } from "../command.js";
import type { ParseResponse } from "../api-types.js";
import { isRecord, keyValues, requirePositional } from "./helpers.js";

const PATH = "/api/parse";

export const parseCommand: CommandDefinition = {
  name: "parse",
  summary: "Parse one release name and show the evidence behind the result.",
  mutates: false,
  endpoint: `GET ${PATH}`,
  args: [
    {
      name: "name",
      required: true,
      type: "string",
      positional: true,
      description: "the release name, quoted",
    },
    {
      name: "--directory",
      required: false,
      type: "string",
      description: "containing folder, used as title context",
    },
    {
      name: "--season-folder",
      required: false,
      type: "number",
      target: "seasonFolder",
      description: "season number implied by the folder",
    },
  ],
  example: 'freebootarr parse "Show.S01E02.1080p.WEB-DL" --json',
  async run({ client }, args) {
    const payload = await client.get<ParseResponse>(PATH, {
      name: requirePositional(args, 0, "name"),
      directory: args.string("--directory"),
      seasonFolder: args.number("--season-folder"),
    });

    const release = isRecord(payload.release) ? payload.release : null;
    const rows: (readonly [string, unknown])[] = [
      ["ok", payload.ok],
      ["input.name", payload.input.name],
      ["title", release?.title ?? null],
      ["year", release?.year ?? null],
      ["seasons", release?.seasons ?? null],
      ["episodes", release?.episodes ?? null],
      ["confidence", payload.confidence ?? null],
      ["reason", payload.reason ?? null],
      ["detail", payload.detail ?? null],
    ];

    return {
      data: payload,
      table: keyValues(rows),
      quiet: [],
    };
  },
};
