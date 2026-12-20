"use client";

import { useEffect, useRef, useState } from "react";
import type { StorageDeviceView, StorageShareView } from "../../lib/types";
import { MountPlanPanel } from "../setup/MountPlanPanel";
import { Button, Card, Field } from "../ui";
import { recheckStorage } from "./StorageInventory";

export interface MountGuideSelection {
  deviceId?: string;
  share?: StorageShareView;
}

export function mountGuideKey(selection: MountGuideSelection): string {
  return JSON.stringify([selection.deviceId, selection.share?.protocol, selection.share?.name]);
}

export function useMountGuide() {
  const [guide, setGuide] = useState<MountGuideSelection | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const openGuide = (selection: MountGuideSelection, button: HTMLButtonElement): void => {
    opener.current = button;
    setGuide(selection);
  };
  const closeGuide = (): void => {
    setGuide(null);
    opener.current?.focus();
  };
  return { guide, openGuide, closeGuide };
}

export function StorageMountGuide({ devices, initial, onClose }: {
  devices: readonly StorageDeviceView[];
  initial: MountGuideSelection;
  onClose: () => void;
}) {
  const guide = useRef<HTMLElement>(null);
  const [deviceId, setDeviceId] = useState(initial.deviceId ?? devices[0]?.id ?? "");
  const device = devices.find((row) => row.id === deviceId);
  const selectedShare = device?.id === initial.deviceId ? initial.share : undefined;
  useEffect(() => { guide.current?.focus(); }, []);

  return (
    <section ref={guide} tabIndex={-1} aria-label="Mount a share">
      <Card title="Mount a share" subtitle="Get instructions for the machine that runs the mount. Nothing is applied automatically.">
        {devices.length > 0 && (
          <Field label="File server">
            <select className="select" value={device?.id ?? ""} onChange={(event) => setDeviceId(event.target.value)}>
              <option value="" disabled>Choose a file server</option>
              {devices.map((row) => <option key={row.id} value={row.id}>{row.name ?? row.host}</option>)}
            </select>
          </Field>
        )}
        {device === undefined ? (
          <div className="stack">
            <p className="small muted">{devices.length === 0
              ? "Find a file server first. If it does not list shares, you can still enter a known SMB share name or NFS export."
              : "Choose the file server whose share you want to mount."}</p>
            <Button small variant="ghost" onClick={onClose}>Close mount guide</Button>
          </div>
        ) : (
          <MountPlanPanel key={device.id} device={device}
            {...(selectedShare === undefined ? {} : { initialShare: selectedShare })}
            onClose={onClose} onRecheck={recheckStorage} />
        )}
      </Card>
    </section>
  );
}
