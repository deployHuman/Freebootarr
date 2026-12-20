"use client";

import Link from "next/link";
import { useState } from "react";
import { api, errorText } from "../../lib/api";
import type { StorageMountsResponse, VisibleStorageMount } from "../../lib/types";
import { invalidateApi, useApi, type ApiState } from "../../lib/useApi";
import {
  protocolLabel,
  storagePurposeSettingKey,
  storagePurposeSettingsHref,
  STORAGE_MOUNTS_ROUTE,
} from "../../lib/storage-view";
import { PathBrowser } from "../controls/PathBrowser";
import { Badge, Button, Card, Empty, ErrorNote, Loading, Table } from "../ui";
import { StorageAccessPanel } from "./StorageAccessPanel";
import { MountModeBadge } from "./MountModeBadge";

const PURPOSE_LABELS: Record<VisibleStorageMount["usedBy"][number], string> = {
  download: "Downloads",
  music: "Music",
  movie: "Movies",
  tv: "TV shows",
  library: "Shared library",
};

export function useStorageInventory(enabled = true): ApiState<StorageMountsResponse> {
  return useApi<StorageMountsResponse>(enabled ? STORAGE_MOUNTS_ROUTE : null);
}

export function recheckStorage(): void {
  invalidateApi("/api/storage", STORAGE_MOUNTS_ROUTE, "/api/setup/storage/suggestions", "/api/setup/roots");
}

export function StorageInventory({
  inventory,
  assignSuggestions = false,
}: {
  inventory: ApiState<StorageMountsResponse>;
  /** Offer saving an unconfigured mount as its suggested purpose's root. */
  assignSuggestions?: boolean;
}) {
  const [selected, setSelected] = useState<{ path: string; action: "browse" | "check" } | null>(null);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assigned, setAssigned] = useState<string | null>(null);
  const mounts = inventory.data?.mounts ?? [];
  const active = selected?.action === "check" || mounts.some((mount) => mount.path === selected?.path)
    ? selected
    : null;
  function toggle(path: string, action: "browse" | "check"): void {
    setSelected((current) => current?.path === path && current.action === action ? null : { path, action });
  }
  async function assignSuggestion(mount: VisibleStorageMount): Promise<void> {
    const purpose = mount.suggestedPurpose;
    if (purpose === undefined || assigning !== null) return;
    setAssigning(mount.path);
    setAssignError(null);
    setAssigned(null);
    try {
      await api<{ changed: string[] }>("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({
          updates: [
            {
              key: storagePurposeSettingKey(purpose),
              value: mount.path,
              note: "set from /storage",
            },
          ],
        }),
      });
      setAssigned(`${PURPOSE_LABELS[purpose]} folder set to ${mount.path}.`);
      recheckStorage();
      invalidateApi("/api/settings", "/api/media", "/api/setup");
    } catch (failure) {
      setAssignError(errorText(failure));
    } finally {
      setAssigning(null);
    }
  }
  return (
    <Card title="Available to Freebootarr" subtitle="Network mounts visible inside this app, whether or not Freebootarr set them up."
      actions={<Button small disabled={inventory.loading} onClick={recheckStorage}>Recheck mounts</Button>}>
      {inventory.error !== null && <ErrorNote>Couldn’t check mounts. {inventory.error}</ErrorNote>}
      {inventory.loading && <Loading label="Checking mounts" />}
      {inventory.data !== null && mounts.length === 0 && !inventory.loading && (
        <Empty title="No network mounts visible">
          Mount the share on the Docker host and expose that folder to Freebootarr, then recheck here. A discovered share is not mounted automatically.
        </Empty>
      )}
      {mounts.length > 0 && (
        <>
          <Table label="Mounts visible to Freebootarr">
            <thead>
              <tr><th>Network source</th><th>Freebootarr path</th><th>Mount access</th><th>Used by</th><th /></tr>
            </thead>
            <tbody>
              {mounts.map((mount) => (
                <tr key={mount.path}>
                  <td><Badge tone="neutral">{protocolLabel(mount.share.protocol)}</Badge>{" "}<code>{mount.source}</code></td>
                  <td><code>{mount.path}</code></td>
                  <td><MountModeBadge mode={mount.mode} /></td>
                  <td>
                    {mount.usedBy.length > 0 ? mount.usedBy.map((purpose) => PURPOSE_LABELS[purpose]).join(", ") : (
                      <>
                        <div className="muted">Not configured</div>
                        {mount.suggestedPurpose !== undefined && (
                          <div className="small">Suggested: {PURPOSE_LABELS[mount.suggestedPurpose]}</div>
                        )}
                      </>
                    )}
                  </td>
                  <td>
                    <div className="row" style={{ flexWrap: "wrap" }}>
                      <Button small variant="ghost" ariaLabel={`Browse ${mount.path}`} ariaExpanded={active?.path === mount.path && active.action === "browse"}
                        onClick={() => toggle(mount.path, "browse")}>Browse</Button>
                      <Button small ariaLabel={`Check access to ${mount.path}`}
                        onClick={() => toggle(mount.path, "check")}>Check access</Button>
                      {assignSuggestions && mount.suggestedPurpose !== undefined && (
                        <>
                          <Button
                            small
                            disabled={assigning !== null}
                            onClick={() => void assignSuggestion(mount)}
                          >
                            {assigning === mount.path
                              ? "Saving…"
                              : `Use for ${PURPOSE_LABELS[mount.suggestedPurpose]}`}
                          </Button>
                          <Link
                            className="button ghost small"
                            href={storagePurposeSettingsHref(mount.suggestedPurpose)}
                          >
                            Settings
                          </Link>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          {assignError !== null && (
            <ErrorNote>Couldn’t save the folder. {assignError}</ErrorNote>
          )}
          {assigned !== null && (
            <p className="small" role="status" style={{ color: "var(--green)" }}>{assigned}</p>
          )}
          <p className="small muted">
            Read/write describes the mount mode. Select Check access to check Freebootarr’s permissions without writing a file.
          </p>
        </>
      )}
      {active?.action === "browse" && (
        <section className="stack" aria-label={`Browse ${active.path}`}>
          <PathBrowser key={active.path} initialPath={active.path} />
        </section>
      )}
      {active?.action === "check" && <StorageAccessPanel key={active.path} path={active.path}
        onRecheck={recheckStorage} onClose={() => setSelected(null)} />}
    </Card>
  );
}
