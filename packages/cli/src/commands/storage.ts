/**
 * The storage command family: saved devices, one authenticated browse and the
 * generated mount plan.
 *
 * The routes are the server's `storage.ts`, unchanged: a device is a row the
 * scan saved, `refresh` re-probes it, `forget` archives it, and `mount-plan`
 * generates files this CLI never applies. `browse` is the one command that
 * handles a credential — `--secret <field>=<value>` — and it follows the same
 * rule as `providers add`: the value goes into the body once, is masked in a
 * `--dry-run` preview and is never printed.
 *
 * `show` and `refresh` print two sections (a field table and the share table,
 * or a probe line and the share table). A command result prints one table or
 * one text document, not both, so those two build their human view as text with
 * the same width rule the table renderer uses.
 */

import { writeFileSync } from "node:fs";
import { basename } from "node:path";

import type { ArgSpec, CommandDefinition, ParsedArgs } from "../command.js";
import type {
  StorageBrowseResponse,
  StorageConfidence,
  StorageDeviceResponse,
  StorageDeviceView,
  StorageListResponse,
  StorageMountCheckResponse,
  StorageMountPlanResponse,
  StorageMountPlanView,
  StorageMountsResponse,
  StorageRefreshResponse,
  StorageShareView,
} from "../api-types.js";
import { CliError, UsageError } from "../errors.js";
import { compactQuery, requireOption, requirePositional } from "./helpers.js";

const BASE = "/api/storage";

/** Printed instead of a submitted secret in a dry-run preview. */
const SECRET_PLACEHOLDER = "<redacted>";

/** The body fields `POST /api/storage/:id/browse` accepts. */
const SECRET_FIELDS = ["username", "password", "domain", "apiKey"] as const;

/** The two values the server's `bodyInput` will take for a save. */
const CONFIDENCES: readonly StorageConfidence[] = ["confirmed", "possible"];

function confidenceFrom(args: ParsedArgs): StorageConfidence {
  const raw = args.string("--confidence");
  if (raw === undefined) {
    // Nothing proved what a hand-typed host is, and the store has no default.
    return "possible";
  }
  const match = CONFIDENCES.find((value) => value === raw);
  if (match === undefined) {
    throw new UsageError(`--confidence must be confirmed or possible, not ${raw}`);
  }
  return match;
}

/**
 * `--secret field=value`, repeatable, becomes the browse body. The refusal names
 * the shape and the allowed fields and never the text: a mistyped flag is still
 * a leaked secret if the error quotes it.
 */
function secretsFrom(args: ParsedArgs, dryRun: boolean): Record<string, string> {
  const body: Record<string, string> = {};
  for (const raw of args.strings("--secret")) {
    const equals = raw.indexOf("=");
    if (equals <= 0) {
      throw new UsageError(
        "--secret expects <field>=<value>, for example --secret password=...",
      );
    }
    const field = raw.slice(0, equals);
    const known = SECRET_FIELDS.find((name) => name === field);
    if (known === undefined) {
      throw new UsageError(
        `--secret field must be one of ${SECRET_FIELDS.join(", ")}, not ${field}`,
      );
    }
    body[known] = dryRun ? SECRET_PLACEHOLDER : raw.slice(equals + 1);
  }
  return body;
}

/**
 * A fixed-width block for the human view, using the width rule the table
 * renderer uses: every column as wide as its widest cell, two spaces apart.
 */
function block(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return rows.map((row) =>
    row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ").trimEnd(),
  );
}

