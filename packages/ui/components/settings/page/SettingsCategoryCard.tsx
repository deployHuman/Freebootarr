"use client";

import Link from "next/link";
import type { SettingsDescription } from "../../../lib/types";
import { Card } from "../../ui";
import { groupSubtitle, groupTitle, type Scope } from "../settings-page-model";
import styles from "../settings.module.css";
import { SettingsRadioSection } from "./SettingsRadioSection";
import type { SettingsPageView } from "./types";

export function SettingsCategoryCard({
  view,
  category,
  scope,
  rows,
}: {
  view: SettingsPageView;
  category: string;
  scope: Scope;
  rows: readonly SettingsDescription[];
}) {
  const radioStationsSetting = view.radioStationsSetting;
  const radioLabelsSetting = view.radioLabelsSetting;
  const radioPanelReady =
    radioStationsSetting !== undefined && radioLabelsSetting !== undefined;
  const radioGroup = category === "radio" && scope === "music" && radioPanelReady;
  const radioVisible =
    radioGroup &&
    (view.visibleKeys.has("radio.stations") || view.visibleKeys.has("radio.station_labels"));
  const rowSettings = radioGroup
    ? rows.filter(
        (setting) =>
          setting.key !== "radio.stations" &&
          setting.key !== "radio.station_labels",
      )
    : rows;
  const artworkSettings =
    category === "metadata" && scope === "shared"
      ? rows.filter((setting) => setting.group === "artwork")
      : [];
  const cardRows =
    artworkSettings.length > 0
      ? rowSettings.filter((setting) => setting.group !== "artwork")
      : rowSettings;

  return (
    <div
      className={styles.category}
      hidden={!rows.some(({ key }) => view.visibleKeys.has(key))}
    >
      <Card title={groupTitle(category, scope)} subtitle={groupSubtitle(category, scope)}>
        {category === "metadata" && scope === "shared" && (
          <div className={`${styles.tool} row`}>
            <Link className="button small" href="/library?panel=metadata">
              Open Metadata &amp; artwork
            </Link>
            <span className="small muted">
              Refresh metadata from TMDB and follow with NFO and artwork writes when
              the switch below is on; the Write card still previews, applies and
              undoes standalone writes. The local artwork cache and its cleanup live
              on the Library page; its settings are below. Banners, clearart, disc
              art and landscapes need the Fanart.tv key under Providers → Metadata.
            </span>
          </div>
        )}
        {radioVisible &&
          radioStationsSetting !== undefined &&
          radioLabelsSetting !== undefined && (
            <SettingsRadioSection
              view={view}
              stationsSetting={radioStationsSetting}
              labelsSetting={radioLabelsSetting}
            />
          )}
        <div>{cardRows.map(view.renderSlot)}</div>
        {artworkSettings.length > 0 && (
          <div>
            <div className="divider" />
            <h3 className="field-label" style={{ marginTop: 0 }}>
              Artwork cache
            </h3>
            <p className="small muted" style={{ marginTop: 0 }}>
              Provider images cached outside your media folders so pages load
              posters locally and library writes copy them instead of downloading
              them again. Status, fetching and pruning are in{" "}
              <Link href="/library?panel=metadata">Library → Metadata &amp; artwork</Link>.
            </p>
            <div>{artworkSettings.map(view.renderSlot)}</div>
          </div>
        )}
      </Card>
    </div>
  );
}
