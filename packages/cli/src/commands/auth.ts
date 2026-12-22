/**
 * `auth status`: is the guard on, and who is asking?
 *
 * One command, because the answer is one route. It is the terminal's version of
 * what the Settings → Server → Access panel shows, and the shape is the reason the route exists: a
 * client can ask before presenting a key, so "is auth enabled here" is an answer
 * rather than an inference from a 401.
 *
 * The command prints the switch, the derived actor, the scope the request used
 * and the caller's grants. A token census is only present when the caller may
 * enumerate, and the table says `not permitted` instead of `0` when it is not —
 * "no tokens" and "you may not look" are different answers.
 */

import type { CommandDefinition } from "../command.js";
import type { AuthStatusResponse } from "../api-types.js";
import { keyValues } from "./helpers.js";

const PATH = "/api/auth/status";

function censusCell(payload: AuthStatusResponse): string {
  const census = payload.tokens;
  if (census === null) return "not permitted";
  return `${census.active} active, ${census.expired} expired, ${census.revoked} revoked`;
}

export const authStatusCommand: CommandDefinition = {
  name: "auth status",
  summary:
    "Report whether a token is required, who this request is and which scope it used. Needs no key: the route answers before the guard.",
  mutates: false,
  endpoint: `GET ${PATH}`,
  args: [],
  example: "freebootarr auth status --json",
  async run({ client }) {
    const payload = await client.request<AuthStatusResponse>("GET", PATH);
    return {
      data: payload,
      table: keyValues([
        ["enabled", payload.enabled],
        ["authenticated", payload.authenticated],
        ["actor", payload.actor],
        ["scope", payload.scope ?? "—"],
        ["scopes", payload.scopes.length === 0 ? "—" : payload.scopes.join(", ")],
        ["tokens", censusCell(payload)],
      ]),
      quiet: [payload.actor],
    };
  },
};
