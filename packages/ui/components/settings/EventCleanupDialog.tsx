"use client";

/**
 * The preview/apply dialog for an event-log prune. It owns the selection, the
 * preview and the typed confirmation; the pane owns the stats it was opened
 * from and receives the applied result to refresh itself.
 */

import { useId, useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import {
  DEFAULT_PRUNE_SELECTION,
  DELETE_ALL_EVENTS_CONFIRMATION,
  EVENT_CLASSES,
  EVENT_PRUNE_SCOPE,
  EVENT_TYPE,
  eventClassLabel,
  formatEventCount,
  pruneRequest,
  pruneSelectionKey,
  type PruneSelection,
} from "../../lib/events";
import type { EventPruneResponse, EventPruneScope } from "../../lib/types";
import { ModalDialog } from "../controls/ModalDialog";
import { Button, ErrorNote, Field, Table, WarningNote, formatDate } from "../ui";
import styles from "./settings.module.css";

const PRUNE_PATH = "/api/events/prune";

const SCOPE_OPTIONS = [
  EVENT_PRUNE_SCOPE.retention,
  EVENT_PRUNE_SCOPE.before,
  EVENT_PRUNE_SCOPE.all,
] as const;

const SCOPE_LABEL: Readonly<Record<EventPruneScope, string>> = {
  [EVENT_PRUNE_SCOPE.retention]: "Older than the retention window",
  [EVENT_PRUNE_SCOPE.before]: "Older than a cut-off date",
  [EVENT_PRUNE_SCOPE.all]: "Everything in scope",
};

export function EventCleanupDialog({
  retentionDays,
  onClose,
  onApplied,
}: {
  readonly retentionDays: number | null;
  readonly onClose: () => void;
  readonly onApplied: (result: EventPruneResponse) => void;
}) {
  const heading = useId();
  const [selection, setSelection] = useState<PruneSelection>(DEFAULT_PRUNE_SELECTION);
  const [preview, setPreview] = useState<{ key: string; result: EventPruneResponse } | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [working, setWorking] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentKey = pruneSelectionKey(selection);
  const previewMatches = preview !== null && preview.key === currentKey;
  const matched = previewMatches ? preview.result.matched : 0;
  const needsConfirmation = selection.scope === EVENT_PRUNE_SCOPE.all;
  const confirmed = confirmation.trim() === DELETE_ALL_EVENTS_CONFIRMATION;
  const canApply = previewMatches && matched > 0 && (!needsConfirmation || confirmed);

  function update(patch: Partial<PruneSelection>): void {
    setSelection((current) => ({ ...current, ...patch }));
    setError(null);
  }

  function close(): void {
    if (working !== null) return;
    onClose();
  }

  async function previewPrune(): Promise<void> {
    if (working !== null) return;
    if (selection.scope === EVENT_PRUNE_SCOPE.before && selection.beforeDate.trim().length === 0) {
      setPreview(null);
      setError("Choose a cut-off date.");
      return;
    }
    setWorking("preview");
    setError(null);
    setPreview(null);
    try {
      const result = await apiJson<EventPruneResponse>(PRUNE_PATH, "POST", {
        ...pruneRequest(selection),
        dryRun: true,
      });
      setPreview({ key: pruneSelectionKey(selection), result });
    } catch (failure) {
      setPreview(null);
      setError(errorText(failure));
    } finally {
      setWorking(null);
    }
  }

  async function applyPrune(): Promise<void> {
    if (working !== null || !canApply) return;
    setWorking("apply");
    setError(null);
    try {
      const result = await apiJson<EventPruneResponse>(PRUNE_PATH, "POST", {
        ...pruneRequest(selection),
        dryRun: false,
        ...(needsConfirmation ? { confirm: confirmation.trim() } : {}),
      });
      onApplied(result);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setWorking(null);
    }
  }

  return (
    <ModalDialog className={styles.eventDialog} labelledBy={heading} onClose={close}>
      <header className={styles.eventDialogHeader}>
        <h2 id={heading}>Clean up events</h2>
        <Button small variant="ghost" onClick={close} disabled={working !== null}>
          Close
        </Button>
      </header>
      <div className={`${styles.eventDialogBody} stack`}>
        <p className="small muted">
          Preview first; nothing is deleted until you confirm. Decisions are never pruned.
        </p>

        <fieldset className={styles.scopeChoices}>
          <legend>What to delete</legend>
          {SCOPE_OPTIONS.map((scope) => (
            <label key={scope} className={styles.scopeChoice}>
              <input
                type="radio"
                name={`${heading}-scope`}
                value={scope}
                checked={selection.scope === scope}
                onChange={() => update({ scope })}
              />
              <span>
                {SCOPE_LABEL[scope]}
                {scope === EVENT_PRUNE_SCOPE.retention &&
                  retentionDays !== null &&
                  ` (${retentionDays} days)`}
              </span>
            </label>
          ))}
        </fieldset>

        {selection.scope === EVENT_PRUNE_SCOPE.before && (
          <Field
            label="Cut-off date (UTC)"
            hint="Events strictly before midnight UTC on this date are removed."
          >
            <input
              className="input"
              type="date"
              value={selection.beforeDate}
              onChange={(event) => update({ beforeDate: event.target.value })}
            />
          </Field>
        )}

        <Field label="Event class">
          <select
            className="select"
            value={selection.eventClass}
            onChange={(event) => update({ eventClass: event.target.value })}
          >
            <option value="">All classes</option>
            {EVENT_CLASSES.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </Field>

        {needsConfirmation && (
          <WarningNote title="This deletes every event in scope.">
            A full wipe cannot be undone.
          </WarningNote>
        )}

        <p className="small muted">
          The Settings → Audit trail is derived from <code>{EVENT_TYPE.settingsChanged}</code>{" "}
          events, so a cleanup can remove older audit rows too. Make a state backup first if you are
          unsure.
        </p>

        {previewMatches && preview !== null && (
          <div className={`card ${styles.recoveryPlan}`} role="status">
            <div className="card-body stack">
              <div>
                {preview.result.matched === 0
                  ? "Nothing matches this cleanup."
                  : `Would delete ${formatEventCount(preview.result.matched)}` +
                    (preview.result.oldestAt !== null
                      ? ` (${formatDate(preview.result.oldestAt)} → ${formatDate(preview.result.newestAt)})`
                      : "") +
                    `; ${preview.result.remaining} would remain.`}
              </div>
              {preview.result.byClass.length > 0 && (
                <Table label="Events the cleanup would delete">
                  <thead>
                    <tr>
                      <th>Class</th>
                      <th>Events</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.result.byClass.map((entry) => (
                      <tr key={entry.eventClass}>
                        <td className="small">{eventClassLabel(entry.eventClass)}</td>
                        <td className="small nowrap">{entry.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {preview.result.matched > 0 && (
                <div className="small muted">
                  One <code>{EVENT_TYPE.eventPruned}</code> record is kept after an applied cleanup.
                </div>
              )}
            </div>
          </div>
        )}

        {needsConfirmation && (
          <Field
            label={`Type ${DELETE_ALL_EVENTS_CONFIRMATION} to confirm`}
            hint="Required before the full wipe can be applied."
          >
            <input
              className="input"
              type="text"
              value={confirmation}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </Field>
        )}

        {error !== null && <ErrorNote>{error}</ErrorNote>}
      </div>
      <footer className={styles.eventDialogFooter}>
        <Button small variant="ghost" onClick={close} disabled={working !== null}>
          Cancel
        </Button>
        <Button
          small
          variant="ghost"
          onClick={() => void previewPrune()}
          disabled={working !== null}
        >
          {working === "preview" ? "Checking…" : "Preview cleanup"}
        </Button>
        <Button
          small
          variant="danger"
          onClick={() => void applyPrune()}
          disabled={!canApply || working !== null}
        >
          {working === "apply"
            ? "Deleting…"
            : matched > 0
              ? `Delete ${formatEventCount(matched)}`
              : "Delete events"}
        </Button>
      </footer>
    </ModalDialog>
  );
}
