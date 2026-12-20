"use client";

/**
 * The scan's storage result, reduced to a pointer.
 *
 * The decision storage enables — where the files live and how they reach the
 * container — is answered in the Folders step, beside the folder pickers it
 * feeds. The scan's whole contribution is to say how many file servers it named,
 * so a person knows the Folders step has something waiting for them. The count
 * comes from the live stream and not the report, because devices arrive on their
 * own tick before the sweep finishes. Only a `confirmed` device is counted: the
 * server records confirmed rows only, so a `possible` one would make this
 * sentence disagree with the tab that lists what was recorded.
 */

import type { StorageCandidate } from "../../lib/types";

export interface StorageFindingsProps {
  /** Devices named so far. They arrive one host at a time, before the report. */
  candidates: readonly StorageCandidate[];
  /** Jump to the Folders step; absent outside the wizard. */
  onOpenFolders?: (() => void) | undefined;
}

export function StorageFindings({ candidates, onOpenFolders }: StorageFindingsProps) {
  const count = candidates.filter((candidate) => candidate.confidence === "confirmed").length;
  if (count === 0) return null;

  const noun = count === 1 ? "file server" : "file servers";
  const where = "Folders → Network storage";

  return (
    <p className="small muted" style={{ marginTop: 10 }}>
      {count} {noun} found — {count === 1 ? "it is" : "they are"} in{" "}
      {onOpenFolders === undefined ? (
        <strong>{where}</strong>
      ) : (
        <button
          type="button"
          onClick={onOpenFolders}
          style={{
            background: "none",
            border: 0,
            padding: 0,
            font: "inherit",
            color: "var(--amber)",
            textDecoration: "underline",
            cursor: "pointer",
          }}
        >
          {where}
        </button>
      )}
      .
    </p>
  );
}