/** The device's fields; the field names are the labels a script also sees in `--json`. */
function deviceFields(device: StorageDeviceView): string[] {
  const rows: (readonly [string, string])[] = [
    ["id", device.id],
    ["name", device.name ?? "—"],
    ["vendor", device.vendor ?? "—"],
    ["product", device.product ?? "—"],
    ["host", device.host],
    ["addresses", device.addresses.join(", ") || "—"],
    ["protocols", device.protocols.join(", ") || "—"],
    ["confidence", device.confidence],
    ["shares", String(device.shares.length)],
    ["discoveredAt", device.discoveredAt],
    ["lastSeenAt", device.lastSeenAt],
    ["archivedAt", device.archivedAt ?? "—"],
  ];
  if (device.mount !== undefined) {
    const mount = device.mount;
    rows.push([
      "mount",
      `${mount.environment}/${mount.style} ${mount.containerPath} ` +
        `(${mount.auth}, planned ${mount.plannedAt})`,
    ]);
  }
  return block([
    ["field", "value"],
    ...rows,
  ]);
}

function shareTable(shares: readonly StorageShareView[]): string[] {
  if (shares.length === 0) return ["no share listed; run `storage refresh` to probe again"];
  const header = ["protocol", "name", "path", "access"];
  const rows = shares.map((share) => [
    share.protocol,
    share.name,
    share.path ?? "—",
    share.access,
  ]);
  const widths = header.map((column, index) =>
    Math.max(column.length, ...rows.map((row) => row[index]?.length ?? 0)),
  );
  const render = (cells: readonly string[]): string =>
    cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ").trimEnd();
  return [
    render(header),
    widths.map((width) => "-".repeat(width)).join("  "),
    ...rows.map(render),
  ];
}

/** The shared result of `show` and `add`: the server's row under `data`, fields and shares as text. */
function deviceResult(device: StorageDeviceView) {
  return {
    data: { device },
    text: [...deviceFields(device), "", ...shareTable(device.shares)].join("\n"),
    quiet: [device.id],
  };
}

export const storageListCommand: CommandDefinition = {
  name: "storage list",
  summary:
    "List saved storage devices; shares are the last probe's snapshot, and a forgotten device is hidden unless --include-archived.",
  mutates: false,
  endpoint: `GET ${BASE}`,
  args: [
    {
      name: "--include-archived",
      required: false,
      type: "boolean",
      description: "also list forgotten devices, which are archived rather than deleted",
    },
  ],
  example: "freebootarr storage list --json",
  async run({ client }, args) {
    const includeArchived = args.boolean("--include-archived");
    const payload = await client.get<StorageListResponse>(
      BASE,
      includeArchived ? { includeArchived: 1 } : {},
    );

    return {
      data: payload,
      table: {
        columns: ["id", "name", "vendor", "host", "confidence", "shares"],
        rows: payload.devices.map((device) => [
          device.id,
          device.name ?? null,
          device.vendor ?? null,
          device.host,
          device.confidence,
          device.shares.length,
        ]),
      },
      quiet: payload.devices.map((device) => device.id),
    };
  },
};

export const storageShowCommand: CommandDefinition = {
  name: "storage show",
  summary: "Show one saved device: its fields, the shares it listed and whether it was archived.",
  mutates: false,
  endpoint: `GET ${BASE}/:id`,
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "storage device id" },
  ],
  example: "freebootarr storage show nas-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<StorageDeviceResponse>(
      `${BASE}/${encodeURIComponent(id)}`,
    );
    return deviceResult(payload.device);
  },
};

export const storageMountsCommand: CommandDefinition = {
  name: "storage mounts",
  summary: "List visible SMB and NFS mounts, configured usage, and name-based suggestions for unused mounts.",
  mutates: false,
  endpoint: `GET ${BASE}/mounts/visible`,
  args: [],
  example: "freebootarr storage mounts --json",
  async run({ client }) {
    const data = await client.get<StorageMountsResponse>(`${BASE}/mounts/visible`);
    return {
      data,
      table: {
        columns: ["app path", "source", "mode", "used by"],
        rows: data.mounts.map((mount) => [
          mount.path, mount.source, mount.mode,
          mount.usedBy.length > 0 ? mount.usedBy.join(", ")
            : mount.suggestedPurpose === undefined ? "Not configured" : `Not configured; suggested: ${mount.suggestedPurpose}`,
        ]),
      },
      quiet: data.mounts.map((mount) => mount.path),
    };
  },
};

