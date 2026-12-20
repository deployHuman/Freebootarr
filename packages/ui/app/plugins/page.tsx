"use client";

import { useState, type ChangeEvent } from "react";
import { api, ApiError, apiJson, errorText } from "../../lib/api";
import { formatShortBytes } from "../../lib/bytes";
import { useApi } from "../../lib/useApi";
import type {
  DiscoveredPlugin,
  PluginAnalysis,
  PluginAnalysisView,
  PluginFinding,
  PluginGrants,
  PluginHostListResponse,
  PluginHostRegistration,
  PluginHostStatus,
  PluginHostStatusResponse,
  PluginInstallResult,
  PluginRemoval,
  PluginRisk,
} from "../../lib/types";
import { Shell } from "../../components/Shell";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  KeyValue,
  Loading,
  PageIntro,
  Table,
} from "../../components/ui";

interface PluginsResponse {
  dir: string;
  plugins: DiscoveredPlugin[];
}

interface PickedFile {
  path: string;
  size: number;
  content: string;
}

const KINDS = [
  ["client", "Fetches downloads from a service Freebootarr does not support."],
  ["indexer", "Adds a tracker description; no code runs."],
  ["source", "Adds a feed or a place to discover releases."],
  ["metadata", "Looks up details such as artist, album or runtime."],
  ["rater", "Ranks quality for one media type."],
  ["scorer", "Adds one preference to the score."],
  ["validator", "Adds a reason to reject a release; never hides one."],
];

const GATE_NOTE =
  "The checks catch a plugin that asks for more than its manifest declares; they cannot stop a plugin from misusing what you grant it. Install only what you trust.";

function riskTone(risk: PluginRisk | null): string {
  if (risk === "high") return "invalid";
  if (risk === "medium") return "partial";
  if (risk === "low") return "valid";
  return "neutral";
}

function hostTone(state: PluginHostStatus["state"] | null): string {
  if (state === "ready") return "valid";
  if (state === "starting") return "partial";
  if (state === "crashed" || state === "refused" || state === "disabled") return "invalid";
  return "neutral";
}

function registrationLabel(descriptor: PluginHostRegistration): string {
  return descriptor.kind === "scorer" && descriptor.component !== undefined
    ? `${descriptor.kind} ${descriptor.mediaType} · ${descriptor.component}`
    : `${descriptor.kind} ${descriptor.mediaType}`;
}

function severityTone(severity: PluginFinding["severity"]): string {
  if (severity === "blocking") return "invalid";
  if (severity === "warning") return "partial";
  return "neutral";
}

