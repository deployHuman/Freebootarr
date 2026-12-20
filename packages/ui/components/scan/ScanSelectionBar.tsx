"use client";

import { Button } from "../ui";
import { SelectionBar } from "../media-collection/MediaCollection";
import type { LibraryAdoptResponse } from "../../lib/types";

/** The sticky bar holding the adoption decision for the selected files. */
export function ScanSelectionBar({
  selectedCount,
  busy,
  hasSelection,
  hasResults,
  result,
  onAdopt,
  onReveal,
  onClear,
}: {
  selectedCount: number;
  busy: boolean;
  hasSelection: boolean;
  hasResults: boolean;
  result: LibraryAdoptResponse | null;
  onAdopt: (dryRun: boolean) => Promise<void>;
  onReveal: () => void;
  onClear: () => void;
}) {
  return (
    <SelectionBar sticky label="Selected scan files">
      <strong className="small">{selectedCount} selected</strong>
      <Button small disabled={busy || !hasSelection} onClick={() => void onAdopt(true)}>
        Preview re-import
      </Button>
      {result !== null && result.dryRun && result.counts.wouldAdopt > 0 && (
        <Button small disabled={busy} onClick={() => void onAdopt(false)}>
          Import {result.counts.wouldAdopt} files
        </Button>
      )}
      <Button
        small
        variant="ghost"
        disabled={!hasSelection && !hasResults}
        onClick={onReveal}
      >
        More actions
      </Button>
      <span className="spacer" />
      <Button small variant="ghost" disabled={busy || !hasSelection} onClick={() => onClear()}>
        Clear
      </Button>
    </SelectionBar>
  );
}
