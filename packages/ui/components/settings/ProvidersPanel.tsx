"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { SettingsDescription } from "../../lib/types";
import { tabsFor } from "../../lib/settingsCategories";
import { Card, Empty, ViewSwitcher } from "../ui";
import styles from "./settings.module.css";
import { IndexersTab } from "./providers/IndexersTab";
import { MetadataTab } from "./providers/MetadataTab";
import { ServersTab } from "./providers/ServersTab";
import { SubtitlesTab } from "./providers/SubtitlesTab";

/**
 * Providers is one Settings object with peer views. Each tab owns one provider
 * kind (and the policy that applies to it); the policy rows are still Settings
 * overrides rendered through the page's Save workflow.
 */
export function ProvidersPanel({
  activeTab,
  onTabChange,
  rows,
  renderSetting,
  initialQuery = "",
  onSettingsSaved,
}: {
  activeTab: string;
  onTabChange: (tab: string) => void;
  rows: readonly SettingsDescription[];
  renderSetting: (setting: SettingsDescription) => ReactNode;
  initialQuery?: string;
  onSettingsSaved?: (() => void) | undefined;
}) {
  const tabs = tabsFor("providers");
  return (
    <div className="stack">
      <ViewSwitcher label="Provider settings">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`tab${activeTab === tab.id ? " active" : ""}`}
            aria-pressed={activeTab === tab.id}
            onClick={() => onTabChange(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </ViewSwitcher>

      {activeTab === "indexers" && (
        <IndexersTab settings={rows} renderSetting={renderSetting} initialQuery={initialQuery} />
      )}
      {activeTab === "metadata" && (
        <MetadataTab
          settings={rows}
          renderSetting={renderSetting}
          onSettingsSaved={onSettingsSaved}
        />
      )}
      {activeTab === "subtitles" && (
        <SubtitlesTab
          settings={rows}
          renderSetting={renderSetting}
          onSettingsSaved={onSettingsSaved}
        />
      )}
      {activeTab === "servers" && <ServersTab settings={rows} renderSetting={renderSetting} />}
      {activeTab === "notifications" && (
        <Card
          title="Notifications"
          subtitle="Send alerts to a webhook for the events you choose."
        >
          <div className={`${styles.tool} row`}>
            <Link className="button small" href="/events">
              Delivery status
            </Link>
            <span className="small muted">
              Check notification delivery or send a test on Events. The webhook and the
              events it sends are below.
            </span>
          </div>
          {(() => {
            const notifications = rows.filter((setting) => setting.group === "notifications");
            return notifications.length === 0 ? (
              <Empty title="No notification settings" />
            ) : (
              notifications.map((setting) => renderSetting(setting))
            );
          })()}
        </Card>
      )}
    </div>
  );
}
