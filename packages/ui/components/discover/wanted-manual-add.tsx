"use client";

import { Button, Field } from "../ui";
import styles from "./discover.module.css";
import type { WantedStateModel } from "./wanted-state";

export function WantedManualAdd({ state }: { state: WantedStateModel }) {
  const {
    activeEnabled,
    busy,
    manualId,
    setManualId,
    manualUrl,
    setManualUrl,
    manualName,
    setManualName,
    manualReason,
    setManualReason,
    manualBest,
    setManualBest,
    addManually,
  } = state;
  return (
    <details className={styles.tools}>
      <summary>Add manually</summary>
      <div className="toolbar">
        <Field label="Provider ID">
          <input
            className="input"
            type="text"
            value={manualId}
            placeholder="e.g. musicbrainz release id"
            onChange={(event) => setManualId(event.target.value)}
          />
        </Field>
        <Field label="or a provider link" hint="MusicBrainz">
          <input
            className="input"
            type="text"
            value={manualUrl}
            placeholder="https://musicbrainz.org/release/…"
            onChange={(event) => setManualUrl(event.target.value)}
          />
        </Field>
        <Field label="Name">
          <input
            className="input"
            type="text"
            value={manualName}
            placeholder="display name (optional for a URL)"
            onChange={(event) => setManualName(event.target.value)}
          />
        </Field>
        <Field label="Reason">
          <input
            className="input"
            type="text"
            value={manualReason}
            placeholder="optional"
            onChange={(event) => setManualReason(event.target.value)}
          />
        </Field>
        <label className="small" style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
          <input
            type="checkbox"
            checked={manualBest}
            onChange={(event) => setManualBest(event.target.checked)}
          />
          Fetch best quality
        </label>
        <Button
          onClick={() => void addManually()}
          disabled={
            busy === "manual-add" ||
            !activeEnabled ||
            (manualUrl.trim() === "" &&
              (manualId.trim() === "" || manualName.trim() === ""))
          }
        >
          {busy === "manual-add" ? "Adding…" : "Add"}
        </Button>
      </div>
    </details>
  );
}
