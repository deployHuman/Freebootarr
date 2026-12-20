/**
 * Logs are diagnostics, never the decision record. Retention can delete them,
 * which is why the CLI's `--quiet` uses the timestamp when a row has no id:
 * there is nothing stabler to print.
 */

import type { CommandDefinition } from "../command.js";
import type { LogCounts, LogsResponse } from "../api-types.js";

export const logsListCommand: CommandDefinition = {
  name: "logs list",
  summary: "List diagnostic log records, newest first.",
  mutates: false,
  endpoint: "GET /api/logs",
  args: [
    { name: "--level", required: false, type: "string", description: "exact level" },
    { name: "--min-level", required: false, type: "string", target: "minLevel" },
    { name: "--module", required: false, type: "string" },
    { name: "--run", required: false, type: "string", target: "runId" },
    { name: "--subject", required: false, type: "string", target: "subjectId" },
    { name: "--media-type", required: false, type: "string", target: "mediaType" },
    { name: "--since", required: false, type: "string" },
    { name: "--until", required: false, type: "string" },
    { name: "--limit", required: false, type: "number" },
    { name: "--offset", required: false, type: "number" },
  ],
  example: "freebootarr logs list --level error --limit 50 --json",
  async run({ client }, args) {
    const payload = await client.get<LogsResponse>("/api/logs", {
      level: args.string("--level"),
      minLevel: args.string("--min-level"),
      module: args.string("--module"),
      runId: args.string("--run"),
      subjectId: args.string("--subject"),
      mediaType: args.string("--media-type"),
      since: args.string("--since"),
      until: args.string("--until"),
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });

    return {
      data: payload,
      table: {
        columns: ["at", "level", "module", "message"],
        rows: payload.logs.map((record) => [
          record.at,
          record.level,
          record.module,
          record.message,
        ]),
      },
      quiet: payload.logs.map((record) =>
        record.id === undefined ? record.at : String(record.id),
      ),
    };
  },
};

export const logsStatsCommand: CommandDefinition = {
  name: "logs stats",
  summary: "Show log counts by level and module.",
  mutates: false,
  endpoint: "GET /api/logs/stats",
  args: [{ name: "--since", required: false, type: "string" }],
  example: "freebootarr logs stats --json",
  async run({ client }, args) {
    const payload = await client.get<LogCounts>("/api/logs/stats", {
      since: args.string("--since"),
    });
    const rows: (readonly [string, string, number])[] = [
      ["all", "total", payload.total],
    ];
    for (const [level, count] of Object.entries(payload.byLevel)) rows.push(["level", level, count]);
    for (const [module, count] of Object.entries(payload.byModule)) rows.push(["module", module, count]);

    return {
      data: payload,
      table: { columns: ["scope", "key", "count"], rows },
      quiet: [],
    };
  },
};
