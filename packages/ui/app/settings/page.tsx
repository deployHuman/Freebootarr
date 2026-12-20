"use client";

import { Shell } from "../../components/Shell";
import { AccessPanel } from "../../components/settings/AccessPanel";
import { SettingsCategories } from "../../components/settings/page/SettingsCategories";
import { SettingsCategoryRail } from "../../components/settings/page/SettingsCategoryRail";
import { SettingsNotices } from "../../components/settings/page/SettingsNotices";
import { SettingsPanes } from "../../components/settings/page/SettingsPanes";
import { SettingsScopeTabs } from "../../components/settings/page/SettingsScopeTabs";
import { SettingsToolbar } from "../../components/settings/page/SettingsToolbar";
import { useSettingsPage } from "../../components/settings/page/settings-page-state";
import styles from "../../components/settings/settings.module.css";
import { Button, Empty, Loading } from "../../components/ui";

export default function SettingsPage() {
  const page = useSettingsPage();
  const { settings, view } = page;

  return (
    <Shell
      title="Settings"
      subtitle="Change how this server behaves"
      actions={
        <Button
          variant="primary"
          small
          onClick={() => void page.save()}
          disabled={page.busy || page.dirtyCount === 0 || page.invalidCount > 0}
        >
          {page.busy ? "Saving…" : `Save${page.dirtyCount > 0 ? ` (${page.dirtyCount})` : ""}`}
        </Button>
      }
    >
      <SettingsScopeTabs
        tabs={page.tabs}
        activeTab={page.activeTab}
        onChooseScope={page.chooseScope}
      />

      <SettingsNotices
        disabledScope={page.disabledScope}
        message={page.message}
        errors={page.errors}
        settingsError={settings.error}
        showingAccessOnly={view.showingAccessOnly}
        hiddenInvalid={page.hiddenInvalid}
        firstHiddenInvalid={page.firstHiddenInvalid}
        onShowInvalid={page.showInvalid}
      />

      {settings.data === null ? (
        settings.loading ? (
          <Loading />
        ) : view.showingAccessOnly ? (
          <div className={`${styles.workspace} stack`}>
            <div className="small muted">
              Settings could not be read with this token, so only Access is shown. Everything else
              needs a token with read or settings access.
            </div>
            <div className={`${styles.category} stack`}>
              <AccessPanel settings={[]} renderSetting={() => null} />
            </div>
          </div>
        ) : (
          <Empty title="Settings unavailable" />
        )
      ) : (
        <div className={`${styles.workspace} stack`}>
          <SettingsToolbar
            searchInput={page.searchInput}
            filter={page.filter}
            onFilterChange={page.setFilter}
            changedOnly={page.changedOnly}
            onChangedOnlyChange={page.setChangedOnly}
            changedCount={view.changedCount}
            scopeLabel={view.scopeLabel}
            filtering={view.filtering}
            onClearFilters={page.clearFiltersAndFocus}
          />

          <div className={view.filtering ? undefined : styles.layout}>
            {!view.filtering && <SettingsCategoryRail view={view} />}

            <div className={`${styles.content} stack`}>
              {view.filtering && view.inScope.length > 0 && (
                <p className="muted" role="status">
                  {view.visible.length} {view.changedOnly ? "changed " : ""}
                  {view.visible.length === 1 ? "setting" : "settings"} in {view.scopeLabel}
                  {view.query === "" ? "" : ` matching “${view.query}”`}
                </p>
              )}
              <SettingsCategories view={view} categories={page.sortedCategories} />
              <SettingsPanes view={view} settings={settings.data} history={page.history} />
            </div>
          </div>
        </div>
      )}
    </Shell>
  );
}
