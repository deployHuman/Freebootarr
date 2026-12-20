/**
 * Plugin administration and the plugin host. The UI uploads a folder, so
 * `install` reads a folder and posts the same `{ files: { relativePath: text } }`
 * body. Bundles are text by contract; a NUL byte is refused here rather than
 * corrupted over the wire.
 *
 * `status`, `run` and `stop` are the host's three commands. `run` and `stop` are
 * mutating, so the global `--dry-run` previews the POST without sending it; a
 * refusal (inactive, modified, unknown) arrives as a 409 with a code and is
 * printed as the server sent it.
 *
 * `validate` checks the manifest is JSON locally, then posts it only when the
 * server advertises `POST /api/plugins/validate` in its `/api` index. Today it
 * does not, so the command names the endpoint it needs instead of inventing
 * behaviour the server cannot honour.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { CommandDefinition } from "../command.js";
import type {
  ApiIndex,
  PluginAnalysisView,
  PluginHostListResponse,
  PluginHostRegistration,
  PluginHostStatusResponse,
  PluginHostStatusView,
  PluginInstallResult,
  PluginManifestView,
  PluginRemoval,
  PluginsResponse,
  PluginStateView,
} from "../api-types.js";
import { ApiError, CliError, UsageError } from "../errors.js";
import { isRecord, keyValues, relativeDisplay, requirePositional, readFileText } from "./helpers.js";

const VALIDATE_ENDPOINT = "/api/plugins/validate";
/** The server refuses request bodies over 1 MiB; stop before reading that much. */
const MAX_BUNDLE_BYTES = 1024 * 1024;

function validateUnavailable(): CliError {
  return new CliError(
    `plugin manifest validation is not exposed by this server; it needs POST ${VALIDATE_ENDPOINT}. ` +
      "`plugins install` runs the server-side validation as part of installation.",
    404,
  );
}

interface Bundle {
  files: Record<string, string>;
  manifestKey: string;
}

function isText(buffer: Buffer): boolean {
  return !buffer.includes(0);
}

async function readDirectory(
  current: string,
  prefix: string,
  files: Record<string, string>,
  budget: { bytes: number },
): Promise<void> {
  const entries = await readdir(current, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const absolute = path.join(current, entry.name);
    const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;

    if (entry.isDirectory()) {
      await readDirectory(absolute, relative, files, budget);
      continue;
    }
    if (!entry.isFile()) continue;

    // Stat before reading: the budget is the only thing deciding whether this
    // file may be sent, and a file that cannot fit it should not be read into
    // memory first. A file that grows between the two counts at its real size.
    const details = await stat(absolute);
    budget.bytes += details.size;
    if (budget.bytes > MAX_BUNDLE_BYTES) {
      throw new CliError(`plugin bundle exceeds ${MAX_BUNDLE_BYTES} bytes and was not sent`);
    }
    const buffer = await readFile(absolute);
    budget.bytes += Math.max(0, buffer.length - details.size);
    if (budget.bytes > MAX_BUNDLE_BYTES) {
      throw new CliError(`plugin bundle exceeds ${MAX_BUNDLE_BYTES} bytes and was not sent`);
    }
    if (!isText(buffer)) {
      throw new CliError(`plugin file ${relative} is binary; bundles are text files only`);
    }
    files[relative] = buffer.toString("utf8");
  }
}

async function readBundle(target: string): Promise<Bundle> {
  let details;
  try {
    details = await stat(target);
  } catch {
    throw new CliError(`cannot read ${relativeDisplay(target)}: no such file or directory`);
  }

  if (details.isFile()) {
    const name = path.basename(target);
    const text = await readFileText(target);
    return { files: { [name]: text }, manifestKey: name };
  }

  if (!details.isDirectory()) {
    throw new CliError(`cannot read ${relativeDisplay(target)}: not a file or directory`);
  }

  const files: Record<string, string> = {};
  await readDirectory(target, "", files, { bytes: 0 });
  if (Object.keys(files).length === 0) {
    throw new CliError(`plugin directory ${relativeDisplay(target)} is empty`);
  }
  if (files["plugin.json"] === undefined) {
    throw new CliError(`plugin directory ${relativeDisplay(target)} has no plugin.json`);
  }
  return { files, manifestKey: "plugin.json" };
}

function parseManifest(bundle: Bundle): unknown {
  const text = bundle.files[bundle.manifestKey];
  let manifest: unknown;
  try {
    manifest = JSON.parse(text ?? "") as unknown;
  } catch {
    throw new UsageError(`${bundle.manifestKey} is not valid JSON`);
  }
  if (!isRecord(manifest)) throw new UsageError(`${bundle.manifestKey} must be a JSON object`);
  return manifest;
}

