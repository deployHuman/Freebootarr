"use client";

import { LidarrImportPanel } from "../LidarrImportPanel";
import type { SettingsDescription } from "../../lib/types";

/** The options folded above the scan history: fingerprinting and Lidarr import. */
export function ScanOptions({
  fingerprint,
  onFingerprintChange,
  settings,
  onLidarrSaved,
}: {
  fingerprint: boolean;
  onFingerprintChange: (checked: boolean) => void;
  settings: readonly SettingsDescription[] | null;
  onLidarrSaved: (settings: readonly SettingsDescription[] | null) => void;
}) {
  return (
    <>
      <details className="scan-options" style={{ marginBottom: 12 }}>
        <summary className="small">Scan options</summary>
        <label className="small" style={{ display: "block", marginTop: 6 }}>
          <input
            type="checkbox"
            checked={fingerprint}
            onChange={(event) => onFingerprintChange(event.target.checked)}
          />{" "}
          Fingerprint untagged music (needs fpcalc and an AcoustID key)
        </label>
      </details>
      <details className="scan-options" style={{ marginBottom: 12 }} data-lidarr-import="details">
        <summary className="small">Import from Lidarr (optional)</summary>
        <LidarrImportPanel settings={settings} onSaved={onLidarrSaved} />
      </details>
    </>
  );
}
