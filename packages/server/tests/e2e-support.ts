/**
 * The harness every `e2e-*.test.ts` file uses.
 *
 * Boots the real `createApp` on an ephemeral loopback port against a temporary
 * state directory, so a spec drives the same routes a person or the CLI does
 * and reads the effect back through a second route. Nothing here is a mock of
 * the app: the database, the router and the auth guard are the real ones.
 *
 * The state directory is set *before* `core` is imported because the SQLite
 * handle is opened on first use and the process keeps one connection. One app
 * per test file — the runner gives each file its own process — is therefore the
 * supported shape, and the cleanup closes the database.
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import type { AppOptions } from "../src/app.js";

export interface E2eApp {
  readonly base: string;
  readonly core: typeof import("@freebootarr/core");
  readonly stateDir: string;
  close(): Promise<void>;
}

export interface E2eAppOptions {
  /** Extra `createApp` options. `uiDir` is forced to null unless set here. */
  readonly app?: Partial<AppOptions>;
  /** Extra environment for the composition. Set before the core import. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Built after the core import and before `createApp`, merged over `app`.
   * For fixtures that need the core module the harness has already opened
   * (a store, a scheduler) without defeating the one-import rule.
   */
  readonly setup?: (core: typeof import("@freebootarr/core")) => Partial<AppOptions>;
}

export interface JsonResponse {
  readonly status: number;
  readonly body: any;
  readonly headers: Headers;
}

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** Boot the real app on a fresh state directory. Call once per test file. */
export async function startE2eApp(options: E2eAppOptions = {}): Promise<E2eApp> {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-e2e-"));

  process.env.OVERTURE_STATE_DIR = stateDir;
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
  for (const [key, value] of Object.entries(options.env ?? {})) process.env[key] = value;

  const core = await import("@freebootarr/core");
  core.migrate();

  const { createApp } = await import("../src/app.js");
  const appOptions: AppOptions = {
    uiDir: null,
    ...(options.app ?? {}),
    ...(options.setup?.(core) ?? {}),
  };
  const app = createApp(appOptions);
  const server = http.createServer((request, response) => {
    void app(request, response);
  });
  const base = await listen(server);

  return {
    base,
    core,
    stateDir,
    async close() {
      await close(server);
      core.closeDb();
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

/** One JSON exchange. Throws on a non-JSON body so a bad route fails loudly. */
export async function callJson(
  app: E2eApp,
  route: string,
  init?: RequestInit,
): Promise<JsonResponse> {
  // A POST with a body must declare `application/json` or the origin guard
  // refuses it as a form post. A spec that hands a string body over is still a
  // JSON client, so it says so here instead of every call site repeating it.
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && init.body !== null && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(`${app.base}${route}`, { ...init, headers });
  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`expected JSON from ${init?.method ?? "GET"} ${route} and got: ${text.slice(0, 200)}`);
    }
  }
  return { status: response.status, body, headers: response.headers };
}

export function postJson(
  app: E2eApp,
  route: string,
  body: unknown,
): Promise<JsonResponse> {
  return callJson(app, route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function patchJson(
  app: E2eApp,
  route: string,
  body: unknown,
): Promise<JsonResponse> {
  return callJson(app, route, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function deleteJson(app: E2eApp, route: string): Promise<JsonResponse> {
  return callJson(app, route, { method: "DELETE" });
}

/** Read one setting out of `GET /api/settings` without re-implementing it. */
export function settingValue(body: any, key: string): unknown {
  const entry = (body?.settings as { key: string; value: unknown }[] | undefined)?.find(
    (candidate) => candidate.key === key,
  );
  return entry?.value;
}
