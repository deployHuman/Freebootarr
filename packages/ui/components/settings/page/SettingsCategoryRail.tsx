"use client";

import { pageOf } from "../../../lib/settingsCategories";
import { MORE_PANES, errorFor, pageTitleFor } from "../settings-page-model";
import styles from "../settings.module.css";
import type { SettingsPageView } from "./types";
import { isSettingChanged } from "./view-model";

export function SettingsCategoryRail({ view }: { view: SettingsPageView }) {
  const matchesByPage = new Map<string, number>();
  if (view.filtering) {
    for (const setting of view.visible) {
      const page = pageOf(setting.scope, setting.group);
      matchesByPage.set(page, (matchesByPage.get(page) ?? 0) + 1);
    }
  }

  return (
    <nav className={`${styles.categories} card`} aria-label="Settings categories">
      <h2 className={styles.categoriesTitle}>Categories</h2>
      <ul>
        {view.pages.map((page) => {
          const rows = view.inScope.filter(
            (setting) => pageOf(setting.scope, setting.group) === page.id,
          );
          const needsAttention = rows.some(
            ({ key }) => view.invalid.has(key) || errorFor(key, view.errors) !== null,
          );
          const hasChanges = rows.some((setting) =>
            isSettingChanged(setting, view.drafts, view.invalid),
          );
          const matches = matchesByPage.get(page.id) ?? 0;
          return (
            <li key={page.id}>
              <button
                type="button"
                className={styles.categoryButton}
                aria-current={page.id === view.activeCategory ? "true" : undefined}
                onClick={() => view.openCategory(view.activeTab, page.id)}
              >
                <span>{pageTitleFor(view.activeTab, page.id)}</span>
                {needsAttention ? (
                  <span className={`${styles.categoryNote} field-error`}>Needs attention</span>
                ) : hasChanges ? (
                  <span className={`${styles.categoryNote} muted`}>Changed</span>
                ) : view.filtering && matches > 0 ? (
                  <span className={`${styles.categoryNote} muted`}>
                    {matches} {matches === 1 ? "match" : "matches"}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
        <li className={styles.categoryDivider} aria-hidden="true" />
        {MORE_PANES.map((pane) => (
          <li key={pane.id}>
            <button
              type="button"
              className={styles.categoryButton}
              aria-current={view.activeCategory === pane.id ? "true" : undefined}
              onClick={() => view.openCategory(view.activeTab, pane.id)}
            >
              <span>{pane.label}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