export const storageCheckCommand: CommandDefinition = {
  name: "storage check",
  summary: "Check read and write permissions at a visible mount as Freebootarr's user, without writing any files.",
  mutates: false,
  endpoint: `GET ${BASE}/mounts/check`,
  args: [
    { name: "path", required: true, type: "string", positional: true, description: "an absolute mount path inside Freebootarr" },
    { name: "--script", required: false, type: "boolean", description: "print the read-only Docker host diagnostic script" },
  ],
  example: "freebootarr storage check /movies --json",
  async run({ client }, args) {
    const path = requirePositional(args, 0, "path");
    const data = await client.get<StorageMountCheckResponse>(`${BASE}/mounts/check`, { path });
    const permission = (value: NonNullable<StorageMountCheckResponse["access"]>["read"]) =>
      `${value.status}${value.code === undefined ? "" : ` (${value.code})`}`;
    const summary = data.access === null
      ? `${data.path}: no mount visible at this exact path; permissions not checked.`
      : [
        `${data.path}: mount ${data.mode}; Freebootarr UID:GID ${data.identity.uid ?? "?"}:${data.identity.gid ?? "?"}`,
        `read: ${permission(data.access.read)}`,
        `write: ${permission(data.access.write)} (no write attempted)`,
      ].join("\n");
    return {
      data,
      text: args.boolean("--script") ? data.script.content : `${summary}\n\nOn the Docker host:\n${data.command}`,
      quiet: [data.path],
    };
  },
};

export const storageAddCommand: CommandDefinition = {
  name: "storage add",
  summary:
    "Save a storage device by its host; a hand-typed host is saved as a possible device, and nothing is probed.",
  mutates: true,
  endpoint: `POST ${BASE}`,
  args: [
    {
      name: "--host",
      required: true,
      type: "string",
      description: "a private IPv4 address or a hostname the device answers on",
    },
    {
      name: "--id",
      required: false,
      type: "string",
      description: "stable slug; the server derives one from the host when omitted",
    },
    { name: "--name", required: false, type: "string", description: "the label a person reads" },
    {
      name: "--vendor",
      required: false,
      type: "string",
      description: "synology, truenas or generic, as the scan named it",
    },
    {
      name: "--confidence",
      required: false,
      type: "string",
      description: "confirmed or possible; defaults to possible, since a typed address proves nothing",
    },
  ],
  example:
    "freebootarr storage add --host 192.168.1.50 --vendor synology --confidence confirmed --json",
  async run({ client }, args) {
    const id = args.string("--id");
    const name = args.string("--name");
    const vendor = args.string("--vendor");
    // A typo is refused here, before a dry run could print it as if it were valid.
    const confidence = confidenceFrom(args);

    const payload = await client.request<StorageDeviceResponse>("POST", BASE, {
      body: {
        host: requireOption(args, "--host"),
        confidence,
        ...(id === undefined ? {} : { id }),
        ...(name === undefined ? {} : { name }),
        ...(vendor === undefined ? {} : { vendor }),
      },
    });
    return deviceResult(payload.device);
  },
};

export const storageRefreshCommand: CommandDefinition = {
  name: "storage refresh",
  summary:
    "Re-probe the saved host, update the device's share snapshot and print what the probe counted.",
  mutates: true,
  endpoint: `POST ${BASE}/:id/refresh`,
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "storage device id" },
  ],
  example: "freebootarr storage refresh nas-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<StorageRefreshResponse>(
      "POST",
      `${BASE}/${encodeURIComponent(id)}/refresh`,
    );
    const { device, found } = payload;
    const counts =
      `${found.probes} probe(s): ${found.candidates.length} device candidate(s), ` +
      `${found.answers.length} unnamed answer(s); ${device.shares.length} share(s) after the probe`;

    return {
      data: payload,
      text: [counts, "", ...shareTable(device.shares)].join("\n"),
      quiet: device.shares.map((share) => share.name),
    };
  },
};

