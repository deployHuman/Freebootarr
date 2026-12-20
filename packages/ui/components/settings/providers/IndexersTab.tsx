"use client";

import type { ReactNode } from "react";
import { Card, ErrorNote, Planned, Button } from "../../ui";
import type { SettingsDescription } from "../../../lib/types";
import { Providers } from "../../Providers";
import { useIndexersTab } from "./provider-indexers-state";
import { CapabilitySummary } from "./IndexersTabCapabilities";
import { IndexersTabDefinitionsCard } from "./IndexersTabDefinitions";
import { IndexersTabModesCard } from "./IndexersTabModes";
import { IndexersTabSearchCard } from "./IndexersTabSearch";

export function IndexersTab({
  settings,
  renderSetting,
  initialQuery = "",
}: {
  settings: readonly SettingsDescription[];
  renderSetting: (setting: SettingsDescription) => ReactNode;
  initialQuery?: string;
}) {
  const model = useIndexersTab(settings, initialQuery);
  const {
    entries,
    implementations,
    indexerSettings,
    loadSnapshots,
    native,
    probe,
    probeBusy,
    probeError,
    probes,
    searchSettings,
    snapshots,
    snapshotsBusy,
    snapshotsError,
  } = model;

  return (
    <div className="stack">
      <p className="small muted" style={{ marginTop: 0 }}>
        Add a site, test that it answers, then search across everything you have enabled. A
        site this build knows needs its login; any Torznab or Newznab address works as it
        stands.
      </p>

      {implementations.error !== null ? (
        <ErrorNote>
          {implementations.error} — the protocol and privacy details could not be read; the
          rows themselves are still listed.
        </ErrorNote>
      ) : null}
      {probeError !== null ? <ErrorNote>{probeError}</ErrorNote> : null}
      {snapshotsError !== null ? <ErrorNote>{snapshotsError}</ErrorNote> : null}

      <Providers
        kind="site"
        headerActions={
          <Button small onClick={() => void loadSnapshots()} disabled={snapshotsBusy}>
            {snapshotsBusy ? "Loading…" : "Load capabilities"}
          </Button>
        }
        rowDetail={(provider) => {
          const entry = entries.find((item) => item.provider.id === provider.id);
          if (entry === undefined) return null;
          return (
            <CapabilitySummary
              entry={entry}
              probe={probes[entry.provider.id]}
              snapshot={snapshots[entry.provider.id]}
              busy={probeBusy !== null}
              onProbe={() => void probe(entry)}
            />
          );
        }}
      />

      <IndexersTabDefinitionsCard model={model} />
      <IndexersTabModesCard model={model} />
      <IndexersTabSearchCard model={model} />

      {indexerSettings.length > 0 && (
        <Card title="Indexer policy" subtitle="Limits that apply to every indexer.">
          {indexerSettings.map((setting) => renderSetting(setting))}
        </Card>
      )}

      {searchSettings.length > 0 && (
        <Card title="Search" subtitle="How a search spreads across indexers and how long it may take.">
          {searchSettings.map((setting) => renderSetting(setting))}
        </Card>
      )}

      <Planned title="Native definitions" blockedBy={native?.blockedBy} doc={native?.doc} status={native?.status ?? "planned"}>
        Sites that do not speak Torznab need a definition file with their own login and
        page layout. Each will be added as a definition you can inspect and test.
      </Planned>
    </div>
  );
}
