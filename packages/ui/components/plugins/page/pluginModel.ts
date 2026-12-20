import type {
  DiscoveredPlugin,
  PluginFinding,
  PluginGrants,
  PluginHostRegistration,
  PluginHostStatus,
  PluginRisk,
} from "../../../lib/types";

export interface PluginsResponse {
  dir: string;
  plugins: DiscoveredPlugin[];
}

export interface PickedFile {
  path: string;
  size: number;
  content: string;
}

export interface PluginHostRow {
  id: string;
  status: PluginHostStatus | null;
  plugin: DiscoveredPlugin | null;
}

export type PluginLifecycleAction = "activate" | "deactivate" | "remove" | "force-remove";

export const PLUGINS_PATH = "/api/plugins";
export const PLUGIN_HOST_PATH = "/api/plugins/host";

export const GATE_NOTE =
  "The checks catch a plugin that asks for more than its manifest declares; they cannot stop a plugin from misusing what you grant it. Install only what you trust.";

export function riskTone(risk: PluginRisk | null): string {
  if (risk === "high") return "invalid";
  if (risk === "medium") return "partial";
  if (risk === "low") return "valid";
  return "neutral";
}

export function hostTone(state: PluginHostStatus["state"] | null): string {
  if (state === "ready") return "valid";
  if (state === "starting") return "partial";
  if (state === "crashed" || state === "refused" || state === "disabled") return "invalid";
  return "neutral";
}

export function registrationLabel(descriptor: PluginHostRegistration): string {
  return descriptor.kind === "scorer" && descriptor.component !== undefined
    ? `${descriptor.kind} ${descriptor.mediaType} · ${descriptor.component}`
    : `${descriptor.kind} ${descriptor.mediaType}`;
}

export function severityTone(severity: PluginFinding["severity"]): string {
  if (severity === "blocking") return "invalid";
  if (severity === "warning") return "partial";
  return "neutral";
}

/** Strip the directory the browser prepends to every webkitRelativePath. */
export function stripRoot(paths: string[]): string[] {
  if (paths.length === 0) return paths;
  const roots = paths.map((entry) => entry.split("/")[0] ?? "");
  const root = roots[0];
  if (
    root !== undefined &&
    root.length > 0 &&
    roots.every((entry) => entry === root) &&
    paths.every((entry) => entry.includes("/"))
  ) {
    return paths.map((entry) => entry.slice(root.length + 1));
  }
  return paths;
}

export function grantSentences(grants: PluginGrants): string[] {
  const sentences: string[] = [];
  for (const host of grants.network) sentences.push(`Reaches ${host}.`);
  for (const path of grants.readPaths) sentences.push(`Reads ${path}.`);
  for (const path of grants.writePaths) sentences.push(`Writes to ${path}.`);
  for (const name of grants.secrets) sentences.push(`Reads the secret ${name} by name.`);
  for (const type of grants.events) sentences.push(`Subscribes to ${type}.`);
  return sentences.length === 0 ? ["No capability grants."] : sentences;
}

export function grantsSummary(grants: PluginGrants): string {
  const parts: string[] = [];
  if (grants.network.length > 0) parts.push(`network (${grants.network.length})`);
  if (grants.readPaths.length > 0) parts.push(`read (${grants.readPaths.length})`);
  if (grants.writePaths.length > 0) parts.push(`write (${grants.writePaths.length})`);
  if (grants.secrets.length > 0) parts.push(`secrets (${grants.secrets.length})`);
  if (grants.events.length > 0) parts.push(`events (${grants.events.length})`);
  return parts.length === 0 ? "none" : parts.join(" · ");
}

/** One host row per plugin id: installed plugins first, then states the host still remembers. */
export function buildHostRows(
  discovered: DiscoveredPlugin[],
  hostStatuses: PluginHostStatus[],
): PluginHostRow[] {
  const installedIds = discovered.flatMap((plugin) =>
    plugin.installed && plugin.manifest !== null ? [plugin.manifest.id] : [],
  );
  const statusById = new Map(hostStatuses.map((status) => [status.id, status]));
  return [...new Set([...installedIds, ...hostStatuses.map((status) => status.id)])].map(
    (id) => ({
      id,
      status: statusById.get(id) ?? null,
      plugin: discovered.find((candidate) => candidate.installed && candidate.manifest?.id === id) ?? null,
    }),
  );
}
