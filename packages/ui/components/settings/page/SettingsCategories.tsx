"use client";

import { Fragment } from "react";
import { MORE_PANES } from "../settings-page-model";
import { pageDef } from "../../../lib/settingsCategories";
import type { SettingsDescription } from "../../../lib/types";
import { Card, PageIntro } from "../../ui";
import { AccessPanel } from "../AccessPanel";
import { DownloadsPanel } from "../DownloadsPanel";
import { EncryptionCard } from "../EncryptionCard";
import { ProvidersPanel } from "../ProvidersPanel";
import { SettingsExport } from "../../SettingsExport";
import {
  groupSubtitle,
  groupTitle,
  pageSubtitleFor,
  pageTitleFor,
} from "../settings-page-model";
import styles from "../settings.module.css";
import { SettingsCategoryCard } from "./SettingsCategoryCard";
import { SettingsOverview } from "./SettingsOverview";
import type { SettingsPageView } from "./types";

/**
 * One stable list of section cards carries every group the page may draw:
 * the active page's sections in order, then retained editors from another page
 * or scope left mounted but hidden. Keeping one keyed list is what lets an
 * uncommitted map row or chip survive navigating to another page and back.
 */
export function SettingsCategories({
  view,
  changedSettings,
}: {
  view: SettingsPageView;
  changedSettings: readonly SettingsDescription[];
}) {
  const pane = MORE_PANES.some((entry) => entry.id === view.activeCategory);
  const activePage =
    pane || view.activeCategory === undefined
      ? undefined
      : pageDef(view.activeTab, view.activeCategory);
  const dynamicPage =
    activePage === undefined && !pane && !view.filtering && view.activeCategory !== undefined
      ? {
          id: view.activeCategory,
          title: "",
          subtitle: "",
          kind: "rows" as const,
          sections: view.presentSections,
        }
      : activePage;
  const page = view.filtering ? undefined : dynamicPage;

  const cards = view.groups.flatMap((group) => {
    const activeHere =
      !view.filtering &&
      group.scope === view.activeTab &&
      group.page === view.activeCategory;
    if (activeHere && (page?.kind === "downloads" || page?.kind === "providers")) {
      return [];
    }
    const section = group.section ?? "";
    const sectionPage = pageDef(group.scope, group.page);
    const singlePage =
      activeHere && sectionPage !== undefined && sectionPage.sections.length === 1
        ? sectionPage
        : undefined;
    const title =
      view.filtering || group.section === null
        ? pageTitleFor(group.scope, group.page)
        : singlePage !== undefined
          ? singlePage.title
          : groupTitle(section, group.scope);
    const subtitle =
      view.filtering || group.section === null
        ? pageSubtitleFor(group.scope, group.page)
        : singlePage !== undefined
          ? singlePage.subtitle
          : groupSubtitle(section, group.scope);
    if (section === "auth" && group.scope === "shared") {
      const visible = group.rows.some((row) => view.visibleKeys.has(row.key));
      return [
        <div className={styles.category} key={group.id} hidden={!visible}>
          <AccessPanel settings={group.rows} renderSetting={view.renderSetting} />
        </div>,
      ];
    }
    if (section === "setup" && group.scope === "shared") {
      const visible = group.rows.some((row) => view.visibleKeys.has(row.key));
      return [
        <details className={styles.advanced} key={group.id} hidden={!visible}>
          <summary>Advanced limits</summary>
          <SettingsCategoryCard
            view={view}
            group={group}
            title={title}
            subtitle={subtitle}
          />
        </details>,
      ];
    }
    return [
      <SettingsCategoryCard
        key={group.id}
        view={view}
        group={group}
        title={title}
        subtitle={subtitle}
        destination={view.filtering}
      />,
    ];
  });

  const introTitle =
    page !== undefined && page.sections.length > 1 && page.subtitle !== ""
      ? page.subtitle
      : undefined;

  return (
    <>
      {view.filtering ? null : page?.kind === "overview" ? (
        <SettingsOverview view={view} changedSettings={changedSettings} />
      ) : page?.kind === "providers" && view.activeTab === "shared" ? (
        <div className={styles.category}>
          <ProvidersPanel
            activeTab={view.selectedCategoryTab(view.activeTab, "providers") ?? "indexers"}
            onTabChange={(tab) => view.setCategoryTab(view.activeTab, "providers", tab)}
            rows={view.visible}
            renderSetting={view.renderSetting}
            initialQuery={view.linkedQuery}
            onSettingsSaved={() => view.reloadHistory()}
          />
        </div>
      ) : page?.kind === "downloads" && view.activeTab === "shared" ? (
        <div className={styles.category}>
          <DownloadsPanel
            activeTab={view.selectedCategoryTab(view.activeTab, "downloads") ?? "clients"}
            onTabChange={(tab) => view.setCategoryTab(view.activeTab, "downloads", tab)}
            rows={view.visible}
            renderSetting={view.renderSetting}
            jobSetting={view.jobSetting}
          />
        </div>
      ) : introTitle !== undefined ? (
        <PageIntro>{introTitle}</PageIntro>
      ) : null}

      <Fragment key="setting-groups">
        <div className="stack">{cards}</div>
      </Fragment>

      {!view.filtering && page?.id === "server" && view.activeTab === "shared" && (
        <>
          <EncryptionCard />
          <Card
            title="Backup & transfer"
            subtitle="Export or import settings, a configuration backup or a full state archive."
          >
            <SettingsExport />
          </Card>
        </>
      )}
    </>
  );
}