export const storageForgetCommand: CommandDefinition = {
  name: "storage forget",
  summary:
    "Forget a saved device by archiving its row; nothing is probed, unmounted or removed from a root.",
  mutates: true,
  endpoint: `DELETE ${BASE}/:id`,
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "storage device id" },
  ],
  example: "freebootarr storage forget nas-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<StorageDeviceResponse>(
      "DELETE",
      `${BASE}/${encodeURIComponent(id)}`,
    );
    return {
      data: payload,
      text:
        `archived ${payload.device.id}: the row stays and is still resolvable, and ` +
        "no root, mount or file on the device was touched",
      quiet: [payload.device.id],
    };
  },
};

export const storageBrowseCommand: CommandDefinition = {
  name: "storage browse",
  summary:
    "Ask a saved device for an authenticated share list; --secret is sent once and never printed, and a refusal from the device exits 1.",
  // A POST that changes no row: the shares are a listing, not a save. It is
  // declared non-mutating like `providers test`, which also reaches a device.
  mutates: false,
  endpoint: `POST ${BASE}/:id/browse`,
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "storage device id" },
    {
      name: "--secret",
      required: true,
      type: "string",
      repeatable: true,
      description:
        "credential as <field>=<value>, repeatable; field is username, password, domain or apiKey; sent once, masked in a dry run, never printed",
    },
  ],
  example:
    'freebootarr storage browse nas-1 --secret username=media --secret "password=$NAS_PASSWORD" --json',
  async run({ client, dryRun }, args) {
    const id = requirePositional(args, 0, "id");
    const body = secretsFrom(args, dryRun);

    const payload = await client.request<StorageBrowseResponse>(
      "POST",
      `${BASE}/${encodeURIComponent(id)}/browse`,
      { body },
    );
    if (payload.refusal !== undefined) {
      // The route answered 200: the device spoke, and what it said is a
      // refusal. Printing it as success would tell a script the listing is done.
      throw new CliError(payload.refusal);
    }

    return {
      data: payload,
      text: shareTable(payload.shares).join("\n"),
      quiet: payload.shares.map((share) => share.name),
    };
  },
};

/** A plan's steps as the numbered block the human view prints. */
function stepLines(steps: readonly string[]): string[] {
  if (steps.length === 0) return [];
  return ["steps:", ...steps.map((step, index) => `  ${index + 1}. ${step}`)];
}

/** Each file behind a `--- <name>` header, so a bundle is one paste-able document. */
function planText(plan: StorageMountPlanView): string {
  const sections = plan.files.map(
    (file) => `--- ${file.name}\n${file.content.replace(/\n$/, "")}`,
  );
  const steps = stepLines(plan.steps);
  if (steps.length > 0) sections.push(steps.join("\n"));
  return sections.join("\n\n");
}

