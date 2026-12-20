"use client";

import {
  SKIP_REASON_LABELS,
  TIER_STATUS_LABELS,
  TIER_STATUS_TONES,
} from "../../../lib/search-tiers";
import { Badge, Button, Card, ErrorNote, Field, Table } from "../../ui";
import { SEARCH_MODE_OPTIONS, type SearchMode } from "./provider-indexers-model";
import type { IndexersTabModel } from "./provider-indexers-state";
import { IndexersTabCandidates } from "./IndexersTabCandidates";

export function IndexersTabSearchCard({ model }: { model: IndexersTabModel }) {
  const {
    entries,
    query,
    runSearch,
    search,
    searchBusy,
    searchError,
    searchMode,
    sendBusy,
    setQuery,
    setSearchMode,
  } = model;

  return (
      <Card
        id="search"
        title="Search your sites"
        subtitle="One real query through the sites this type routes to"
      >
        <div className="toolbar">
          <Field label="Query" hint="an artist, an album or a title">
            <input
              className="input"
              type="search"
              value={query}
              placeholder="an artist, an album, a title"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void runSearch();
              }}
            />
          </Field>
          <Field label="Type" hint="Movie, TV and Music apply their categories and search tiers">
            <select
              className="select"
              aria-label="Type"
              value={searchMode}
              onChange={(event) => setSearchMode(event.target.value as SearchMode)}
            >
              {SEARCH_MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <Button
            variant="primary"
            disabled={searchBusy || sendBusy !== null || query.trim().length === 0 || entries.length === 0}
            onClick={() => void runSearch()}
          >
            {searchBusy ? "Searching…" : "Run search"}
          </Button>
        </div>
        {entries.length === 0 ? (
          <div className="small faint" style={{ marginTop: 10 }}>
            Add a site above to run a search.
          </div>
        ) : null}
        {searchError !== null ? <ErrorNote>{searchError}</ErrorNote> : null}
        {search !== null ? (
          <>
            <div className="divider" />
            <div className="small muted">
              {search.counts.candidates} candidates · {search.counts.answered}/
              {search.counts.indexers} answered · {search.counts.refused} refused ·{" "}
              {search.counts.failed} failed · {search.counts.timedOut} timed out
              {search.routing.skipped.length > 0
                ? ` · ${search.routing.skipped.length} skipped`
                : ""}
              {search.deadlineExceeded ? (
                <span style={{ marginLeft: 8 }}>
                  <Badge tone="deferred">deadline cut it short</Badge>
                </span>
              ) : null}
            </div>
            {search.routing.configured ? (
              <div className="small faint" style={{ marginTop: 4 }}>
                {search.routing.setting ?? "Search order"}:{" "}
                {search.routing.tiers.length === 0
                  ? "no tiers"
                  : search.routing.tiers
                      .map((tier) =>
                        tier.indexerIds.length === 0
                          ? `Tier ${tier.tier} (empty)`
                          : `Tier ${tier.tier} ${tier.indexerIds.join(", ")}`,
                      )
                      .join(" → ")}
              </div>
            ) : null}
            {search.routing.unmatched.length > 0 ? (
              <div className="small" style={{ marginTop: 4, color: "var(--amber)" }}>
                {search.routing.setting ?? "Search order"} names no enabled site:{" "}
                {search.routing.unmatched.join(", ")}
              </div>
            ) : null}
            {search.routing.configured || search.routing.tiers.length > 1 ? (
              <div
                className="row"
                role="group"
                aria-label="Tier results"
                style={{ flexWrap: "wrap", gap: 6, marginTop: 4 }}
              >
                {search.routing.tiers.map((tier) => (
                  <Badge key={tier.tier} tone={TIER_STATUS_TONES[tier.status]}>
                    Tier {tier.tier}: {TIER_STATUS_LABELS[tier.status]}
                    {tier.answeredByTier !== null && tier.answeredByTier !== tier.tier
                      ? ` (tier ${tier.answeredByTier} answered)`
                      : ""}
                  </Badge>
                ))}
              </div>
            ) : null}
            {search.note === undefined ? null : (
              <div className="small faint" style={{ marginTop: 4 }}>{search.note}</div>
            )}
            <Table label="Indexer responses" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>Indexer</th>
                  <th>Tier</th>
                  <th>Answer</th>
                  <th>Released</th>
                  <th>ms</th>
                  <th>Why not</th>
                </tr>
              </thead>
              <tbody>
                {search.outcomes.map((outcome) => (
                  <tr key={outcome.indexerId}>
                    <td>
                      {outcome.indexerName}
                      <div className="small faint">{outcome.indexerId}</div>
                    </td>
                    <td className="small">{outcome.tier}</td>
                    <td>
                      <Badge
                        tone={
                          outcome.status === "ok"
                            ? "ready"
                            : outcome.status === "refused"
                              ? "deferred"
                              : "rejected"
                        }
                      >
                        {outcome.status}
                      </Badge>
                    </td>
                    <td className="small">{outcome.releaseCount}</td>
                    <td className="small">{outcome.durationMs}</td>
                    <td className="small faint">
                      {outcome.error === null ? "—" : `${outcome.errorKind ?? "error"}: ${outcome.error}`}
                    </td>
                  </tr>
                ))}
                {search.routing.skipped.map((skipped, index) => (
                  <tr key={`skipped-${skipped.indexerId}-${index}`}>
                    <td>
                      {skipped.indexerName}
                      <div className="small faint">{skipped.indexerId}</div>
                    </td>
                    <td className="small">{skipped.tier ?? "—"}</td>
                    <td>
                      <Badge tone="neutral">skipped</Badge>
                    </td>
                    <td className="small">—</td>
                    <td className="small">—</td>
                    <td className="small faint">
                      {SKIP_REASON_LABELS[skipped.reason]}
                      {skipped.setting !== null ? (
                        <span className="faint"> · {skipped.setting}</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <IndexersTabCandidates search={search} model={model} />
            {search.unavailable === undefined || search.unavailable.length === 0 ? null : (
              <div className="small" style={{ marginTop: 8, color: "var(--amber)" }}>
                {search.unavailable.map((entry) => (
                  <div key={entry.providerId}>
                    {entry.providerId}: {entry.reason}
                  </div>
                ))}
              </div>
            )}
          </>
        ) : null}
      </Card>
  );
}
