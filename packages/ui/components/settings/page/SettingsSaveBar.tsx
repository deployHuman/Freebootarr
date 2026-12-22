"use client";

import { Button } from "../../ui";
import styles from "../settings.module.css";

/**
 * One save model for the whole page, made visible where the work is. The page
 * has always validated and written as one batch; the bar says how much is
 * waiting and how many places it touches, so Save cannot scroll away from the
 * field that was edited.
 */
export function SettingsSaveBar({
  dirtyCount,
  pendingCount,
  dirtyPages,
  invalidCount,
  busy,
  onSave,
  onDiscard,
}: {
  dirtyCount: number;
  /** Every draft waiting, valid or not: an invalid draft still needs Discard. */
  pendingCount: number;
  dirtyPages: number;
  invalidCount: number;
  busy: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className={styles.saveBar} role="region" aria-label="Unsaved settings">
      <div className={styles.saveBarText}>
        <strong>
          {busy
            ? "Saving…"
            : pendingCount === 0
              ? "No unsaved changes"
              : `${pendingCount} unsaved change${pendingCount === 1 ? "" : "s"}`}
        </strong>
        <span className="small muted">
          {invalidCount > 0
            ? `${invalidCount} value${invalidCount === 1 ? "" : "s"} need${invalidCount === 1 ? "s" : ""} attention before saving.`
            : pendingCount === 0
              ? "Edits stay drafts until Save."
              : dirtyPages > 1
                ? `Across ${dirtyPages} pages.`
                : "On this page."}
        </span>
      </div>
      <div className="row">
        {pendingCount > 0 && (
          <Button small variant="ghost" onClick={onDiscard} disabled={busy}>
            Discard
          </Button>
        )}
        <Button
          small
          variant="primary"
          onClick={onSave}
          disabled={busy || dirtyCount === 0 || invalidCount > 0}
        >
          {busy ? "Saving…" : `Save${dirtyCount > 0 ? ` (${dirtyCount})` : ""}`}
        </Button>
      </div>
    </div>
  );
}
