"use client";

import { Button, ErrorNote, WarningNote } from "../ui";
import { SelectionBar } from "../media-collection/MediaCollection";
import type { WantedStateModel } from "./wanted-state";

export function WantedBulkBar({
  state,
  selecting,
  focus,
}: {
  state: WantedStateModel;
  selecting: boolean;
  focus: string | null;
}) {
  const {
    selectedCount,
    selectAllMatching,
    totalMatching,
    selectedIds,
    term,
    rows,
    bulkBusy,
    selectEveryMatch,
    runBulk,
    clearSelection,
    clearBulkMessages,
    bulkError,
    bulkWarning,
    bulkNotice,
  } = state;
  return (
    <>
      {selecting && selectedCount > 0 && <SelectionBar>
        <span className="small muted">
          {selectAllMatching
            ? `All ${totalMatching} matching selected`
            : selectedIds.size > 0
              ? `${selectedIds.size} selected`
              : "Select items for a bulk action."}
        </span>
        {focus === null && term === "" && totalMatching > rows.length && !selectAllMatching && (
          <Button small onClick={selectEveryMatch} disabled={bulkBusy !== null}>
            Select all {totalMatching} matching
          </Button>
        )}
        {(selectedIds.size > 0 || selectAllMatching) && (
          <>
            <Button small onClick={() => void runBulk("pause")} disabled={bulkBusy !== null}>
              {bulkBusy === "pause" ? "Pausing…" : "Pause (ignore)"}
            </Button>
            <Button small onClick={() => void runBulk("restore")} disabled={bulkBusy !== null}>
              {bulkBusy === "restore" ? "Restoring…" : "Restore to wanted"}
            </Button>
            <Button
              small
              variant="danger"
              onClick={() => void runBulk("delete")}
              disabled={bulkBusy !== null}
            >
              {bulkBusy === "delete" ? "Deleting…" : "Delete selected"}
            </Button>
            <Button
              small
              variant="ghost"
              onClick={() => {
                clearSelection();
                clearBulkMessages();
              }}
              disabled={bulkBusy !== null}
            >
              Clear selection
            </Button>
          </>
        )}
      </SelectionBar>}
      {bulkError !== null && <ErrorNote>{bulkError}</ErrorNote>}
      {bulkWarning !== null && <WarningNote>{bulkWarning}</WarningNote>}
      {bulkNotice !== null && <p className="small" role="status">{bulkNotice}</p>}
    </>
  );
}
