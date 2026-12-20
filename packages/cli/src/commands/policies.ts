/**
 * Policies are assembled in the server process, so the CLI only reads them.
 * There is no per-media route: `show` filters the same payload the list reads,
 * which keeps one endpoint and one answer.
 */

import type { CommandDefinition } from "../command.js";
import type { MediaPolicyView, PoliciesResponse } from "../api-types.js";
import { CliError } from "../errors.js";
import { keyValues, requirePositional } from "./helpers.js";

function policyRows(policy: MediaPolicyView): (readonly [string, unknown])[] {
  return [
    ["mediaType", policy.mediaType],
    ["activeRater", policy.activeRater],
    ["raters", policy.raters],
    ["scorers", policy.scorers],
    ["validators", policy.validators],
  ];
}

export const policiesListCommand: CommandDefinition = {
  name: "policies list",
  summary: "List the active rater, scorers and validators registered per media type.",
  mutates: false,
  endpoint: "GET /api/policies",
  args: [],
  example: "freebootarr policies list --json",
  async run({ client }) {
    const payload = await client.get<PoliciesResponse>("/api/policies");
    return {
      data: payload,
      table: {
        columns: ["mediaType", "activeRater", "raters", "scorers", "validators"],
        rows: payload.policies.map((policy) => [
          policy.mediaType,
          policy.activeRater ?? "",
          policy.raters.length,
          policy.scorers.length,
          policy.validators.length,
        ]),
      },
      quiet: payload.policies.map((policy) => policy.mediaType),
    };
  },
};

export const policiesShowCommand: CommandDefinition = {
  name: "policies show",
  summary: "Show one media type's rater, scorers and validators.",
  mutates: false,
  endpoint: "GET /api/policies",
  args: [
    {
      name: "mediaType",
      required: true,
      type: "string",
      positional: true,
      description: "music, movie or tv",
    },
  ],
  example: "freebootarr policies show tv --json",
  async run({ client }, args) {
    const mediaType = requirePositional(args, 0, "mediaType");
    const payload = await client.get<PoliciesResponse>("/api/policies");
    const policy = payload.policies.find((entry) => entry.mediaType === mediaType);
    if (policy === undefined) throw new CliError(`no policy for media type ${mediaType}`, 404);

    return {
      data: policy,
      table: keyValues(policyRows(policy)),
      quiet: [policy.mediaType],
    };
  },
};
