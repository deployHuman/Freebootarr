"use client";

import { Badge, Card, Empty, Loading, Table } from "../../ui";
import type { ServersTabModel } from "./provider-servers-state";
import { ServersTabInstanceRow } from "./ServersTabInstanceRow";

export function ServersTabInstancesCard({ model }: { model: ServersTabModel }) {
  const { instances, integrations } = model;

  return (
        <Card
          title="Instances"
          subtitle="Test, refresh or remove"
          actions={<Badge tone="neutral">{instances.length}</Badge>}
        >
          {integrations.loading && integrations.data === null && <Loading label="Loading instances" />}
          {!integrations.loading && instances.length === 0 && (
            <Empty title="No instances configured">
              Add one above. The Jellyfin environment fallback still works when no Jellyfin
              instance is stored.
            </Empty>
          )}
          {instances.length > 0 && (
            <Table label="Integration instances">
              <thead>
                <tr>
                  <th>Instance</th>
                  <th>Status</th>
                  <th><span className="visually-hidden">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {instances.map((instance) => (
                  <ServersTabInstanceRow key={instance.id} instance={instance} model={model} />
                ))}
              </tbody>
            </Table>
          )}
        </Card>
  );
}
