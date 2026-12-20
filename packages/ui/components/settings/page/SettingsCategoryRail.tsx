"use client";

import { categoryOf } from "../../../lib/settingsCategories";
import { MORE_PANES, errorFor, groupTitle } from "../settings-page-model";
import styles from "../settings.module.css";
import type { SettingsPageView } from "./types";
import { isSettingChanged } from "./view-model";

export function SettingsCategoryRail({ view }: { view: SettingsPageView }) {
  return (
    <nav className={`${styles.categories} card`} aria-label="Settings categories">
      <h2 className={styles.categoriesTitle}>Categories</h2>
      <ul>
        {view.scopeGroups.map((group) => {
          const rows = view.inScope.filter(
            (setting) => categoryOf(setting.scope, setting.group) === group,
          );
          const needsAttention = rows.some(
            ({ key }) => view.invalid.has(key) || errorFor(key, view.errors) !== null,
          );
          const hasChanges = rows.some((setting) =>
            isSettingChanged(setting, view.drafts, view.invalid),
          );
          return (
            <li key={group}>
              <button
                type="button"
                className={styles.categoryButton}
                aria-current={group === view.activeCategory ? "true" : undefined}
                onClick={() => view.openCategory(view.activeTab, group)}
              >
                <span>{groupTitle(group, view.activeTab)}</span>
                {needsAttention ? (
                  <span className={`${styles.categoryNote} field-error`}>Needs attention</span>
                ) : hasChanges ? (
                  <span className={`${styles.categoryNote} muted`}>Changed</span>
                ) : null}
              </button>
            </li>
          );
        })}
        {view.scopeGroups.length > 0 && (
          <li className={styles.categoryDivider} aria-hidden="true" />
        )}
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