/** The plan arguments, in the order the route documents them. */
const PLAN_ARGS: readonly ArgSpec[] = [
  { name: "id", required: true, type: "string", positional: true, description: "storage device id" },
  {
    name: "--share",
    required: true,
    type: "string",
    description: "the SMB share name or NFS export path",
  },
  { name: "--protocol", type: "string", required: false, description: "smb or nfs; required with --manual" },
  { name: "--manual", type: "boolean", required: false, description: "allow a share the device did not list" },
  { name: "--existing", type: "boolean", required: false, description: "only bind an already mounted host folder" },
  { name: "--mode", type: "string", required: false, description: "ro for read-only, rw to request read/write" },
  {
    name: "--environment",
    required: true,
    type: "string",
    description: "linux, proxmox-vm, proxmox-lxc, nas-host, docker-desktop or windows",
  },
  {
    name: "--style",
    required: true,
    type: "string",
    description: "compose-volume, host-mount, docker-run or lxc-bind",
  },
  {
    name: "--container-path",
    required: true,
    type: "string",
    description: "the absolute path the container sees the share at",
  },
  {
    name: "--host-path",
    required: false,
    type: "string",
    description: "the absolute path on the host; required by a style that binds a folder",
  },
  {
    name: "--uid",
    required: false,
    type: "number",
    description: "container user ID for a new mount (defaults to the server user ID)",
  },
  {
    name: "--gid",
    required: false,
    type: "number",
    description: "container group ID for a new mount (defaults to the server group ID)",
  },
  {
    name: "--username",
    required: false,
    type: "string",
    description: "SMB account username; put its password only in the host credentials file",
  },
  {
    name: "--domain",
    required: false,
    type: "string",
    description: "SMB domain or workgroup, if needed",
  },
  {
    name: "--auth",
    required: false,
    type: "string",
    description: "guest, account or nfs; a username implies account",
  },
  { name: "--lxc-id", type: "number", required: false, description: "Proxmox container ID for lxc-bind" },
  { name: "--lxc-privileged", type: "boolean", required: false, description: "the Proxmox container is privileged" },
  {
    name: "--output",
    required: false,
    type: "string",
    description:
      "write one plan file here, selected by its file name, instead of printing the bundle",
  },
];

export const storageMountPlanCommand: CommandDefinition = {
  name: "storage mount-plan",
  summary:
    "Generate the mount files and steps for one share; prints the bundle or writes one named file, and applies nothing.",
  mutates: false,
  endpoint: `GET ${BASE}/:id/mount-plan`,
  args: PLAN_ARGS,
  example:
    "freebootarr storage mount-plan nas-1 --share Movies --environment linux --style host-mount --container-path /media/movies --mode rw --username media",
  async run({ client, quiet }, args) {
    const id = requirePositional(args, 0, "id");
    const share = requireOption(args, "--share");
    const environment = requireOption(args, "--environment");
    const style = requireOption(args, "--style");
    const containerPath = requireOption(args, "--container-path");
    const hostPath = args.string("--host-path");
    const output = args.string("--output");

    if (quiet && output !== undefined) {
      throw new UsageError(
        "--quiet prints the plan's file names; with --output only one file is written, " +
          "so the two cannot be combined",
      );
    }
    const payload = await client.get<StorageMountPlanResponse>(
      `${BASE}/${encodeURIComponent(id)}/mount-plan`,
      compactQuery([
        ["share", share],
        ["environment", environment],
        ["style", style],
        ["containerPath", containerPath],
        ["hostPath", hostPath],
        ["mode", args.string("--mode")],
        ["protocol", args.string("--protocol")],
        ["manual", args.boolean("--manual") ? "1" : undefined],
        ["existing", args.boolean("--existing") ? "1" : undefined],
        ["uid", args.number("--uid")],
        ["gid", args.number("--gid")],
        ["auth", args.string("--auth")],
        ["username", args.string("--username")],
        ["domain", args.string("--domain")],
        ["lxcId", args.number("--lxc-id")],
        ["lxcUnprivileged", args.boolean("--lxc-privileged") ? "0" : undefined],
      ]),
    );
    const plan = payload.plan;

    if (output === undefined) {
      return {
        data: payload,
        text: planText(plan),
        quiet: plan.files.map((file) => file.name),
      };
    }

    // The bundle's own names select the file; the path is where it is written.
    const name = basename(output);
    const file = plan.files.find((candidate) => candidate.name === name);
    if (file === undefined) {
      const names = plan.files.map((candidate) => candidate.name);
      throw new UsageError(
        names.length === 0
          ? `the plan produced no files, so there is nothing named ${name} to write`
          : `the plan has no file named ${name}; it produced ${names.join(", ")}`,
      );
    }
    try {
      writeFileSync(output, file.content, "utf8");
    } catch {
      throw new CliError(`cannot write ${output}`);
    }

    return {
      data: { ...payload, written: { name: file.name, path: output } },
      text: `wrote ${file.name} (${Buffer.byteLength(file.content)} bytes) to ${output}`,
    };
  },
};
