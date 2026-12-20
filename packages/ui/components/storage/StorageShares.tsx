"use client";

import type { StorageDeviceView, StorageShareView, VisibleStorageMount } from "../../lib/types";
import { mountsForShare, protocolLabel, shareAccessLabel } from "../../lib/storage-view";
import { Badge, Table } from "../ui";
import { MountModeBadge } from "./MountModeBadge";

export function StorageShares({
  device, mounts, onGuide,
}: {
  device: StorageDeviceView;
  mounts: readonly VisibleStorageMount[] | null;
  onGuide: (share: StorageShareView, button: HTMLButtonElement) => void;
}) {
  return (
    <Table label={`Shares for ${device.name ?? device.host}`}>
      <thead>
        <tr><th>Share on the server</th><th>Discovery</th><th>Freebootarr mount</th><th /></tr>
      </thead>
      <tbody>
        {device.shares.map((share) => {
          const visible = mounts === null ? [] : mountsForShare(mounts, device, share);
          return (
            <tr key={`${share.protocol}:${share.name}`}>
              <td><Badge tone="neutral">{protocolLabel(share.protocol)}</Badge>{" "}<code>{share.name}</code></td>
              <td>
                {shareAccessLabel(share)}
                {share.readOnly !== undefined && (
                  <div className="small muted">NAS reports {share.readOnly ? "read-only" : "read/write"}</div>
                )}
              </td>
              <td>
                {mounts === null ? "Not checked" : visible.length === 0 ? "Not visible here" : (
                  visible.map((mount) => (
                    <div key={mount.path}><code>{mount.path}</code>{" · "}<MountModeBadge mode={mount.mode} /></div>
                  ))
                )}
              </td>
              <td>
                {share.protocol !== "webdav" && (
                  <button type="button" className="button ghost small"
                    aria-label={`Mount guide for ${share.name} (${protocolLabel(share.protocol)})`}
                    onClick={(event) => onGuide(share, event.currentTarget)}>Mount guide</button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
