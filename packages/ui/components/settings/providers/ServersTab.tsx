"use client";

import type { ReactNode } from "react";
import { Badge, Card, ErrorNote, Planned } from "../../ui";
import type { SettingsDescription } from "../../../lib/types";
import { useServersTab } from "./provider-servers-state";
import { ServiceScanCard } from "./ServersTabScan";
import { ServersTabFormCard } from "./ServersTabForm";
import { ServersTabSearchCard } from "./ServersTabSearch";
import { ServersTabInstancesCard } from "./ServersTabInstances";

export function ServersTab({
  settings,
  renderSetting,
}: {
  settings: readonly SettingsDescription[];
  renderSetting: (setting: SettingsDescription) => ReactNode;
}) {
  const model = useServersTab(settings);
  const {
    addFromScan,
    discoverySettings,
    failure,
    implementations,
    integrationSettings,
    integrations,
    notice,
  } = model;

  return (
    <div className="stack">
      <p className="small muted" style={{ marginTop: 0 }}>
        Add a Jellyfin, Emby or Plex server so Freebootarr can see and search what you own. Scan
        your network or type its address. Refreshing only asks the server to rescan its own
        folders; nothing here changes your library.
      </p>

      {integrations.data?.envFallback === true && (
        <div className="row">
          <Badge tone="neutral">using environment settings</Badge>
        </div>
      )}
      {failure !== null && <ErrorNote>{failure}</ErrorNote>}
      {notice !== null && <div className="small muted">{notice}</div>}
      {integrations.error !== null && <ErrorNote>{integrations.error}</ErrorNote>}

      <ServiceScanCard
        implementations={implementations.data?.implementations ?? null}
        implementationsError={implementations.error}
        onAdd={addFromScan}
      />

      <ServersTabFormCard model={model} />

      <div className="grid grid-2">
        <ServersTabSearchCard model={model} />
        <ServersTabInstancesCard model={model} />
      </div>

      {integrationSettings.length > 0 && (
        <Card
          title="Media server policy"
          subtitle="Media-server search and refresh bounds, and Plex's client identity."
        >
          {integrationSettings.map((setting) => renderSetting(setting))}
        </Card>
      )}

      {discoverySettings.length > 0 && (
        <Card
          title="Network discovery"
          subtitle="Caps on the network scan used to find servers and devices."
        >
          {discoverySettings.map((setting) => renderSetting(setting))}
        </Card>
      )}

      <Planned title="Kodi" blockedBy="a Kodi adapter">
        Kodi is recognised, but not supported in this build yet.
      </Planned>
    </div>
  );
}
