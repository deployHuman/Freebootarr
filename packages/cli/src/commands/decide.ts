/**
 * The comparator, as data.
 *
 * `/api/evaluate` answers "what would happen to this candidate"; this answers
 * "which rule was consulted first". Both read the same `COMPARATOR_STEPS`, so
 * the order cannot be described in one place and applied in another.
 *
 * `app.ts` does not mount `handleDecide` yet, so the command refuses before
 * sending; `commands --json` reports it as unavailable and says why.
 */

import type { CommandDefinition } from "../command.js";
import type { ComparatorResponse } from "../api-types.js";

const PATH = "/api/decide/comparator";

export const decideComparatorCommand: CommandDefinition = {
  name: "decide comparator",
  summary: "Show the comparator order that decides between two candidates.",
  mutates: false,
  endpoint: `GET ${PATH}`,
  args: [],
  example: "freebootarr decide comparator --json",
  async run({ client }) {
    const payload = await client.get<ComparatorResponse>(PATH);
    return {
      data: payload,
      table: {
        columns: ["index", "step"],
        rows: payload.steps.map((entry) => [entry.index, entry.step]),
      },
      quiet: payload.steps.map((entry) => entry.step),
    };
  },
};
