"use client";

import { categoryOf, defaultTab, isTabbedCategory } from "../../../lib/settingsCategories";
import { AccessPanel } from "../AccessPanel";
import { DownloadsPanel } from "../DownloadsPanel";
import { ProvidersPanel } from "../ProvidersPanel";
import { ScheduledTasksPanel } from "../ScheduledTasksPanel";
import { groupSubtitle, groupTitle } from "../settings-page-model";
import styles from "../settings.module.css";
import { Card } from "../../ui";
import { SettingsCategoryCard } from "./SettingsCategoryCard";
import type { SettingsPageView } from "./types";
import type { RenderedCategory } from "./view-model";

export function SettingsCategories({
  view,
  categories,
}: {
  view: SettingsPageView;
  categories: readonly RenderedCategory[];
}) {
  return (
    <>
      {!view.filtering && view.activeCategory === "providers" && view.activeTab === "shared" && (
        <div className={styles.category}>
          <ProvidersPanel
            activeTab={view.selectedCategoryTab(view.activeTab, "providers") ?? defaultTab("providers")}
            onTabChange={(tab) => view.setCategoryTab(view.activeTab, "providers", tab)}
            rows={view.inScope.filter(
              (setting) => categoryOf(setting.scope, setting.group) === "providers",
            )}
            renderSetting={view.renderSetting}
            initialQuery={view.linkedQuery}
            onSettingsSaved={() => view.reloadHistory()}
          />
        </div>
      )}
      {!view.filtering && view.activeCategory === "downloads" && view.activeTab === "shared" && (
        <div className={styles.category}>
          <DownloadsPanel
            activeTab={view.selectedCategoryTab(view.activeTab, "downloads") ?? defaultTab("downloads")}
            onTabChange={(tab) => view.setCategoryTab(view.activeTab, "downloads", tab)}
            rows={view.inScope.filter(
              (setting) => categoryOf(setting.scope, setting.group) === "downloads",
            )}
            renderSetting={view.renderSetting}
          />
        </div>
      )}
      {categories.map(({ id, category, scope, rows }) => {
        if (category === "jobs" && scope === "shared" && !view.filtering) {
          return (
            <div className={styles.category} key={id}>
              <Card title={groupTitle(category, scope)} subtitle={groupSubtitle(category, scope)}>
                <ScheduledTasksPanel
                  settings={rows}
                  renderSetting={view.renderSetting}
                  jobSetting={view.jobSetting}
                />
              </Card>
            </div>
          );
        }
        if (category === "auth" && scope === "shared" && !view.filtering) {
          return (
            <div className={styles.category} key={id}>
              <AccessPanel settings={rows} renderSetting={view.renderSetting} />
            </div>
          );
        }
        if (isTabbedCategory(category) && !view.filtering) return null;
        return (
          <SettingsCategoryCard
            key={id}
            view={view}
            category={category}
            scope={scope}
            rows={rows}
          />
        );
      })}
    </>
  );
}
