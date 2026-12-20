"use client";

import Link from "next/link";
import type { StorageListResponse, StorageMountsResponse } from "../../lib/types";
import type { ApiState } from "../../lib/useApi";
import { shareSummary, visibleShareCount } from "../../lib/storage-view";
import { StorageMark } from "../StorageMark";
import { StorageInventory } from "../storage/StorageInventory";
import { mountGuideKey, StorageMountGuide, useMountGuide } from "../storage/StorageMountGuide";
import { StorageShares } from "../storage/StorageShares";
import { ErrorNote, Loading } from "../ui";

export function NetworkStoragePane({ storage, inventory, scanning = false }: {
  storage: ApiState<StorageListResponse>;
  inventory: ApiState<StorageMountsResponse>;
  scanning?: boolean;
}) {
  const { guide, openGuide, closeGuide } = useMountGuide();
  const devices = storage.data?.devices ?? [];
  const mounts = inventory.data?.mounts ?? null;

  return (
    <div className="stack">
      {scanning && (
        <p className="small muted" role="status" data-scan-still-running>
          The scan is running. Confirmed file servers appear here as they are found.
        </p>
      )}
      <StorageInventory inventory={inventory} />
      {storage.error !== null && <ErrorNote>{storage.error}</ErrorNote>}
      {storage.loading && storage.data === null && <Loading label="Looking for file servers" />}
      {devices.length > 0 && (
        <section className="stack">
          <h3>Discovered file servers</h3>
          {devices.map((device) => (
            <article key={device.id} className="mount-device stack">
              <div className="row" style={{ flexWrap: "wrap", alignItems: "center" }}>
                <StorageMark vendor={device.vendor} />
                <h4>{device.name ?? device.host}</h4>
                <code className="small">{device.host}</code>
              </div>
              <p className="small muted">
                {shareSummary(device.shares) ?? "No shares listed"}
                {mounts !== null && device.shares.length > 0 && ` · ${visibleShareCount(device, mounts)} visible here`}
              </p>
              {device.mountState === "missing" && device.mount !== undefined && (
                <p className="small muted">Expected mount not visible at <code>{device.mount.containerPath}</code>.</p>
              )}
              {device.shares.length === 0 && (
                <p className="small muted">If listing needs an account, you can still enter a known share in the guide.</p>
              )}
              <div>
                <button type="button" className="button small"
                  onClick={(event) => openGuide({ deviceId: device.id }, event.currentTarget)}>Set up mounting…</button>
              </div>
              <details className="mount-guide-options">
                <summary>Detection details</summary>
                {device.shares.length > 0 && <StorageShares device={device} mounts={mounts}
                  onGuide={(share, button) => openGuide({ deviceId: device.id, share }, button)} />}
                {device.evidence.length > 0 && (
                  <ul className="small muted">
                    {device.evidence.map((entry) => <li key={entry.seen}>{entry.seen}</li>)}
                  </ul>
                )}
              </details>
            </article>
          ))}
        </section>
      )}
      {guide !== null && (
        <StorageMountGuide key={mountGuideKey(guide)} devices={devices} initial={guide} onClose={closeGuide} />
      )}
      <p className="setup-hint">
        Use the folder tabs to assign a mounted path. To scan again or manage devices later, open <Link href="/storage/">Storage</Link>.
      </p>
    </div>
  );
}
