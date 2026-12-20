/** Installed plugins, their manifests and analyses, and the supervisor's view of each. */

export interface PluginGrants {
  network: string[];
  readPaths: string[];
  writePaths: string[];
  secrets: string[];
  events: string[];
}

export interface PluginFinding {
  id: string;
  severity: string;
  title: string;
  detail?: string;
  evidence?: string;
}

export interface PluginAnalysis {
  findings: PluginFinding[];
  risk: string;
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
  status: string;
  manifest: PluginManifestView | null;
  error: string | null;
  installed: boolean;
  enabled: boolean;
  modified: boolean;
  risk: string | null;
  blocking: boolean;
  findings: PluginFinding[];
  grants: PluginGrants;
}

export interface PluginsResponse {
  dir: string;
  plugins: DiscoveredPlugin[];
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

export interface PluginRemoval {
  removed: { id: string; folder: string; forced: boolean };
}

export interface PluginAnalysisView {
  id: string;
  folder: string;
  enabled: boolean;
  modified: boolean;
  manifest: PluginManifestView | null;
  analysis: PluginAnalysis;
}

/** The supervisor's state for one plugin, mirroring `PluginHostStatus` in core. */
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

export interface PluginHostStatusView {
  id: string;
  state: PluginHostState;
  /** A `PluginFailureCode` when the state is `refused`, `crashed` or `disabled`. */
  code: string | null;
  reason: string | null;
  restarts: number;
  /** Epoch milliseconds; null until the plugin has had a state change. */
  since: number | null;
  registrations: PluginHostRegistration[];
}

export interface PluginHostListResponse {
  plugins: PluginHostStatusView[];
}

export interface PluginHostStatusResponse {
  status: PluginHostStatusView;
}
