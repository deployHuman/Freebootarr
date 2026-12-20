"use client";

import { Card } from "../../ui";
import type { IndexersTabModel } from "./provider-indexers-state";

export function IndexersTabModesCard({ model }: { model: IndexersTabModel }) {
  const { modesSeen } = model;

  return (
      <div className="grid grid-2">
        <Card title="Search modes" subtitle="What your sites say they can search">
          {modesSeen.length === 0 ? (
            <div className="small faint">
              Probe a site above to see the modes it supports.
            </div>
          ) : (
            <div className="chip-row">
              {modesSeen.map((mode) => (
                <span className="chip" key={mode}>{mode}</span>
              ))}
            </div>
          )}
          <div className="divider" />
          <div className="small muted">
            A mode a site does not declare is never used for it.
          </div>
          <details style={{ marginTop: 8 }}>
            <summary className="small">
              What happens when a site cannot serve a request
            </summary>
            <div className="small faint" style={{ marginTop: 6 }}>
              An unsupported criterion skips the site before any network call, and a
              request for an offset against a non-paginating site returns nothing rather
              than silently serving page one.
            </div>
          </details>
        </Card>
      </div>
  );
}