function pluginTable(plugin: PluginStateView, risk: string, blocking: boolean): (readonly [string, unknown])[] {
  return [
    ["id", plugin.id],
    ["folder", plugin.folder],
    ["enabled", plugin.enabled],
    ["installedAt", plugin.installedAt],
    ["activatedAt", plugin.activatedAt],
    ["risk", risk],
    ["blocking", blocking],
  ];
}

export const pluginsListCommand: CommandDefinition = {
  name: "plugins list",
  summary: "List discovered plugins with manifest status, grants and risk findings.",
  mutates: false,
  endpoint: "GET /api/plugins",
  args: [],
  example: "freebootarr plugins list --json",
  async run({ client }) {
    const payload = await client.get<PluginsResponse>("/api/plugins");
    return {
      data: payload,
      table: {
        columns: ["id", "folder", "status", "enabled", "risk", "blocking", "findings"],
        rows: payload.plugins.map((plugin) => [
          plugin.manifest?.id ?? plugin.folder,
          plugin.folder,
          plugin.status,
          plugin.enabled,
          plugin.risk ?? "",
          plugin.blocking,
          plugin.findings.length,
        ]),
      },
      quiet: payload.plugins.map((plugin) => plugin.manifest?.id ?? plugin.folder),
    };
  },
};

export const pluginsValidateCommand: CommandDefinition = {
  name: "plugins validate",
  summary: "Analyse a plugin bundle without installing it: the same findings an install would produce.",
  mutates: false,
  endpoint: "POST /api/plugins/validate",
  args: [
    {
      name: "path",
      required: true,
      type: "string",
      positional: true,
      description: "plugin.json or a plugin directory",
    },
  ],
  example: "freebootarr plugins validate plugins/example --json",
  async run({ client }, args) {
    const target = requirePositional(args, 0, "path");
    const bundle = await readBundle(target);
    parseManifest(bundle);

    let index: ApiIndex;
    try {
      index = await client.get<ApiIndex>("/api");
    } catch (error) {
      // A server old enough to lack `/api` also lacks the validate route; the
      // refusal must name what it needs, not surface a bare 404.
      if (error instanceof ApiError && error.status === 404) throw validateUnavailable();
      throw error;
    }

    const endpoints = Array.isArray(index.endpoints) ? index.endpoints : [];
    if (!endpoints.includes(VALIDATE_ENDPOINT)) throw validateUnavailable();

    try {
      const payload = await client.request<unknown>("POST", VALIDATE_ENDPOINT, {
        body: { files: bundle.files },
      });
      return {
        data: payload,
        table: isRecord(payload) ? keyValues(Object.entries(payload)) : undefined,
        quiet: [],
      };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) throw validateUnavailable();
      throw error;
    }
  },
};

export const pluginsInstallCommand: CommandDefinition = {
  name: "plugins install",
  summary: "Install a plugin from a local directory through POST /api/plugins.",
  mutates: true,
  endpoint: "POST /api/plugins",
  args: [
    {
      name: "path",
      required: true,
      type: "string",
      positional: true,
      description: "plugin directory containing plugin.json",
    },
  ],
  example: "freebootarr plugins install plugins/example --json",
  async run({ client }, args) {
    const target = requirePositional(args, 0, "path");
    const bundle = await readBundle(target);
    parseManifest(bundle);

    const payload = await client.request<PluginInstallResult>("POST", "/api/plugins", {
      body: { files: bundle.files },
    });
    return {
      data: payload,
      table: keyValues(
        pluginTable(payload.plugin, payload.analysis.risk, payload.analysis.blocking),
      ),
      quiet: [payload.plugin.id],
    };
  },
};

export const pluginsActivateCommand: CommandDefinition = {
  name: "plugins activate",
  summary: "Activate an installed plugin.",
  mutates: true,
  endpoint: "POST /api/plugins/:id/activate",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr plugins activate example --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<PluginInstallResult>(
      "POST",
      `/api/plugins/${encodeURIComponent(id)}/activate`,
      { body: {} },
    );
    return {
      data: payload,
      table: keyValues(
        pluginTable(payload.plugin, payload.analysis.risk, payload.analysis.blocking),
      ),
      quiet: [payload.plugin.id],
    };
  },
};

export const pluginsDeactivateCommand: CommandDefinition = {
  name: "plugins deactivate",
  summary: "Deactivate an active plugin.",
  mutates: true,
  endpoint: "POST /api/plugins/:id/deactivate",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr plugins deactivate example --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<{ plugin: PluginStateView }>(
      "POST",
      `/api/plugins/${encodeURIComponent(id)}/deactivate`,
      { body: {} },
    );
    return {
      data: payload,
      table: keyValues([
        ["id", payload.plugin.id],
        ["folder", payload.plugin.folder],
        ["enabled", payload.plugin.enabled],
      ]),
      quiet: [payload.plugin.id],
    };
  },
};

