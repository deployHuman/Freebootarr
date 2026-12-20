"use client";

import Link from "next/link";
import { MEDIA_LABELS, mediaSettingsHref, refreshDiscovery } from "../../lib/media-quality";
import type { MediaType } from "../../lib/types";
import {
  Button,
  Empty,
  ErrorNote,
  Loading,
  WarningNote,
} from "../ui";
import type { Layout } from "../media-collection/MediaCollection";
import { capSummary, emptyExplanation } from "./wanted-model";
import { useWantedState } from "./wanted-state";
import { WantedItemsCard } from "./wanted-items-card";
import { WantedBulkBar } from "./wanted-bulk-actions";
import { WantedLastRun, WantedTools } from "./wanted-tools";
import { WantedManualAdd } from "./wanted-manual-add";

export function Wanted({
  media, layout, selecting, query, sort, focus, onClearFocus,
}: {
  media: MediaType | "all";
  layout: Layout;
  selecting: boolean;
  query: string;
  sort: string;
  focus: string | null;
  onClearFocus: () => void;
}) {
  const state = useWantedState({ media, selecting, query, focus });
  const {
    domains,
    actionError,
    activeAll,
    active,
    activeEnabled,
    acquireOffDomains,
    stateFilter,
    setStateFilter,
    busy,
    changeState,
    setQuality,
    remove,
    items,
    rows,
    term,
    count,
    setItemLimit,
    selection,
  } = state;
  const bulkBar = <WantedBulkBar state={state} selecting={selecting} focus={focus} />;

  return (
    <div className="stack">
      {domains.error !== null && <ErrorNote>{domains.error}</ErrorNote>}
      {actionError !== null && <ErrorNote>{actionError}</ErrorNote>}
      {focus !== null && <div className="toolbar">
        <span className="small muted">Showing one title</span>
        <Button small onClick={onClearFocus}>Show all in this view</Button>
      </div>}

      {domains.loading && domains.data === null ? (
        <Loading label="Loading wanted lists" />
      ) : domains.data === null ? (
        <Empty title="The wanted lists could not be read">
          Check that the server is running, then reload this page.
        </Empty>
      ) : (
        <>
          {activeAll && acquireOffDomains.length > 0 && (
            <WarningNote title="Auto-download is off for some lists.">
              Wanted items for{" "}
              {acquireOffDomains.map((domain, index) => (
                <span key={domain.id}>
                  {index > 0 ? ", " : ""}
                  <Link href={mediaSettingsHref(domain.mediaType, "acquire")}>
                    {MEDIA_LABELS[domain.mediaType]}
                  </Link>
                </span>
              ))}{" "}
              are saved, but nothing is searching for or grabbing them while auto-download is off.
            </WarningNote>
          )}
          {active !== null && active.limits !== undefined && active.limits.blockedBy !== null && (
            <WarningNote title="Wanted cap reached.">
              {MEDIA_LABELS[active.mediaType]} additions are held until a later run, capacity
              frees up, or you raise the caps in{" "}
              <Link
                href={`/settings?scope=${encodeURIComponent(active.mediaType)}&category=wanted#setting-media.${active.mediaType}.wanted.max_per_day`}
              >
                Settings
              </Link>. Wanted caps: {capSummary(active.limits)}.
            </WarningNote>
          )}

          {(activeAll || active !== null) && (
            <WantedItemsCard
              title={
                stateFilter === "active"
                  ? `${term === "" ? count : rows.length} in progress`
                  : stateFilter === "history"
                    ? `${term === "" ? count : rows.length} finished or paused`
                    : `${term === "" ? count : rows.length} wanted item${(term === "" ? count : rows.length) === 1 ? "" : "s"}`
              }
              subtitle={term !== "" ? "Matches in loaded items" : activeAll ? "Across every wanted list" : `${active?.label ?? "Wanted"} · ${count} in this view`}
              tableLabel={activeAll ? "All wanted items" : `Wanted items: ${active?.label ?? ""}`}
              items={items.data}
              loading={items.loading}
              error={items.error}
              states={domains.data.states ?? []}
              stateFilter={stateFilter}
              onStateFilter={setStateFilter}
              busy={busy}
              actionError={actionError}
              onChangeState={(item, next) => void changeState(item, next)}
              onSetQuality={(item, quality) => void setQuality(item, quality)}
              onRemove={(item) => void remove(item)}
              onChanged={refreshDiscovery}
              onMore={() => setItemLimit((current) => current + 100)}
              empty={focus !== null ? "This title has no Wanted entries matching the view."
                : term !== "" ? "No loaded items match this search."
                : stateFilter === "active"
                  ? "Nothing in progress. Imported and paused items are under State → History."
                  : stateFilter === "history"
                    ? "No finished or paused items yet."
                    : active !== null ? emptyExplanation(active)
                      : "Add titles from Browse or run music discovery."}
              showContext={activeAll}
              selection={selection}
              bulkBar={bulkBar}
              layout={layout}
              rows={rows}
              sort={sort}
              focus={focus}
            />
          )}
          {!activeAll && active === null && <Empty title="No wanted list for this medium" />}
          {active !== null && (
            <>
              {!activeEnabled && (
                <ErrorNote>
                  {active.mediaType} is disabled. Existing wanted items stay visible; enable{" "}
                  <span className="mono">media.{active.mediaType}.enabled</span> in{" "}
                  <Link href={mediaSettingsHref(active.mediaType)}>Settings</Link> before
                  running discovery or adding items.
                </ErrorNote>
              )}
              <WantedTools state={state} />
              <WantedLastRun state={state} />
              <WantedManualAdd state={state} />
            </>
          )}
        </>
      )}
    </div>
  );
}