/** Strip the directory the browser prepends to every webkitRelativePath. */
function stripRoot(paths: string[]): string[] {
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

function grantSentences(grants: PluginGrants): string[] {
  const sentences: string[] = [];
  for (const host of grants.network) sentences.push(`Reaches ${host}.`);
  for (const path of grants.readPaths) sentences.push(`Reads ${path}.`);
  for (const path of grants.writePaths) sentences.push(`Writes to ${path}.`);
  for (const name of grants.secrets) sentences.push(`Reads the secret ${name} by name.`);
  for (const type of grants.events) sentences.push(`Subscribes to ${type}.`);
  return sentences.length === 0 ? ["No capability grants."] : sentences;
}

function grantsSummary(grants: PluginGrants): string {
  const parts: string[] = [];
  if (grants.network.length > 0) parts.push(`network (${grants.network.length})`);
  if (grants.readPaths.length > 0) parts.push(`read (${grants.readPaths.length})`);
  if (grants.writePaths.length > 0) parts.push(`write (${grants.writePaths.length})`);
  if (grants.secrets.length > 0) parts.push(`secrets (${grants.secrets.length})`);
  if (grants.events.length > 0) parts.push(`events (${grants.events.length})`);
  return parts.length === 0 ? "none" : parts.join(" · ");
}

export default function PluginsPage() {
  const plugins = useApi<PluginsResponse>("/api/plugins");
  const hostStatus = useApi<PluginHostListResponse>("/api/plugins/host");

  const discovered = plugins.data?.plugins ?? [];
  const valid = discovered.filter((plugin) => plugin.status === "valid").length;
  const active = discovered.filter((plugin) => plugin.enabled).length;
  const hostStatuses = hostStatus.data?.plugins ?? [];
  const statusById = new Map(hostStatuses.map((status) => [status.id, status]));
  const installedIds = discovered.flatMap((plugin) =>
    plugin.installed && plugin.manifest !== null ? [plugin.manifest.id] : [],
  );
  const hostRows = [...new Set([...installedIds, ...hostStatuses.map((status) => status.id)])].map(
    (id) => ({
      id,
      status: statusById.get(id) ?? null,
      plugin: discovered.find((candidate) => candidate.installed && candidate.manifest?.id === id) ?? null,
    }),
  );
  const ready = hostStatuses.filter((status) => status.state === "ready").length;

  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [pickError, setPickError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState<PluginInstallResult | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [refusals, setRefusals] = useState<Record<string, PluginFinding[]>>({});
  const [forceOpen, setForceOpen] = useState<Record<string, boolean>>({});

  const [hostBusy, setHostBusy] = useState<string | null>(null);
  const [hostNotices, setHostNotices] = useState<Record<string, string>>({});

  async function pickFiles(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    setPickError(null);
    setUploadError(null);
    setUploadResult(null);

    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) {
      setPicked([]);
      return;
    }

    try {
      const read = await Promise.all(
        files.map(async (file) => ({
          raw: file.webkitRelativePath.length > 0 ? file.webkitRelativePath : file.name,
          size: file.size,
          content: await file.text(),
        })),
      );
      const paths = stripRoot(read.map((file) => file.raw));
      setPicked(
        read.map((file, index) => ({
          path: paths[index] ?? file.raw,
          size: file.size,
          content: file.content,
        })),
      );
    } catch (error) {
      setPickError(errorText(error));
      setPicked([]);
    }
  }

  async function upload(): Promise<void> {
    if (picked.length === 0) return;
    setUploading(true);
    setUploadError(null);
    setUploadResult(null);

    const files: Record<string, string> = {};
    for (const file of picked) files[file.path] = file.content;

    try {
      const result = await apiJson<PluginInstallResult>("/api/plugins", "POST", { files });
      setUploadResult(result);
      plugins.reload();
    } catch (error) {
      setUploadError(
        error instanceof ApiError && error.details !== undefined
          ? `${error.message} (${JSON.stringify(error.details)})`
          : errorText(error),
      );
    } finally {
      setUploading(false);
    }
  }

  async function act(
    id: string,
    action: "activate" | "deactivate" | "remove" | "force-remove",
  ): Promise<void> {
    setBusy(id);
    setNotices((current) => ({ ...current, [id]: "" }));
    setRefusals((current) => ({ ...current, [id]: [] }));

    try {
      if (action === "activate") {
        const result = await apiJson<PluginInstallResult>(
          `/api/plugins/${encodeURIComponent(id)}/activate`,
          "POST",
          {},
        );
        setNotices((current) => ({ ...current, [id]: `${result.plugin.id} is active.` }));
        setForceOpen((current) => ({ ...current, [id]: false }));
      } else if (action === "deactivate") {
        await apiJson(`/api/plugins/${encodeURIComponent(id)}/deactivate`, "POST", {});
        setNotices((current) => ({ ...current, [id]: `${id} is deactivated.` }));
      } else {
        const forced = action === "force-remove";
        const removal = await api<PluginRemoval>(
          `/api/plugins/${encodeURIComponent(id)}${forced ? "?force=true" : ""}`,
          { method: "DELETE" },
        );
        setNotices((current) => ({
          ...current,
          [id]: `${removal.removed.id} removed${removal.removed.forced ? " (forced)" : ""}.`,
        }));
        setForceOpen((current) => ({ ...current, [id]: false }));
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const findings = (error.details as { findings?: PluginFinding[] } | undefined)?.findings;
        if (findings !== undefined && findings.length > 0) {
          setRefusals((current) => ({ ...current, [id]: findings }));
        }
        if (/active/i.test(error.message)) {
          setForceOpen((current) => ({ ...current, [id]: true }));
        }
        setNotices((current) => ({ ...current, [id]: error.message }));
      } else {
        setNotices((current) => ({ ...current, [id]: errorText(error) }));
      }
    } finally {
      setBusy(null);
      plugins.reload();
    }
  }

  async function hostAction(id: string, action: "run" | "stop"): Promise<void> {
    setHostBusy(id);
    setHostNotices((current) => ({ ...current, [id]: "" }));

    try {
      const result = await apiJson<PluginHostStatusResponse>(
        `/api/plugins/${encodeURIComponent(id)}/${action}`,
        "POST",
        {},
      );
      setHostNotices((current) => ({
        ...current,
        [id]: `${result.status.id} is ${result.status.state}.`,
      }));
    } catch (error) {
      if (error instanceof ApiError) {
        // The route maps a host refusal to 409 with a code; showing the code is
        // what turns "it did not start" into something an operator can look up.
        const code = (error.details as { code?: string } | undefined)?.code;
        setHostNotices((current) => ({
          ...current,
          [id]: code === undefined ? error.message : `${error.message} [${code}]`,
        }));
      } else {
        setHostNotices((current) => ({ ...current, [id]: errorText(error) }));
      }
    } finally {
      setHostBusy(null);
      plugins.reload();
      hostStatus.reload();
    }
  }

  const uploadCard = (
      <Card
        id="plugin-upload"
        title="Upload a plugin"
        subtitle="A folder with plugin.json inside"
      >
        <div className="small muted" style={{ marginBottom: 10 }}>
          Choose the plugin folder. Everything in it is checked and stored{" "}
          <strong>switched off</strong>; nothing runs during the upload. Read the
          findings, then activate it when you are satisfied. Plugins are not
          signed; install only what you trust.
        </div>

        <input
          aria-label="Plugin folder"
          className="input"
          type="file"
          multiple
          onChange={(event) => void pickFiles(event)}
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        />

        {pickError !== null && <ErrorNote>{pickError}</ErrorNote>}

        {picked.length > 0 && (
          <>
            <div className="divider" />
            <Table label="Selected plugin files">
              <thead>
                <tr><th>File</th><th>Size</th></tr>
              </thead>
              <tbody>
                {picked.map((file) => (
                  <tr key={file.path}>
                    <td className="mono small">{file.path}</td>
                    <td className="small muted">{formatShortBytes(file.size)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="small muted" style={{ marginTop: 8 }}>
              {picked.length} file{picked.length === 1 ? "" : "s"} ·{" "}
              {formatShortBytes(picked.reduce((total, file) => total + file.size, 0))} total
            </div>
            <div className="chip-row" style={{ marginTop: 10 }}>
              <Button variant="primary" onClick={() => void upload()} disabled={uploading}>
                {uploading ? "Uploading…" : "Upload bundle"}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setPicked([]);
                  setUploadResult(null);
                  setUploadError(null);
                }}
                disabled={uploading}
              >
                Clear
              </Button>
            </div>
          </>
        )}

        {uploadError !== null && <ErrorNote>{uploadError}</ErrorNote>}

        {uploadResult !== null && (
          <>
            <div className="divider" />
            <div className="chip-row" style={{ marginBottom: 8 }}>
              <Badge tone={uploadResult.plugin.enabled ? "valid" : "neutral"}>
                {uploadResult.plugin.enabled ? "active" : "inactive"}
              </Badge>
              <Badge tone={riskTone(uploadResult.analysis.risk)}>
                risk {uploadResult.analysis.risk}
              </Badge>
              {uploadResult.analysis.blocking && <Badge tone="invalid">blocking</Badge>}
              <span className="mono small">{uploadResult.plugin.id}</span>
            </div>
            <AnalysisBody analysis={uploadResult.analysis} grants={null} />
          </>
        )}

        <div className="divider" />
        <details>
          <summary className="small">
            What the checks do not protect against
          </summary>
          <div className="small faint" style={{ marginTop: 6 }}>
            {GATE_NOTE}
          </div>
        </details>
      </Card>
  );

  return (
    <Shell title="Plugins" subtitle="Extra capabilities you add, and what each may do">
      <PageIntro>
        A plugin can change what gets preferred, found, scored or fetched. It
        cannot change what gets recorded, so every decision stays explainable.
      </PageIntro>

      {plugins.error !== null && <ErrorNote>{plugins.error}</ErrorNote>}

      <Card
        title="Installed plugins"
        subtitle={
          plugins.data === null
            ? "Reading the plugin folder…"
            : "Every folder found, and what it contains"
        }
        actions={
          <div className="chip-row">
            {plugins.data !== null && (
              <>
                <Badge tone={active > 0 ? "valid" : "neutral"}>{active} active</Badge>
                <Badge tone={valid > 0 ? "valid" : "neutral"}>
                  {valid} valid / {discovered.length} found
                </Badge>
              </>
            )}
            <a className="button small" href="#plugin-upload">Upload plugin</a>
          </div>
        }
        tight
      >
        {plugins.data !== null && (
          <div className="small faint" style={{ margin: "10px 12px" }}>
            Plugin folder: <span className="mono">{plugins.data.dir}</span>
          </div>
        )}
        {plugins.loading && discovered.length === 0 ? (
          <Loading />
        ) : discovered.length === 0 ? (
          <Empty title="No plugin folders found">
            Add a plugin with the uploader, or copy its folder into the plugin
            directory. Nothing starts until you press Start in the host panel below.
          </Empty>
        ) : (
          <Table label="Installed plugins">
            <thead>
              <tr>
                <th>Folder</th>
                <th>Status</th>
                <th>Id / version</th>
                <th>Kinds</th>
                <th>Media</th>
                <th>Permissions</th>
                <th>Enabled</th>
                <th>Risk</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {discovered.map((plugin) => {
                const id = plugin.manifest?.id ?? null;
                const findings = id === null ? [] : refusals[id] ?? [];
                return (
                  <tr key={plugin.folder}>
                    <td className="mono small">{plugin.folder}</td>
                    <td>
                      <Badge tone={plugin.status}>{plugin.status}</Badge>
                      {plugin.error !== null && (
                        <div className="small" style={{ color: "var(--red)", marginTop: 4 }}>
                          {plugin.error}
                        </div>
                      )}
                    </td>
                    <td className="small">
                      {plugin.manifest === null ? "—" : (
                        <>
                          <div className="mono">{plugin.manifest.id}</div>
                          <div className="faint">v{plugin.manifest.version} · API {plugin.manifest.coreApi}</div>
                        </>
                      )}
                    </td>
                    <td>
                      <div className="chip-row">
                        {(plugin.manifest?.kinds ?? []).map((kind) => (
                          <span className="chip" key={kind}>{kind}</span>
                        ))}
                      </div>
                    </td>
                    <td className="small muted">
                      {plugin.manifest?.mediaTypes.join(", ") || "—"}
                    </td>
                    <td className="small muted">{grantsSummary(plugin.grants)}</td>
                    <td>
                      <Badge
                        tone={plugin.installed ? (plugin.enabled ? "valid" : "neutral") : "planned"}
                      >
                        {plugin.installed
                          ? plugin.enabled
                            ? "active"
                            : "inactive"
                          : "not installed"}
                      </Badge>
                    </td>
                    <td>
                      <Badge tone={riskTone(plugin.risk)}>{plugin.risk ?? "unknown"}</Badge>
                      {plugin.blocking && (
                        <div className="small" style={{ color: "var(--red)", marginTop: 4 }}>
                          blocking
                        </div>
                      )}
                      {plugin.modified && (
                        <div className="small" style={{ color: "var(--amber)", marginTop: 4 }}>
                          modified · re-activate
                        </div>
                      )}
                    </td>
                    <td>
                      {id === null || !plugin.installed ? (
                        <span className="small muted">
                          {id === null ? "—" : "upload or install this folder"}
                        </span>
                      ) : (
                        <div className="chip-row">
                          {plugin.enabled ? (
                            <Button
                              small
                              onClick={() => void act(id, "deactivate")}
                              disabled={busy === id}
                            >
                              Deactivate
                            </Button>
                          ) : (
                            <Button
                              small
                              variant="primary"
                              onClick={() => void act(id, "activate")}
                              disabled={busy === id}
                            >
                              Activate
                            </Button>
                          )}
                          <Button
                            small
                            variant="danger"
                            onClick={() => void act(id, "remove")}
                            disabled={busy === id}
                          >
                            Delete
                          </Button>
                          {forceOpen[id] === true && (
                            <Button
                              small
                              variant="danger"
                              onClick={() => void act(id, "force-remove")}
                              disabled={busy === id}
                            >
                              Force delete
                            </Button>
                          )}
                        </div>
                      )}
                      {id !== null && notices[id] !== undefined && notices[id] !== "" && (
                        <div className="small" style={{ marginTop: 6 }}>
                          {notices[id]}
                        </div>
                      )}
                      {findings.length > 0 && (
                        <ul
                          className="small"
                          style={{ color: "var(--red)", margin: "6px 0 0 16px", padding: 0 }}
                        >
                          {findings.map((finding) => (
                            <li key={`${finding.id}-${finding.title}`}>{finding.title}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      {uploadCard}

      <Card
        title="Plugin host"
        subtitle="Start and stop each plugin and see how it is doing"
        actions={
          <div className="chip-row">
            <Badge tone={ready > 0 ? "valid" : "neutral"}>{ready} ready</Badge>
            <Button small onClick={() => hostStatus.reload()} disabled={hostStatus.loading}>
              Refresh
            </Button>
          </div>
        }
        tight
      >
        {hostStatus.error !== null && <ErrorNote>{hostStatus.error}</ErrorNote>}

        {hostStatus.loading && hostRows.length === 0 ? (
          <Loading label="Reading host status" />
        ) : hostRows.length === 0 ? (
          <Empty title="No plugins are installed">
            Install one above. Nothing starts on install or activation; press Start
            when you want it running.
          </Empty>
        ) : (
          <>
            {hostStatuses.length === 0 && (
              <div className="small muted" style={{ margin: "10px 12px" }}>
                Nothing is running yet. Press Start on a row when you need it.
              </div>
            )}
            <Table label="Plugin host processes">
              <thead>
                <tr>
                  <th>Plugin</th>
                  <th>State</th>
                  <th>Code / reason</th>
                  <th>Restarts</th>
                  <th>What it adds</th>
                  <th>Controls</th>
                </tr>
              </thead>
              <tbody>
                {hostRows.map(({ id, status, plugin }) => {
                  const state = status?.state ?? "stopped";
                  const canStart =
                    plugin !== null &&
                    plugin.enabled &&
                    state !== "ready" &&
                    state !== "starting";
                  const canStop =
                    state === "ready" ||
                    state === "starting" ||
                    state === "crashed" ||
                    state === "refused";
                  return (
                    <tr key={id}>
                      <td className="mono small">
                        {id}
                        {plugin === null && (
                          <div className="faint">
                            not installed; its last state is kept until the server restarts
                          </div>
                        )}
                      </td>
                      <td>
                        <Badge tone={hostTone(status?.state ?? null)}>{state}</Badge>
                      </td>
                      <td className="small">
                        {status?.code === null || status?.code === undefined ? (
                          <span className="muted">—</span>
                        ) : (
                          <span className="mono">{status.code}</span>
                        )}
                        {status?.reason !== null && status?.reason !== undefined && (
                          <div className="faint" style={{ marginTop: 4 }}>
                            {status.reason}
                          </div>
                        )}
                      </td>
                      <td className="small muted">{status?.restarts ?? 0}</td>
                      <td className="small muted">
                        {status === null || status.registrations.length === 0
                          ? "—"
                          : status.registrations.map(registrationLabel).join(", ")}
                      </td>
                      <td>
                        <div className="chip-row">
                          {plugin !== null && (
                            <Button
                              small
                              variant="primary"
                              onClick={() => void hostAction(id, "run")}
                              disabled={hostBusy === id || !canStart}
                              title={plugin.enabled ? undefined : "Activate the plugin first"}
                            >
                              Start
                            </Button>
                          )}
                          {canStop && (
                            <Button
                              small
                              onClick={() => void hostAction(id, "stop")}
                              disabled={hostBusy === id}
                            >
                              Stop
                            </Button>
                          )}
                          {plugin === null && !canStop && (
                            <span className="small muted">—</span>
                          )}
                        </div>
                        {plugin !== null && !plugin.enabled && (
                          <div className="faint" style={{ marginTop: 4 }}>
                            inactive; activate it first
                          </div>
                        )}
                        {hostNotices[id] !== undefined && hostNotices[id] !== "" && (
                          <div className="small" style={{ marginTop: 6 }}>
                            {hostNotices[id]}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </>
        )}

        <div className="divider" />
        <div className="small muted">
          A plugin must be active before it can start, and must be activated again if
          its files change. One crash restarts it; a second crash switches it off
          until you activate it again. If Start is refused, the reason and its code
          appear in the row.
        </div>
      </Card>

      {discovered
        .filter((plugin) => plugin.manifest !== null)
        .map((plugin) => (
          <PluginAnalysisCard key={plugin.folder} plugin={plugin} />
        ))}

      <Card title="Plugin reference">
        <details>
          <summary className="small">Format, kinds and manifest example</summary>
          <div className="stack" style={{ marginTop: 10 }}>
            <h3 className="field-label">Plugin format</h3>
            <KeyValue
              items={[
                ["Plugin API", "1"],
                ["Manifest", "plugin.json (strict JSON)"],
                ["Permissions", "only those listed in the manifest"],
                ["Signing", "none — install only what you trust"],
              ]}
            />
            <div className="small muted">
              Reading plugin.json never runs the plugin. A misspelled field or capability is
              refused, so a typo cannot quietly change what it is allowed to do.
            </div>
            <h3 className="field-label">Plugin kinds</h3>
            <Table label="Plugin kinds">
              <thead>
                <tr><th>Kind</th><th>Contributes</th></tr>
              </thead>
              <tbody>
                {KINDS.map(([kind, description]) => (
                  <tr key={kind}>
                    <td><span className="chip">{kind}</span></td>
                    <td className="small muted">{description}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <h3 className="field-label">Manifest example</h3>
        <pre className="code">{`{
  "id": "org.example.edition-scorer",
  "name": "Edition scorer",
  "version": "1.0.0",
  "coreApi": 1,
  "entry": "main.js",
  "kinds": ["scorer"],
  "mediaTypes": ["movie", "music"],
  "components": ["preferred_edition"],
  "capabilities": {
    "network": [],
    "readPaths": [],
    "writePaths": [],
    "secrets": [],
    "events": ["decision.recorded"]
  }
}`}</pre>
            <div className="small faint">
              <span className="mono">coreApi</span> must be the plugin API this server
              supports — 1 for this build. A field or capability spelled differently is
              refused, so a typo cannot quietly change what the plugin may do.
            </div>
          </div>
        </details>
      </Card>
    </Shell>
  );
}

function PluginAnalysisCard({ plugin }: { plugin: DiscoveredPlugin }) {
  const id = plugin.manifest?.id ?? "";
  const detail = useApi<PluginAnalysisView>(
    id.length === 0 ? null : `/api/plugins/${encodeURIComponent(id)}/analysis`,
  );

  const analysis = detail.data?.analysis ?? null;
  const grants = detail.data?.manifest?.capabilities ?? plugin.grants;

  return (
    <Card
      title={`Checks · ${id}`}
      subtitle="What it declares, and what the checks found"
      actions={
        <Badge tone={riskTone(analysis?.risk ?? plugin.risk)}>
          risk {analysis?.risk ?? plugin.risk ?? "unknown"}
        </Badge>
      }
    >
      {detail.error !== null && <ErrorNote>{detail.error}</ErrorNote>}
      {analysis === null && detail.loading ? (
        <Loading label="Reading analysis" />
      ) : analysis === null ? (
        <Empty title="No analysis returned" />
      ) : (
        <AnalysisBody analysis={analysis} grants={grants} />
      )}
      <div className="divider" />
      <details>
        <summary className="small">
          What the checks do not protect against
        </summary>
        <div className="small faint" style={{ marginTop: 6 }}>
          {GATE_NOTE}
        </div>
      </details>
    </Card>
  );
}

function AnalysisBody({
  analysis,
  grants,
}: {
  analysis: PluginAnalysis;
  grants: PluginGrants | null;
}) {
  return (
    <>
      {analysis.blocking && (
        <div className="small" style={{ color: "var(--red)", marginBottom: 8 }}>
          This plugin cannot be activated until the blocking finding is fixed. Upload
          the corrected folder.
        </div>
      )}

      {analysis.summary.length > 0 && (
        <>
          <div className="small muted" style={{ marginBottom: 4 }}>What it says it does</div>
          <ul className="small" style={{ margin: "0 0 10px 16px", padding: 0 }}>
            {analysis.summary.map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </>
      )}

      <div className="small muted" style={{ marginBottom: 4 }}>What the checks found</div>
      {analysis.findings.length === 0 ? (
        <div className="small muted">No problems found.</div>
      ) : (
        <Table label="Plugin analysis findings">
          <thead>
            <tr><th>Severity</th><th>Finding</th><th>Evidence</th></tr>
          </thead>
          <tbody>
            {analysis.findings.map((finding) => (
              <tr key={`${finding.id}-${finding.title}`}>
                <td>
                  <Badge tone={severityTone(finding.severity)}>{finding.severity}</Badge>
                </td>
                <td className="small">
                  <div>{finding.title}</div>
                  <div className="faint mono">{finding.id}</div>
                  {finding.detail !== undefined && (
                    <div className="faint" style={{ marginTop: 4 }}>{finding.detail}</div>
                  )}
                </td>
                <td className="small">
                  {finding.evidence === undefined ? (
                    <span className="muted">—</span>
                  ) : (
                    <pre className="code small">{finding.evidence}</pre>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <div className="small muted" style={{ margin: "12px 0 4px" }}>What it is allowed to use</div>
      {grants === null ? (
        <div className="small muted">
          Its permissions are named in the summary above.
        </div>
      ) : (
        <ul className="small" style={{ margin: "0 0 0 16px", padding: 0 }}>
          {grantSentences(grants).map((sentence) => (
            <li key={sentence}>{sentence}</li>
          ))}
        </ul>
      )}
    </>
  );
}
