"use client";

/**
 * The wizard's "I already have a settings export" path.
 *
 * Paste the JSON, preview it, then apply. Both calls go to the same route the
 * CLI uses: a preview is `POST /api/settings/apply?dryRun=true` and an apply is
 * the same body without the flag, so the preview is the batch the apply will
 * write and not a second opinion about it.
 */

import { useId, useRef, useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import type { SettingsApplyView } from "../../lib/types";
import { Button, ErrorNote, Field } from "../ui";

export function SettingsImportCard({ onApplied }: { onApplied?: () => void }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<{
    revision: number;
    document: unknown;
    result: SettingsApplyView;
  } | null>(null);
  const [applied, setApplied] = useState<SettingsApplyView | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);

  const runPreview = async (): Promise<void> => {
    let document: unknown;
    try {
      document = JSON.parse(text) as unknown;
    } catch {
      setError("That is not valid JSON; paste the whole file exactly as it was exported.");
      return;
    }
    const checkedRevision = revision.current;
    setBusy("preview");
    setError(null);
    setPreview(null);
    setApplied(null);
    try {
      const result = await apiJson<SettingsApplyView>(
        "/api/settings/apply?dryRun=true",
        "POST",
        document,
      );
      if (revision.current === checkedRevision) {
        setPreview({ revision: checkedRevision, document, result });
      }
    } catch (cause) {
      if (revision.current === checkedRevision) setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const runApply = async (): Promise<void> => {
    if (busy !== null || preview === null || preview.revision !== revision.current) return;
    setBusy("apply");
    setError(null);
    try {
      const result = await apiJson<SettingsApplyView>("/api/settings/apply", "POST", preview.document);
      setApplied(result);
      setPreview(null);
      onApplied?.();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="setup-restore" aria-label="Restore settings">
      <div className="setup-restore-heading">
        <p>Already have a Freebootarr settings export?</p>
        <button
          type="button"
          className="button ghost"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
          disabled={busy !== null}
        >
          {open ? "Close import" : "Import settings"}
        </button>
      </div>

      <div className="setup-restore-body" id={panelId} hidden={!open}>
        <Field label="Settings JSON" hint="Paste your export, then preview the changes before applying.">
          <textarea
            className="input"
            rows={8}
            value={text}
            disabled={busy === "apply"}
            placeholder='{"format":"freebootarr.settings","version":1,"settings":{…}}'
            onChange={(event) => {
              revision.current += 1;
              setText(event.target.value);
              setPreview(null);
              setApplied(null);
              setError(null);
            }}
          />
        </Field>

        {error !== null && <ErrorNote>{error}</ErrorNote>}

        <div className="toolbar">
          <Button onClick={() => void runPreview()} disabled={busy !== null || text.trim() === ""}>
            {busy === "preview" ? "Checking…" : "Preview"}
          </Button>
          <Button variant="primary" onClick={() => void runApply()} disabled={busy !== null || preview === null}>
            {busy === "apply" ? "Applying…" : "Apply these settings"}
          </Button>
        </div>

        {preview !== null && (
          <p className="small" role="status">
            {preview.result.added.length} new, {preview.result.changed.length} changed,{" "}
            {preview.result.unchanged.length} already at that value.
            {preview.result.added.length + preview.result.changed.length === 0 ? " Nothing to apply." : ""}
          </p>
        )}
        {applied !== null && (
          <p className="setup-success" role="status">
            Applied {applied.applied.length} {applied.applied.length === 1 ? "setting" : "settings"}.
          </p>
        )}
      </div>
    </section>
  );
}
