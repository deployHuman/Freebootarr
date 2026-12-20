"use client";

import type { SettingsDescription } from "../../../lib/types";
import { RadioStationsPanel } from "../RadioStationsPanel";
import type { SettingsPageView } from "./types";
import { radioErrorFor } from "./view-model";

export function SettingsRadioSection({
  view,
  stationsSetting,
  labelsSetting,
}: {
  view: SettingsPageView;
  stationsSetting: SettingsDescription;
  labelsSetting: SettingsDescription;
}) {
  const stations = view.draftFor(stationsSetting);
  const labels = view.draftFor(labelsSetting);
  const radioError = radioErrorFor(
    stationsSetting,
    labelsSetting,
    view.drafts,
    view.errors,
  );

  return (
    <div
      id="setting-radio.stations"
      data-setting="radio.stations"
      data-scope="music"
    >
      <span id="setting-radio.station_labels" aria-hidden="true" />
      <RadioStationsPanel
        stations={stations.value}
        labels={labels.value}
        defaults={{
          stations: stationsSetting.default,
          labels: labelsSetting.default,
        }}
        locale={view.radioLocale}
        onChange={(stationsValue, labelsValue) => {
          view.change(stationsSetting, stationsValue);
          view.change(labelsSetting, labelsValue);
        }}
        onReset={() => view.resetRadio([stationsSetting, labelsSetting])}
        canReset={stationsSetting.isOverride || labelsSetting.isOverride}
        disabled={view.busy}
        error={radioError}
      />
    </div>
  );
}
