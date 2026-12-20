"use client";

/**
 * A directory inside this process, chosen from what actually exists.
 *
 * The wizard used to ask for these as free text, which is the wrong control in a
 * container: a typed host path does not exist in here, and a typed path that does
 * not exist *can* be created silently inside the writable layer — where a
 * `docker compose up --build` will take it away again. The choice is made one
 * level at a time by `PathBrowser`, which asks the server for one directory's
 * children instead of stuffing every mount into a `<select>`.
 *
 * `mount` is the distinction worth showing. A mount target is a volume or a bind
 * mount, so a write there outlives the container. Everything else is inside the
 * container's own writable layer: it survives a restart and not a recreate, and
 * that is exactly the mistake this control exists to prevent.
 *
 * A path that cannot be picked is still reachable by typing it, because a bind
 * mount's *subdirectory* is a legitimate answer. Choosing an unverified path
 * is explicit, and the warning for a discovered root stays beside the choice.
 */

import { useId, useState, type ReactNode } from "react";

import { Button } from "../ui";
import { FieldFrame } from "./FieldFrame";
import { PathBrowser } from "./PathBrowser";

export interface FsRootCandidate {
  readonly path: string;
  readonly mount: boolean;
  readonly ephemeral: boolean;
  readonly writable: boolean;
}

export interface RootPickerProps {
  label: ReactNode;
  /** The setting key; kept so every call site names the setting it fills. */
  keyName: string;
  value: string;
  /** The persisted value; omit for consumers without separate draft state. */
  savedValue?: string | undefined;
  hint?: string | null;
  /** The server's roots, used to warn about the selected value. */
  candidates: readonly FsRootCandidate[] | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string | null;
  /** Show a compact path summary and reveal the browser only while editing. */
  collapsible?: boolean;
  /** Controlled expanded state for a collapsible picker. */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

export function RootPicker({
  label,
  value,
  savedValue,
  hint = null,
  candidates,
  onChange,
  disabled = false,
  error = null,
  collapsible = false,
  expanded: expandedProp,
  onExpandedChange,
}: RootPickerProps) {
  const id = useId();
  const browserId = `${id}-browser`;
  const [internalExpanded, setInternalExpanded] = useState(false);
  const browserOpen = collapsible ? expandedProp ?? internalExpanded : true;

  function setBrowserOpen(next: boolean): void {
    if (!collapsible) return;
    if (expandedProp === undefined) setInternalExpanded(next);
    onExpandedChange?.(next);
  }

  const chosen = candidates?.find((candidate) => candidate.path === value);
  const offList = value.length > 0 && candidates !== null && chosen === undefined;
  const pending = savedValue !== undefined && value.trim() !== savedValue.trim();
  const current = savedValue ?? value;

  const warning =
    chosen === undefined
      ? null
      : !chosen.writable
        ? "This directory is not writable by the server, so an import would fail at the first copy."
        : chosen.ephemeral
          ? "This is inside the container, not a mounted volume: a write here survives a restart but not a rebuild."
          : null;

  const status = (
    <div className="muted" role="status" aria-label="Folder selection">
      {current.length > 0 && (
        <p>{savedValue === undefined ? "Current folder: " : "Saved folder: "}<code>{current}</code></p>
      )}
      {collapsible && current.length === 0 && value.trim().length === 0 && <p>No folder chosen.</p>}
      {pending && (
        <p>
          {value.length === 0 ? "Folder cleared (not saved)." : <>Selected folder (not saved): <code>{value}</code></>}
        </p>
      )}
      {warning !== null && <p className="folder-browser-warning">{warning}</p>}
      {offList && <p>Selected path is not in the detected roots.</p>}
    </div>
  );

  const initialPath = value.trim().length > 0 ? value.trim() : savedValue?.trim();
  const browser = (
    <PathBrowser
      id={id}
      value={value}
      savedPath={savedValue}
      {...(collapsible && initialPath !== undefined && initialPath.length > 0 ? { initialPath } : {})}
      onChange={(next) => {
        onChange(next);
        if (collapsible) setBrowserOpen(false);
      }}
      disabled={disabled}
      selectionStatus={collapsible ? undefined : status}
    />
  );
  const summary = (
    <div className="folder-picker-summary">
      <div className="folder-picker-summary-info">{status}</div>
      <Button
        small
        disabled={disabled}
        ariaExpanded={browserOpen}
        ariaControls={browserId}
        onClick={() => setBrowserOpen(!browserOpen)}
      >
        {browserOpen
          ? "Close folder browser"
          : current.length > 0 || value.trim().length > 0
            ? "Change folder"
            : "Choose folder"}
      </Button>
    </div>
  );

  return (
    <FieldFrame id={id} label={label} hint={hint} error={error} group className="folder-picker">
      {collapsible ? (
        <div className="folder-picker-collapsible">
          {summary}
          <div id={browserId} hidden={!browserOpen}>
            {browserOpen && browser}
          </div>
        </div>
      ) : (
        browser
      )}
    </FieldFrame>
  );
}
