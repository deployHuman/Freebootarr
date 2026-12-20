import type { CommandDefinition } from "../../command.js";
import type {
  DiscoverableResponse,
  SetupGatewayDetectResponse,
  SetupNetworkResponse,
} from "../../api-types.js";

const BASE = "/api/setup";

/**
 * Which range to scan, and why the server thinks so.
 *
 * `setup scan` needs a target, and the target used to come from the operator's
 * memory of their own subnet. The dashboard now reads the suggestion, so this
 * command reads the same route: without it a terminal install would still have to
 * know the answer the browser is given for free.
 */
export const setupNetworkCommand: CommandDefinition = {
  name: "setup network",
  summary:
    "Which private range to scan and where the suggestion came from, so `setup scan` does not need a subnet from memory. It only reads.",
  mutates: false,
  endpoint: `GET ${BASE}/network`,
  args: [],
  example: "freebootarr setup network --json",
  async run({ client }) {
    const payload = await client.request<SetupNetworkResponse>("GET", `${BASE}/network`);
    const lines = [
      ...(payload.target === null
        ? [
            "no private range could be detected; pass one to `setup scan` by hand, " +
              "for example --target 192.168.1.0/24",
          ]
        : [`${payload.target}${payload.useful ? "" : "  (this server's own container network)"}`]),
      ...(payload.detail === null ? [] : [payload.detail]),
      // The same shortlist the dashboard's picker shows. A terminal install that
      // cannot see it would still be guessing the subnet from memory.
      ...(payload.commonTargets.length === 0
        ? []
        : [
            "common home networks:",
            ...payload.commonTargets.map((choice) => `  ${choice.target}  ${choice.label}`),
          ]),
    ];
    return {
      data: payload,
      text: lines.join("\n"),
      quiet: payload.target === null ? [] : [payload.target],
    };
  },
};

/**
 * Asking the router, over the same route the wizard's button calls.
 *
 * Consent is a flag because the probe connects to ten fixed addresses. It is not
 * a scan: no subnet is iterated, and the response lists every address it tried,
 * so a terminal user can see what was touched even when nothing answered.
 */
export const setupDetectCommand: CommandDefinition = {
  name: "setup detect",
  summary:
    "Connect to the addresses home routers usually use and print the range that answered. Requires --consent; only that fixed list is probed.",
  mutates: false,
  endpoint: `POST ${BASE}/network/detect`,
  args: [
    {
      name: "--consent",
      required: true,
      type: "boolean",
      description: "must be given: the check connects to the usual router addresses",
    },
  ],
  example: "freebootarr setup detect --consent --json",
  async run({ client }, args) {
    const payload = await client.request<SetupGatewayDetectResponse>(
      "POST",
      `${BASE}/network/detect`,
      { body: { consent: args.boolean("--consent") === true } },
    );
    const lines =
      payload.target === null
        ? [
            payload.summary,
            ...payload.commonTargets.map((choice) => `  ${choice.target}  ${choice.label}`),
          ]
        : [payload.summary];
    return {
      data: payload,
      text: lines.join("\n"),
      quiet: payload.target === null ? [] : [payload.target],
    };
  },
};

/**
 * What a scan can recognise, so a person knows what to look for.
 *
 * Same route the picker reads. Without it, a terminal install would have to guess
 * which apps this build can find — and a picker that guesses is how the dashboard
 * ended up with its own list that could not offer Sonarr.
 */
export const setupDiscoverableCommand: CommandDefinition = {
  name: "setup discoverable",
  summary:
    "What a scan can recognise, and which of those this build can actually add. It only reads, so there is no --dry-run.",
  mutates: false,
  endpoint: `GET ${BASE}/discoverable`,
  args: [],
  example: "freebootarr setup discoverable --json",
  async run({ client }) {
    const payload = await client.request<DiscoverableResponse>("GET", `${BASE}/discoverable`);
    const lines = payload.apps.map(
      (app) =>
        `${app.label.padEnd(28)} ${app.kind}` +
        (app.addable ? "  add it from here" : "  recognised, nothing to add yet"),
    );
    return {
      data: { ...payload, count: payload.apps.length },
      text: lines.join("\n"),
      quiet: payload.apps.filter((app) => app.addable).map((app) => app.id),
    };
  },
};
