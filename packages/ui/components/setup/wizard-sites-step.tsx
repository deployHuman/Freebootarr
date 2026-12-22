"use client";

import { Card } from "../ui";
import { Providers } from "../Providers";
import { searchCountLine } from "./wizard-model";
import type { SetupWizardState } from "./wizard-state";

export function SitesStep({ state }: { state: SetupWizardState }) {
  const { stage, setup, search } = state;
  return (
    <div hidden={stage !== "sites"} className="setup-providers">
      <div data-testid="setup-search-service">
        <Card title="Built-in search service">
          <p className="setup-hint">
            The sites below feed one service inside Freebootarr. No Prowlarr or Jackett
            is required.
          </p>
          {search === null ? (
            setup.loading ? (
              <p className="setup-hint" role="status">Reading the configured site rows…</p>
            ) : null
          ) : (
            <>
              <p className="setup-hint" data-testid="setup-search-counts">
                {searchCountLine(search)}
              </p>
              {search.generic > 0 && (
                <div
                  className="setup-root-warnings"
                  role="status"
                  aria-label="Search service warnings"
                >
                  <p>
                    {search.generic === 1
                      ? "One configured row uses"
                      : `${search.generic} configured rows use`}{" "}
                    a generic Torznab/Newznab endpoint; if that endpoint is a Prowlarr
                    or Jackett feed, stopping that app stops{" "}
                    {search.generic === 1 ? "it" : "them"}.
                  </p>
                </div>
              )}
            </>
          )}
        </Card>
      </div>
      <Providers kind="site" inSetup />
      <p className="setup-hint">
        You can skip this and add one later in Settings → Connections → Indexers. Search stays off until a site is
        enabled.
      </p>
    </div>
  );
}
