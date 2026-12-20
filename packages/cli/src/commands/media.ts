/**
 * Media scope as a command.
 *
 * `media list` is `GET /api/media` unchanged: one row per media type with the
 * enabled and acquisition switches, quality gate, wanted-domain ids registered
 * for it, the library and wanted counts, and how many settings leaves carry
 * its scope. The dashboard's setup card and its navigation read the same
 * route, so a scripted install and a clicked one cannot disagree about which
 * types are on or what quality gate applies.
 *
 * There is deliberately no `media enable` or `media disable`. The switch is the
 * setting `media.<type>.enabled`, and `settings set media.<type>.enabled
 * true|false` is the one write path; a second command for one value is the
 * duplication this repository forbids. The summary says so, because a reader
 * who expects `media enable` would otherwise read its absence as an oversight.
 */

import type { CommandDefinition } from "../command.js";
import type { MediaResponse } from "../api-types.js";

const BASE = "/api/media";

export const mediaListCommand: CommandDefinition = {
  name: "media list",
  summary:
    "Read one row per media type: its enabled and acquisition switches, quality gate, registered domains, library and wanted counts and settings leaves. The switches are written with settings set media.<type>.enabled|acquire true|false — there is no media enable and no second write path.",
  mutates: false,
  endpoint: `GET ${BASE}`,
  args: [],
  example: "freebootarr media list --json",
  async run({ client }) {
    const payload = await client.get<MediaResponse>(BASE);

    return {
      data: payload,
      table: {
        columns: ["type", "enabled", "acquire", "quality", "domains", "library", "wanted", "settings"],
        rows: payload.media.map((row) => [
          row.mediaType,
          row.enabled ? "yes" : "no",
          row.acquire === undefined ? "—" : row.acquire ? "yes" : "no",
          row.quality === undefined
            ? "—"
            : `${row.quality.profile}/${row.quality.cutoff}/${row.quality.upgradeAllowed ? "upgrade" : "keep"}`,
          row.domains.length === 0 ? "none" : row.domains.join(", "),
          row.library,
          row.wanted,
          row.settings,
        ]),
      },
      // The enabled types are the identifiers a pipeline needs; a disabled row
      // still exists, so its name is deliberately not printed here.
      quiet: payload.enabled,
    };
  },
};
