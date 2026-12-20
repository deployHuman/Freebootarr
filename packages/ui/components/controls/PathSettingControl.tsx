"use client";

/**
 * A folder setting inside the generic Settings page.
 *
 * The path is chosen through the same `RootPicker` / `PathBrowser` the wizard
 * uses, and mounted shares that look like the setting's purpose are offered by
 * the same suggestion list. A draft is only written when the page saves, so
 * browsing and choosing a suggestion never change the setting by themselves.
 */

import { useState, type ReactNode } from "react";
import { storagePurposeOfSetting } from "../../lib/storage-view";
import type { StoragePurpose } from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { StorageHints } from "../storage/StorageHints";
import { RootPicker, type FsRootCandidate } from "./RootPicker";

export interface PathSettingControlProps {
  label: ReactNode;
  settingKey: string;
  value: string;
  savedValue?: string | undefined;
  hint?: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string | null;
}

export function PathSettingControl({
  label,
  settingKey,
  value,
  savedValue,
  hint = null,
  onChange,
  disabled = false,
  error = null,
}: PathSettingControlProps) {
  const roots = useApi<{ roots: FsRootCandidate[] }>("/api/setup/roots");
  const [expanded, setExpanded] = useState(false);
  const purpose = storagePurposeOfSetting(settingKey);
  const configured: Partial<Record<StoragePurpose, string>> =
    purpose === undefined
      ? { music: value, movie: value, tv: value, download: value }
      : { [purpose]: value };

  return (
    <div className="stack" style={{ gap: 8 }}>
      <RootPicker
        label={label}
        keyName={settingKey}
        hint={hint}
        value={value}
        savedValue={savedValue}
        candidates={roots.data?.roots ?? null}
        onChange={onChange}
        disabled={disabled}
        error={error}
        collapsible
        expanded={expanded}
        onExpandedChange={setExpanded}
      />
      {expanded && (
        <StorageHints
          {...(purpose === undefined ? {} : { purpose })}
          shared={purpose === undefined}
          configured={configured}
          onPick={(_purpose, path) => {
            onChange(path);
            setExpanded(false);
          }}
          disabled={disabled}
          compact
          emptyHint="No mounted share matches this setting yet. A share must be mounted into the container to appear in the folder browser above."
        />
      )}
    </div>
  );
}
