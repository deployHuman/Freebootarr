/**
 * Contract checks an adapter must pass before it is trusted with grabs.
 *
 * Returning violations instead of asserting keeps this usable from any test
 * runner, including a plugin author's own suite. A violation is a bug in the
 * adapter, never a reason for the manager to special-case a client.
 */

import {
  ClientError,
  clientItem,
  requireProtocol,
  type DownloadClient,
} from "./types.js";
import { messageOf } from "../errors.js";

export interface ClientViolation {
  check: string;
  message: string;
}

export interface CheckClientOptions {
  /** Read-only clients skip add, duplicate and remove checks. */
  readOnly?: boolean;
  /** Overrides the link used for the add cycle. */
  link?: string;
  /** An id the client cannot hold, used to prove null means absent. */
  missingId?: string;
}

const DEFAULT_LINK =
  "magnet:?xt=urn:btih:0000000000000000000000000000000000000000&dn=conformance";
const DEFAULT_MISSING = "freebootarr-conformance-missing";

function record(violations: ClientViolation[], check: string, error: unknown): void {
  violations.push({ check, message: messageOf(error) });
}

function expectItem(violations: ClientViolation[], check: string, item: unknown): void {
  try {
    clientItem(item as Parameters<typeof clientItem>[0]);
  } catch (error) {
    record(violations, check, error);
  }
}

export async function checkClient(
  client: DownloadClient,
  options: CheckClientOptions = {},
): Promise<ClientViolation[]> {
  const violations: ClientViolation[] = [];

  if (typeof client.id !== "string" || client.id.trim().length === 0) {
    violations.push({ check: "id", message: "id must be a non-empty string" });
  }
  try {
    requireProtocol(client.protocol);
  } catch (error) {
    record(violations, "protocol", error);
  }

  try {
    await client.test();
  } catch (error) {
    // An unreachable client fails conformance whichever error type it used;
    // the message says which so an adapter bug stays visible.
    record(
      violations,
      "test",
      ClientError.is(error)
        ? `test() rejected with ${error.kind}: ${error.message}`
        : `test() rejected with a non-ClientError: ${messageOf(error)}`,
    );
  }

  try {
    const listed = await client.list();
    if (!Array.isArray(listed)) throw new TypeError("list() must return an array");
    listed.forEach((item, index) => expectItem(violations, `list[${index}]`, item));
  } catch (error) {
    record(violations, "list", error);
  }

  try {
    const missing = await client.get(options.missingId ?? DEFAULT_MISSING);
    if (missing !== null) {
      violations.push({
        check: "get-missing",
        message: "get() must return null for an unknown id, not an item",
      });
    }
  } catch (error) {
    record(violations, "get-missing", error);
  }

  if (options.readOnly === true) return violations;

  const link = options.link ?? DEFAULT_LINK;
  let addedId: string | null = null;

  try {
    const first = await client.add({ link, name: "conformance" });
    if (typeof first.id !== "string" || first.id.trim().length === 0) {
      throw new TypeError("add() returned an empty id");
    }
    addedId = first.id;

    const stored = await client.get(first.id);
    if (stored === null) {
      violations.push({
        check: "add-get",
        message: "an added job is not retrievable by its returned id",
      });
    } else {
      expectItem(violations, "add-get", stored);
      if (stored.id !== first.id) {
        violations.push({
          check: "add-get",
          message: `get() returned ${stored.id} for added job ${first.id}`,
        });
      }
    }

    const second = await client.add({ link, name: "conformance" });
    if (second.id !== first.id) {
      violations.push({
        check: "add-duplicate",
        message: `a second add of one link created ${second.id}; expected ${first.id}`,
      });
    }
    if (second.duplicate !== true) {
      violations.push({
        check: "add-duplicate",
        message: "a second add of one link must report duplicate: true",
      });
    }
  } catch (error) {
    record(violations, "add", error);
  }

  if (addedId !== null) {
    try {
      await client.remove(addedId);
      if ((await client.get(addedId)) !== null) {
        violations.push({
          check: "remove",
          message: "get() still returns the job after remove()",
        });
      }
      await client.remove(addedId);
    } catch (error) {
      record(violations, "remove", error);
    }
  }

  return violations;
}