export const pluginsRemoveCommand: CommandDefinition = {
  name: "plugins remove",
  summary: "Remove a plugin; --force removes one that is still active.",
  mutates: true,
  endpoint: "DELETE /api/plugins/:id",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    { name: "--force", required: false, type: "boolean" },
  ],
  example: "freebootarr plugins remove example --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<PluginRemoval>(
      "DELETE",
      `/api/plugins/${encodeURIComponent(id)}`,
      { query: { force: args.boolean("--force") ? true : undefined } },
    );
    return {
      data: payload,
      table: keyValues([
        ["id", payload.removed.id],
        ["folder", payload.removed.folder],
        ["forced", payload.removed.forced],
      ]),
      quiet: [payload.removed.id],
    };
  },
};

export const pluginsAnalysisCommand: CommandDefinition = {
  name: "plugins analysis",
  summary: "Show one plugin's manifest and risk analysis without starting it.",
  mutates: false,
  endpoint: "GET /api/plugins/:id/analysis",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr plugins analysis example --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<PluginAnalysisView>(
      `/api/plugins/${encodeURIComponent(id)}/analysis`,
    );
    const manifest: PluginManifestView | null = payload.manifest;
    return {
      data: payload,
      table: keyValues([
        ["id", payload.id],
        ["folder", payload.folder],
        ["enabled", payload.enabled],
        ["modified", payload.modified],
        ["manifest.id", manifest?.id ?? null],
        ["risk", payload.analysis.risk],
        ["blocking", payload.analysis.blocking],
        ["findings", payload.analysis.findings.length],
      ]),
      quiet: [payload.id],
    };
  },
};

function registrationLabel(descriptor: PluginHostRegistration): string {
  return descriptor.kind === "scorer" && descriptor.component !== undefined
    ? `${descriptor.kind}:${descriptor.mediaType}:${descriptor.component}`
    : `${descriptor.kind}:${descriptor.mediaType}`;
}

function hostTableRow(status: PluginHostStatusView): readonly unknown[] {
  return [
    status.id,
    status.state,
    status.code ?? "",
    status.reason ?? "",
    status.restarts,
    status.registrations.map(registrationLabel).join(", "),
  ];
}

const HOST_COLUMNS = ["id", "state", "code", "reason", "restarts", "registrations"] as const;

function hostFields(status: PluginHostStatusView): (readonly [string, unknown])[] {
  return [
    ["id", status.id],
    ["state", status.state],
    ["code", status.code],
    ["reason", status.reason],
    ["restarts", status.restarts],
    ["registrations", status.registrations.map(registrationLabel).join(", ")],
  ];
}

export const pluginsStatusCommand: CommandDefinition = {
  name: "plugins status",
  summary: "Show the plugin host state, for every plugin or one plugin by id.",
  mutates: false,
  endpoint: "GET /api/plugins/host",
  args: [
    {
      name: "id",
      required: false,
      type: "string",
      positional: true,
      description: "plugin id; omit for every host status",
    },
  ],
  example: "freebootarr plugins status --json",
  async run({ client }, args) {
    const id = args.positional(0);
    if (id !== undefined) {
      const payload = await client.get<PluginHostStatusResponse>(
        `/api/plugins/${encodeURIComponent(id)}/host`,
      );
      return {
        data: payload,
        table: keyValues(hostFields(payload.status)),
        quiet: [payload.status.id],
      };
    }

    const payload = await client.get<PluginHostListResponse>("/api/plugins/host");
    return {
      data: payload,
      table: { columns: HOST_COLUMNS, rows: payload.plugins.map(hostTableRow) },
      quiet: payload.plugins.map((status) => status.id),
    };
  },
};

export const pluginsRunCommand: CommandDefinition = {
  name: "plugins run",
  summary: "Start an active plugin in its own process through the host.",
  mutates: true,
  endpoint: "POST /api/plugins/:id/run",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr plugins run org.example.rater --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<PluginHostStatusResponse>(
      "POST",
      `/api/plugins/${encodeURIComponent(id)}/run`,
      { body: {} },
    );
    return {
      data: payload,
      table: keyValues(hostFields(payload.status)),
      quiet: [payload.status.id],
    };
  },
};

export const pluginsStopCommand: CommandDefinition = {
  name: "plugins stop",
  summary: "Stop a plugin process; stopping one that already stopped is a no-op.",
  mutates: true,
  endpoint: "POST /api/plugins/:id/stop",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr plugins stop org.example.rater --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<PluginHostStatusResponse>(
      "POST",
      `/api/plugins/${encodeURIComponent(id)}/stop`,
      { body: {} },
    );
    return {
      data: payload,
      table: keyValues(hostFields(payload.status)),
      quiet: [payload.status.id],
    };
  },
};
