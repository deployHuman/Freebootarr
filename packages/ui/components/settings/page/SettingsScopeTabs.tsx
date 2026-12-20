"use client";

import Link from "next/link";
import { MediaLabel } from "../../media-switcher/MediaSwitcher";
import { PageIntro, ViewSwitcher } from "../../ui";
import type { Scope } from "../settings-page-model";

export function SettingsScopeTabs({
  tabs,
  activeTab,
  onChooseScope,
}: {
  tabs: readonly { id: Scope; label: string }[];
  activeTab: Scope;
  onChooseScope: (scope: Scope) => void;
}) {
  return (
    <>
      <PageIntro>
        Choose what to configure, then open a category. Default values stay visible when you
        change them. For a first install, start with <Link href="/setup">Setup</Link>.
      </PageIntro>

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
    </>
  );
}
