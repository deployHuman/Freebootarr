"use client";

import { MediaLabel } from "../../media-switcher/MediaSwitcher";
import { ViewSwitcher } from "../../ui";
import type { Scope } from "../settings-page-model";
import styles from "../settings.module.css";

export function SettingsScopeTabs({
  tabs,
  activeTab,
  onChooseScope,
}: {
  tabs: readonly { id: Scope; label: string }[];
  activeTab: Scope;
  onChooseScope: (scope: Scope) => void;
}) {
  const activeLabel = tabs.find((entry) => entry.id === activeTab)?.label ?? activeTab;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <ViewSwitcher label="Settings scopes">
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`tab${activeTab === entry.id ? " active" : ""}`}
            aria-pressed={activeTab === entry.id}
            onClick={() => onChooseScope(entry.id)}
          >
            {entry.id === "shared" ? entry.label : <MediaLabel scope={entry.id} />}
          </button>
        ))}
      </ViewSwitcher>
      <p className={`${styles.scopeHint} small muted`}>
        {activeTab === "shared"
          ? "Shared settings apply to the whole install. Music, Movies and TV hold what is particular to one type."
          : `${activeLabel} settings apply only to ${activeLabel}. Shared settings apply to every type.`}
      </p>
    </div>
  );
}
