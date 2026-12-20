"use client";

import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { useApi } from "../../lib/useApi";
import type {
  DownloadFolderApplyResponse,
  DownloadFolderPlanItem,
  DownloadFolderPlanResponse,
  ProviderView,
} from "../../lib/types";
import { Badge, Button, Card, Empty, ErrorNote, Loading, Table } from "../ui";

const STATE_BADGE: Record<
  DownloadFolderPlanItem["state"],
  { readonly label: string; readonly tone: string }
> = {
  present: { label: "Ready", tone: "ready" },
  missing: { label: "Missing", tone: "deferred" },
  "no-folder": { label: "No folder", tone: "deferred" },
  "different-folder": { label: "Custom path", tone: "neutral" },
  routed: { label: "Applied on each grab", tone: "neutral" },
  "no-base": { label: "No download root", tone: "planned" },
  manual: { label: "Set up in SABnzbd", tone: "planned" },
};

function providerLabel(provider: ProviderView): string {
  return provider.enabled ? provider.name : `${provider.name} (disabled)`;
}

function localSummary(folder: DownloadFolderPlanItem): string {
  if (folder.state === "manual") return "—";
  if (folder.localPath === null) {
    return folder.path === null ? "—" : "Not mapped to import.download_root";
  }
  return folder.localExists === true ? `${folder.localPath} (exists)` : `${folder.localPath} (missing)`;
}

/**
 * Our own media folder layout, planned against one download client.
 *
 * The same card serves Settings and the setup wizard: qBittorrent categories
 * are created with their folder, path-only torrent clients show where a grab
 * will be routed, and a mapped local folder can be created on this host.
 */
export function DownloadFoldersCard({
  providers,
  inSetup = false,
}: {
  providers: readonly ProviderView[];
  inSetup?: boolean;
}) {
  const candidates = providers.filter(
    (provider) => provider.kind === "download-client" && !provider.archived,
  );
  const [selectedId, setSelectedId] = useState("");
  const [repair, setRepair] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selected =
    candidates.find((provider) => provider.id === selectedId) ?? candidates[0] ?? null;
  const planPath =
    selected === null ? null : `/api/providers/${encodeURIComponent(selected.id)}/folders`;
  const plan = useApi<DownloadFolderPlanResponse>(planPath);

  if (selected === null) return null;

  const folders = plan.data?.folders ?? [];
  const canCreate = folders.some(
    (folder) =>
      folder.state === "missing" ||
      (folder.state === "no-folder" && repair) ||
      (folder.localPath !== null && folder.localExists === false),
  );
  const repairable = folders.some((folder) => folder.repairable);
  const actionLabel = inSetup ? "Create media folders" : "Create missing folders";

  async function apply(): Promise<void> {
    if (selected === null || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await apiJson<DownloadFolderApplyResponse>(
        `/api/providers/${encodeURIComponent(selected.id)}/folders`,
        "POST",
        { dryRun: false, repair },
      );
      const parts: string[] = [];
      if (result.created > 0) parts.push(`${result.created} client folder${result.created === 1 ? "" : "s"}`);
      if (result.repaired > 0) parts.push(`${result.repaired} repaired`);
      if (result.localCreated > 0) {
        parts.push(`${result.localCreated} local folder${result.localCreated === 1 ? "" : "s"}`);
      }
      if (result.failed > 0) parts.push(`${result.failed} failed`);
      setNotice(parts.length === 0 ? "Everything was already in place." : `${parts.join(", ")}.`);
      if (result.failed > 0) {
        const details = result.folders.flatMap((folder) => [
          folder.clientAction === "failed" && folder.clientDetail !== null
            ? `${folder.label}: ${folder.clientDetail}`
            : null,
          folder.localAction === "failed" && folder.localDetail !== null
            ? `${folder.label} local: ${folder.localDetail}`
            : null,
        ]).filter((line): line is string => line !== null);
        setError(details.join(" "));
      }
      plan.reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Media folders"
      subtitle={selected.name}
      actions={
        <div className="row">
          <label className="visually-hidden" htmlFor="download-folders-target">
            Download client
          </label>
          <select
            id="download-folders-target"
            className="input input-inline"
            value={selected.id}
            disabled={busy}
            onChange={(event) => {
              setSelectedId(event.target.value);
              setNotice(null);
              setError(null);
            }}
          >
            {candidates.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {providerLabel(provider)}
              </option>
            ))}
          </select>
          <Button small onClick={plan.reload} disabled={plan.loading}>Refresh</Button>
        </div>
      }
    >
      {plan.loading && plan.data === null && <Loading label="Planning media folders" />}
      {plan.error !== null && <ErrorNote>{plan.error}</ErrorNote>}
      {plan.data !== null && (
        <>
          <p className="small muted">{plan.data.note}</p>
          {plan.data.basePath !== null && (
            <p className="small">
              Download root: <strong>{plan.data.basePath}</strong>
              {plan.data.baseSource === "client" ? " (client default)" : " (provider setting)"}
            </p>
          )}
          {folders.length === 0 ? (
            <Empty title="No media types enabled" />
          ) : (
            <Table label="Media folders">
              <thead>
                <tr>
                  <th>Media</th>
                  <th>Category</th>
                  <th>Destination</th>
                  <th>Status</th>
                  <th>Local folder</th>
                </tr>
              </thead>
              <tbody>
                {folders.map((folder) => {
                  const badge = STATE_BADGE[folder.state];
                  return (
                    <tr key={folder.mediaType}>
                      <td>{folder.label}</td>
                      <td>{folder.category}</td>
                      <td>{folder.path ?? "—"}</td>
                      <td>
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                        {folder.state === "different-folder" && folder.existingPath !== null && (
                          <div className="small muted">Existing: {folder.existingPath}</div>
                        )}
                        {folder.state === "no-folder" && folder.existingName !== null && (
                          <div className="small muted">Existing category: {folder.existingName}</div>
                        )}
                      </td>
                      <td>{localSummary(folder)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
          {plan.data.mode !== "manual" && (
            <div className="stack" style={{ marginTop: 12 }}>
              {plan.data.mode === "categories" && repairable && (
                <label className="row small">
                  <input
                    type="checkbox"
                    checked={repair}
                    disabled={busy}
                    onChange={(event) => setRepair(event.target.checked)}
                  />
                  Also give categories without a folder their canonical path
                </label>
              )}
              <div className="toolbar">
                <Button
                  type="button"
                  variant="primary"
                  disabled={busy || !canCreate}
                  onClick={() => void apply()}
                >
                  {busy ? "Creating…" : actionLabel}
                </Button>
                {!canCreate && (
                  <span className="small muted">
                    {plan.data.mode === "paths"
                      ? "Folders are applied on each grab; nothing to create here."
                      : "Nothing missing."}
                  </span>
                )}
              </div>
              {notice !== null && <div className="small muted" role="status">{notice}</div>}
              {error !== null && <ErrorNote>{error}</ErrorNote>}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
