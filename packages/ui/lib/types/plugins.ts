export type PluginRisk = "low" | "medium" | "high";

export type PluginFindingSeverity = "blocking" | "warning" | "info";

export interface PluginFinding {
  id: string;
  severity: PluginFindingSeverity;
  title: string;
  detail?: string;
  evidence?: string;
}

export interface PluginGrants {
  network: string[];
  readPaths: string[];
  writePaths: string[];
  secrets: string[];
  events: string[];
}

export interface PluginAnalysis {
  findings: PluginFinding[];
  risk: PluginRisk;
  blocking: boolean;
  summary: string[];
}

export interface PluginManifestView {
  id: string;
  name: string;
  version: string;
  coreApi: number;
  kinds: string[];
  mediaTypes: string[];
  components: string[];
  protocol: string | null;
  capabilities: PluginGrants;
}

export interface DiscoveredPlugin {
  folder: string;
  manifestPath: string;
  status: "valid" | "incompatible" | "invalid";
  manifest: PluginManifestView | null;
  error: string | null;
  installed: boolean;
  enabled: boolean;
  modified: boolean;
  risk: PluginRisk | null;
  blocking: boolean;
  findings: PluginFinding[];
  grants: PluginGrants;
}

export interface PluginStateView {
  id: string;
  folder: string;
  enabled: boolean;
  installedAt: string;
  installedBy: string;
  activatedAt: string | null;
  activatedBy: string | null;
  manifestHash: string;
  modified: boolean;
}

export interface PluginInstallResult {
  plugin: PluginStateView;
  analysis: PluginAnalysis;
}

export interface PluginAnalysisView {
  id: string;
  folder: string;
  enabled: boolean;
  modified: boolean;
  manifest: PluginManifestView | null;
  analysis: PluginAnalysis;
}

/** Mirrors `PluginHostStatus` in `packages/core/src/plugins/host.ts`. */
export type PluginHostState =
  | "stopped"
  | "starting"
  | "ready"
  | "crashed"
  | "refused"
  | "disabled";

export interface PluginHostRegistration {
  kind: "rater" | "scorer" | "validator";
  id: string;
  version: number;
  mediaType: string;
  priority?: number;
  /** Present on a rater, best first. */
  ladder?: string[];
  /** Present on a scorer: the one component it owns. */
  component?: string;
}

export interface PluginHostStatus {
  id: string;
  state: PluginHostState;
  code: string | null;
  reason: string | null;
  restarts: number;
  /** Epoch milliseconds; null until the plugin has had a state change. */
  since: number | null;
  registrations: PluginHostRegistration[];
}

export interface PluginHostListResponse {
  plugins: PluginHostStatus[];
}

export interface PluginHostStatusResponse {
  status: PluginHostStatus;
}

export interface PluginRemoval {
  removed: { id: string; folder: string; forced: boolean };
}
