/**
 * Declarative indexer definitions over HTTP: list, read, write, remove, probe.
 *
 * A definition is an execution surface, so the route's job is to be the narrowest
 * door onto it. It validates before it stores (the store validates again), it
 * refuses to *read* a document the interpreter would not accept, and its probe is
 * the only thing that ever asks a definition to make a request — one request, from
 * the definition the operator just saved, with the result reported rather than
 * cached.
 *
 * `POST /api/definitions/:id/test` is not a search: it proves the endpoint answers
 * with the shape the definition's `rows.at` expects and reports why when it does
 * not. A definition that cannot answer is a document with a mistake in it, and the
 * refusal names the field at write time and the response at probe time.
 *
 * A router module like `media.ts` and `held.ts`: `handleDefinitions` returns true
 * when it handled the request and false otherwise. Every effect is injected, so the
 * route's spec drives it over an object literal and never touches the state
 * directory.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFINITION_MAX_BYTES,
  DefinitionIndexer,
  IndexerError,
  getDefinition,
  listDefinitions,
  removeDefinition,
  saveDefinition,
  type DefinitionRead,
  type DefinitionRefusal,
  type DefinitionListing,
} from "@freebootarr/core";
import { HttpError, objectBody, readJson, requireMethod, send } from "./http.js";

const BASE = "/api/definitions";
const ITEM = /^\/api\/definitions\/([^/]+)$/;
const PROBE = /^\/api\/definitions\/([^/]+)\/test$/;

/** Everything the route does, injected. */
export interface DefinitionDeps {
  list(): DefinitionListing;
  get(id: string): DefinitionRead;
  save(value: unknown): { ok: true; definition: { id: string }; file: string } | { ok: false; errors: readonly DefinitionRefusal[] };
  remove(id: string): boolean;
  /** One request against the stored definition; throws an `IndexerError` on a refusal. */
  probe(id: string): Promise<void>;
}

export function defaultDefinitionDeps(): DefinitionDeps {
  return {
    list: () => listDefinitions(),
    get: (id) => getDefinition(id),
    save: (value) => saveDefinition(value),
    remove: (id) => removeDefinition(id),
    probe: async (id) => {
      const read = getDefinition(id);
      if (!read.ok) {
        throw new HttpError(400, `definition ${id} does not validate; fix it before probing it`, read.errors);
      }
      await new DefinitionIndexer(read.definition).test();
    },
  };
}

/**
 * What the listing publishes about one definition.
 *
 * The declared modes and limits, not the whole document: a list endpoint that
 * returns every definition's every field is a list endpoint that becomes a
 * document store, and the dashboard only needs enough to render a row and say
 * whether the site answers.
 */
function summaryOf(entry: { definition: { id: string; name: string; protocol: string; privacy: string; capabilities: { modes: Record<string, boolean>; limits?: unknown; categories: readonly number[] } }; file: string }) {
  const { definition, file } = entry;
  return {
    id: definition.id,
    name: definition.name,
    protocol: definition.protocol,
    privacy: definition.privacy,
    modes: Object.keys(definition.capabilities.modes),
    categories: definition.capabilities.categories,
    file,
  };
}

export async function handleDefinitions(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  method: string,
  deps: DefinitionDeps = defaultDefinitionDeps(),
): Promise<boolean> {
  if (path !== BASE && !path.startsWith(`${BASE}/`)) return false;

  if (path === BASE) {
    if (method === "GET") {
      const listing = deps.list();
      send(response, 200, {
        definitions: listing.definitions.map(summaryOf),
        count: listing.definitions.length,
        // A file that does not validate is reported, never silently skipped: an
        // operator who edited one by hand needs to see which and why.
        broken: listing.broken.map((entry) => ({ file: entry.file, errors: entry.errors })),
      });
      return true;
    }

    if (method === "POST") {
      // The definition bound, not the request bound: a definition may be larger
      // than an ordinary body, and never larger than its own ceiling.
      const body = objectBody(await readJson(request, DEFINITION_MAX_BYTES), "body must be a definition object");
      const saved = deps.save(body);
      if (!saved.ok) {
        throw new HttpError(400, "the definition was refused; nothing was written", saved.errors);
      }
      send(response, 201, { definition: summaryOf({ definition: saved.definition as never, file: saved.file }) });
      return true;
    }

    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  const probe = PROBE.exec(path);
  if (probe !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(probe[1] ?? "");
    try {
      await deps.probe(id);
      send(response, 200, { id, ok: true });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (IndexerError.is(error)) {
        // A probe that reaches the site and is refused is a 200 with the reason,
        // not a 5xx: the definition is stored and the operator asked a question
        // about it. A 5xx would read as "the server is broken".
        send(response, 200, { id, ok: false, kind: error.kind, reason: error.message });
        return true;
      }
      throw error;
    }
    return true;
  }

  const item = ITEM.exec(path);
  if (item !== null) {
    const id = decodeURIComponent(item[1] ?? "");

    if (method === "GET") {
      const read = deps.get(id);
      if (!read.ok) {
        // A stored document that does not validate is a 422, not a 404: the file
        // exists, and telling the operator "not found" would send them looking for
        // the wrong problem.
        const missing = read.errors.some((error) => /does not exist/.test(error.message));
        throw new HttpError(missing ? 404 : 422, `definition ${id} could not be read`, read.errors);
      }
      send(response, 200, { definition: read.definition });
      return true;
    }

    if (method === "DELETE") {
      const removed = deps.remove(id);
      if (!removed) throw new HttpError(404, `no definition ${id}`);
      send(response, 200, { removed: id });
      return true;
    }

    requireMethod(request, response, ["GET", "DELETE"]);
    return true;
  }

  // Anything deeper under /api/definitions is not a route this module has.
  throw new HttpError(404, "not found");
}
