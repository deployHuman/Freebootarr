/**
 * Sites: the read surface the dashboard's Sites page uses, as a command.
 *
 * `sites list` is the list route. `--capabilities` adds the snapshot the
 * process already holds for each row — its freshness, limits, declared
 * parameters and whether the tracker can page — and it is the only flag here
 * that may read a caps document from a tracker, on a cold miss. Without it the
 * command never reaches a tracker, exactly like the route.
 *
 * `--json` is the wire payload unchanged, so an agent filters rows itself
 * rather than parsing the table.
 */

import type { CommandDefinition } from "../command.js";
import type { SiteRow, SitesResponse } from "../api-types.js";
import { UsageError } from "../errors.js";

const BASE = "/api/sites";

function statusCell(row: SiteRow): string {
  const report = row.capabilitiesStatus;
  if (report === undefined) return "not asked";
  if (report.status === "none") return "none";
  if (report.fetchedAt === null) return report.status;
  const ageSeconds = Math.round(Math.max(0, Date.now() - report.fetchedAt) / 1000);
  return `${report.status} ${ageSeconds}s`;
}

function paginationCell(row: SiteRow): string {
  return row.capabilitiesStatus?.capabilities?.pagination ?? "";
}

function settingsCell(row: SiteRow): string {
  const mappings = row.settings.pathMappings;
  const extra = Array.isArray(mappings) && mappings.length > 0 ? `, ${mappings.length} path map(s)` : "";
  return `${row.implementation}${row.requiresDefinition ? ", needs a definition" : ""}${extra}`;
}

export const sitesListCommand: CommandDefinition = {
  name: "sites list",
  summary:
    "List site rows; --capabilities adds each row's cached capability snapshot (the only mode that may reach a tracker, on a cold miss).",
  mutates: false,
  endpoint: `GET ${BASE}`,
  args: [
    {
      name: "--capabilities",
      required: false,
      type: "boolean",
      description: "include each row's last-known-good capability snapshot and its freshness",
    },
    {
      name: "--enabled",
      required: false,
      type: "string",
      description: "true or false; omit for both",
    },
    {
      name: "--include-archived",
      required: false,
      type: "boolean",
      description: "include archived rows",
    },
  ],
  example: "freebootarr sites list --capabilities --json",
  async run({ client }, args) {
    const enabledText = args.string("--enabled");
    if (enabledText !== undefined && enabledText !== "true" && enabledText !== "false") {
      throw new UsageError("--enabled must be true or false");
    }
    const payload = await client.get<SitesResponse>(BASE, {
      capabilities: args.boolean("--capabilities") === true ? "true" : undefined,
      enabled: enabledText,
      includeArchived: args.boolean("--include-archived") === true ? "true" : undefined,
    });

    return {
      data: payload,
      table: {
        columns: ["id", "name", "enabled", "protocol", "caps", "paging", "implementation"],
        rows: payload.sites.map((row) => [
          row.id,
          row.name,
          row.enabled ? "yes" : "no",
          row.protocol ?? "",
          statusCell(row),
          paginationCell(row),
          settingsCell(row),
        ]),
      },
      quiet: payload.sites.map((row) => row.id),
    };
  },
};
