"use client";

/**
 * "From your storage": the shares this machine already mounts, offered as
 * library roots.
 *
 * The panel reads one route and writes nothing. A suggestion becomes a draft in
 * the folder pickers above, and Save roots stays the one writer, so a stray
 * click cannot change where the library lives. A row that is already chosen
 * says so instead of offering the same value again.
 */

import type { ReactNode } from "react";
import { useApi } from "../../lib/useApi";
import type {
  SetupStorageResponse,
  StoragePurpose,
  StorageRootSuggestion,
} from "../../lib/types";
import { Badge, Button, ErrorNote } from "../ui";

const PURPOSE_LABELS: Record<StoragePurpose, string> = {
  music: "Music",
  movie: "Movies",
  tv: "TV",
  download: "Downloads",
};

/** What a read-only share costs, said on the button that still works. */
const READ_ONLY_NOTE =
  "A read-only library root works: scanning and adopting read it. Organise and tag repair will refuse until it can write.";

export interface StorageHintsProps {
  /** The draft root per purpose, so a row can tell it is already the chosen one. */
  configured: Readonly<Partial<Record<StoragePurpose, string>>>;
  /** Fill the matching picker with this path; nothing here saves. */
  onPick: (purpose: StoragePurpose, path: string) => void;
  disabled?: boolean;
  /** Only this purpose's row, for a per-type folder tab. */
  purpose?: StoragePurpose;
  /** One row on a stack instead of a grid with its own introduction. */
  compact?: boolean;
  /** A shared destination takes any suggestion; the button names the folder, not a purpose. */
  shared?: boolean;
  /** Replaces the wizard's "Network storage tab" sentence; null renders nothing. */
  emptyHint?: ReactNode;
}

function StorageHintRow({
  suggestion,
  configured,
  onPick,
  disabled,
  shared,
}: {
  suggestion: StorageRootSuggestion;
  configured: Readonly<Partial<Record<StoragePurpose, string>>>;
  onPick: (purpose: StoragePurpose, path: string) => void;
  disabled: boolean;
  shared: boolean;
}) {
  const label = PURPOSE_LABELS[suggestion.purpose];
  const alreadySet = configured[suggestion.purpose] === suggestion.path;
  return (
    <div className="setup-folder">
      <div className="row">
        <strong>{label}</strong>
        {suggestion.readOnly && <Badge tone="neutral">read-only</Badge>}
      </div>
      <div className="mono small">{suggestion.path}</div>
      <div className="small muted">{suggestion.source}</div>
      <p className="setup-hint">{suggestion.reason}</p>
      {alreadySet ? (
        <p className="small muted">Already set.</p>
      ) : (
        <Button
          small
          disabled={disabled}
          title={suggestion.readOnly ? READ_ONLY_NOTE : undefined}
          onClick={() => onPick(suggestion.purpose, suggestion.path)}
        >
          {shared ? "Use this share" : `Use for ${label}`}
        </Button>
      )}
    </div>
  );
}

export function StorageHints({
  configured,
  onPick,
  disabled = false,
  purpose,
  compact = false,
  shared = false,
  emptyHint,
}: StorageHintsProps) {
  const answer = useApi<SetupStorageResponse>("/api/setup/storage/suggestions");

  if (answer.error !== null) return <ErrorNote>{answer.error}</ErrorNote>;
  if (answer.data === null) {
    // An empty answer is not noise above a picker that already works, so only
    // the wait gets a line.
    return answer.loading ? <p className="small muted">Looking for mounted shares…</p> : null;
  }
  const suggestions =
    purpose === undefined
      ? answer.data.suggestions
      : answer.data.suggestions.filter((suggestion) => suggestion.purpose === purpose);

  if (suggestions.length === 0) {
    if (emptyHint === null) return null;
    // Nothing to offer is still a question a person can have: the panel says
    // where a share would come from rather than leaving an empty gap that reads
    // as "this feature is broken".
    return (
      <p className="small muted">
        {emptyHint ?? (
          <>
            Shares already mounted on this machine appear here as library folders, named after
            what they look like. A NAS that is not mounted yet has its own{" "}
            <strong>Network storage</strong> tab when the scan has found one.
          </>
        )}
      </p>
    );
  }

  return (
    <div>
      {!compact && <h3>From your storage</h3>}
      {!compact && (
        <p className="setup-hint">
          These come from shares already mounted on this machine. Nothing is scanned and nothing
          is fetched.
        </p>
      )}
      <div className={compact ? "stack" : "setup-folder-grid"}>
        {suggestions.map((suggestion) => (
          <StorageHintRow
            key={`${suggestion.purpose}:${suggestion.path}`}
            suggestion={suggestion}
            configured={configured}
            onPick={onPick}
            disabled={disabled}
            shared={shared}
          />
        ))}
      </div>
    </div>
  );
}
