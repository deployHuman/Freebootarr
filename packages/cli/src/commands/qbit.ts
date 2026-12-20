/**
 * qBittorrent, read and configure.
 *
 * These routes do not grab: choosing a release, recording an attempt and
 * failing over belong to the grab manager, and there is no route for them. The
 * commands mirror that boundary, so a terminal can do exactly what the
 * dashboard's client page does and no more.
 */

import type { CommandDefinition } from "../command.js";
import type {
  QbitCategoriesResponse,
  QbitCategoryResponse,
  QbitProbeResponse,
  QbitQueueResponse,
  QbitTorrentCategoryResponse,
} from "../api-types.js";
import { keyValues, requireOption, requirePositional } from "./helpers.js";

export const qbitProbeCommand: CommandDefinition = {
  name: "qbit probe",
  summary: "Ask one qBittorrent instance who it is, and read its categories.",
  mutates: false,
  endpoint: "GET /api/qbit/:id/probe",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr qbit probe qbit-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<QbitProbeResponse>(
      `/api/qbit/${encodeURIComponent(id)}/probe`,
    );
    return {
      data: payload,
      table: keyValues([
        ["id", id],
        ["ok", payload.ok],
        ["kind", payload.kind],
        ["version", payload.version],
        ["apiVersion", payload.apiVersion],
        ["categories", payload.categories.length],
        ["defaultSavePath", payload.defaultSavePath],
        ["queueingEnabled", payload.queueingEnabled],
      ]),
      quiet: [id],
    };
  },
};

export const qbitCategoriesCommand: CommandDefinition = {
  name: "qbit categories",
  summary: "List the categories one qBittorrent instance defines.",
  mutates: false,
  endpoint: "GET /api/qbit/:id/categories",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr qbit categories qbit-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<QbitCategoriesResponse>(
      `/api/qbit/${encodeURIComponent(id)}/categories`,
    );
    return {
      data: payload,
      table: { columns: ["category"], rows: payload.categories.map((name) => [name]) },
      quiet: payload.categories,
    };
  },
};

export const qbitQueueCommand: CommandDefinition = {
  name: "qbit queue",
  summary: "Show the torrents one qBittorrent instance holds, and the state counts.",
  mutates: false,
  endpoint: "GET /api/qbit/:id/queue",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    {
      name: "--limit",
      required: false,
      type: "number",
      description: "rows to return; the server caps this at 500",
    },
    {
      name: "--q",
      required: false,
      type: "string",
      description: "match torrent name, category, tag or hash",
    },
    {
      name: "--state",
      required: false,
      type: "string",
      description: "queued, downloading, paused, finished or failed",
    },
    {
      name: "--category",
      required: false,
      type: "string",
      description: "category name (case-insensitive)",
    },
  ],
  example: "freebootarr qbit queue qbit-1 --limit 20 --q Ebenezer --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<QbitQueueResponse>(
      `/api/qbit/${encodeURIComponent(id)}/queue`,
      {
        limit: args.number("--limit"),
        q: args.string("--q"),
        state: args.string("--state"),
        category: args.string("--category"),
      },
    );
    return {
      data: payload,
      table: {
        columns: ["id", "name", "state", "progress", "sizeBytes", "seeds", "peers"],
        rows: payload.items.map((item) => [
          item.id,
          item.name,
          item.state,
          item.progress,
          item.sizeBytes,
          item.seeds,
          item.peers,
        ]),
      },
      quiet: payload.items.map((item) => item.id),
    };
  },
};

export const qbitCreateCategoryCommand: CommandDefinition = {
  name: "qbit create-category",
  summary: "Create a category on one qBittorrent instance.",
  mutates: true,
  endpoint: "POST /api/qbit/:id/categories",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    { name: "--name", required: true, type: "string" },
    {
      name: "--save-path",
      required: false,
      type: "string",
      description: "folder the category owns; defaults to <download root>/<folder name>",
    },
  ],
  example: "freebootarr qbit create-category qbit-1 --name tv --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const savePath = args.string("--save-path");
    const payload = await client.request<QbitCategoryResponse>(
      "POST",
      `/api/qbit/${encodeURIComponent(id)}/categories`,
      { body: { name: requireOption(args, "--name"), ...(savePath === undefined ? {} : { savePath }) } },
    );
    return {
      data: payload,
      table: keyValues([
        ["id", id],
        ["ok", payload.ok],
        ["name", payload.name],
        ["created", payload.created],
        ["path", payload.path ?? null],
      ]),
      quiet: [payload.name],
    };
  },
};

export const qbitEnsureCategoryCommand: CommandDefinition = {
  name: "qbit ensure-category",
  summary: "Create a category only when it does not exist yet.",
  mutates: true,
  endpoint: "POST /api/qbit/:id/category/ensure",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    { name: "--name", required: true, type: "string" },
    {
      name: "--save-path",
      required: false,
      type: "string",
      description: "folder the category owns; defaults to <download root>/<folder name>",
    },
  ],
  example: "freebootarr qbit ensure-category qbit-1 --name tv --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const savePath = args.string("--save-path");
    const payload = await client.request<QbitCategoryResponse>(
      "POST",
      `/api/qbit/${encodeURIComponent(id)}/category/ensure`,
      { body: { name: requireOption(args, "--name"), ...(savePath === undefined ? {} : { savePath }) } },
    );
    return {
      data: payload,
      table: keyValues([
        ["id", id],
        ["ok", payload.ok],
        ["name", payload.name],
        ["created", payload.created],
        ["path", payload.path ?? null],
      ]),
      quiet: [payload.name],
    };
  },
};

export const qbitSetCategoryCommand: CommandDefinition = {
  name: "qbit set-category",
  summary: "Move one torrent in a qBittorrent instance to a category.",
  mutates: true,
  endpoint: "POST /api/qbit/:id/torrents/:hash/category",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    { name: "hash", required: true, type: "string", positional: true },
    {
      name: "--category",
      required: true,
      type: "string",
      description: "category to file the torrent under; created when missing",
    },
  ],
  example:
    "freebootarr qbit set-category qbit-1 940062700c2f08049e2c9db1594fac24221eaab1 --category movies --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const hash = requirePositional(args, 1, "hash");
    const category = requireOption(args, "--category");
    const payload = await client.request<QbitTorrentCategoryResponse>(
      "POST",
      `/api/qbit/${encodeURIComponent(id)}/torrents/${encodeURIComponent(hash)}/category`,
      { body: { category } },
    );
    return {
      data: payload,
      table: keyValues([
        ["id", id],
        ["hash", payload.hash],
        ["name", payload.name],
        ["previousCategory", payload.previousCategory ?? null],
        ["category", payload.category],
      ]),
      quiet: [payload.hash],
    };
  },
};
