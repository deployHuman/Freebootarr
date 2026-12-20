"use client";

import type { ReactNode } from "react";
import type { SettingsDescription } from "../../../lib/types";
import { SETTINGS_GROUP_COPY, SETTINGS_GROUP_IDS } from "../../../lib/settingsCopy";
import { Card } from "../../ui";
import { ExternalLookups } from "../ExternalLookups";

/**
 * Metadata is not a provider kind yet: its services are fixed consumers with
 * their own credentials and pacing. Online lookups keeps its dedicated editor;
 * the TMDB rows render through the Settings Save workflow like every other
 * override.
 */
export function MetadataTab({
  settings,
  renderSetting,
  onSettingsSaved,
}: {
  settings: readonly SettingsDescription[];
  renderSetting: (setting: SettingsDescription) => ReactNode;
  onSettingsSaved?: (() => void) | undefined;
}) {
  const tmdb = settings.filter((setting) => setting.group === SETTINGS_GROUP_IDS.tmdb);
  const tmdbCopy = SETTINGS_GROUP_COPY[SETTINGS_GROUP_IDS.tmdb];

  return (
    <div className="stack">
      <Card
        title="Online lookups"
        subtitle="Services that add metadata, artwork and fingerprint matching."
      >
        <ExternalLookups mode="settings" onSaved={onSettingsSaved} />
      </Card>

      {tmdb.length > 0 && (
        <Card
          title={tmdbCopy?.title ?? "TMDB"}
          subtitle={
            tmdbCopy?.subtitle ??
            "Language and request pacing for every TMDB lookup and shelf."
          }
        >
          {tmdb.map((setting) => renderSetting(setting))}
        </Card>
      )}
    </div>
  );
}
