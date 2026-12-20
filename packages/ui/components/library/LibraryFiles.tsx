"use client";

import { useState } from "react";
import { useApi } from "../../lib/useApi";
import { DetailDrawer } from "../media-collection/MediaCollection";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  KeyValue,
  Loading,
  OutcomeBadge,
  Table,
  formatDate,
  pretty,
} from "../ui";
import type {
  DecisionResponse,
  LibraryEntryResponse,
  LibraryListResponse,
  LibraryRow,
  LibraryStatsResponse,
  MediaType,
  FeaturesResponse,
} from "../../lib/types";
import { DECISION_SEVERITY_TONE } from "../../lib/events";
import { pageSizes } from "../../lib/page-sizes";

const MEDIA_TYPES: { value: "" | MediaType; label: string }[] = [
  { value: "", label: "any" },
  { value: "music", label: "music" },
  { value: "movie", label: "movie" },
  { value: "tv", label: "tv" },
];

function qualityLabel(row: LibraryRow): string {
  if (row.quality === null) return "—";
  return `${row.quality.label} (rank ${row.quality.rank})`;
}

/**
 * One file and the decision behind it, in a drawer.
 *
 * It used to render as two cards after the whole ledger, so opening row 3 of
 * 50 put the answer thousands of pixels below the click. A drawer keeps the
 * list in view and gives the decision the width it needs.
 */
function EntryDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  return <DetailDrawer title={`File ${id}`} onClose={onClose}><FileDetails id={id} /></DetailDrawer>;
}

export function FileDetails({ id }: { id: number }) {
  const entry = useApi<LibraryEntryResponse>(`/api/library/${id}`);
  const decisionId = entry.data?.entry.decisionId ?? null;
  const decision = useApi<DecisionResponse>(
    decisionId === null ? null : `/api/decisions/${decisionId}`,
  );
  return (
    <>
        {entry.error !== null && <ErrorNote>{entry.error}</ErrorNote>}

        {entry.data === null ? (
          entry.loading ? (
            <Loading label="loading row" />
          ) : (
            <Empty title="This file could not be read" />
          )
        ) : (
          <section aria-label="The file">
            <div className="field-label" style={{ marginBottom: 6 }}>
              Where it is and why it was placed
            </div>
            <KeyValue
              items={[
                ["Item", `${entry.data.entry.subjectName} (${entry.data.entry.mediaType} / ${entry.data.entry.subjectKind}:${entry.data.entry.subjectId})`],
                ["Path", entry.data.entry.path],
                ["Size", `${entry.data.entry.sizeBytes.toLocaleString()} bytes`],
                ["Origin", entry.data.entry.origin],
                ["Method", entry.data.entry.placedHow],
                ["Added", formatDate(entry.data.entry.recordedAt)],
                ["Decided", entry.data.entry.decidedAt === null ? "—" : formatDate(entry.data.entry.decidedAt)],
                ["Decision", entry.data.entry.decisionId === null ? "— (adopted)" : String(entry.data.entry.decisionId)],
                ["Quality", qualityLabel(entry.data.entry)],
              ]}
            />
            <div className="small muted" style={{ marginTop: 8, lineHeight: 1.7 }}>
              The path is where the file lives. A hardlink shares its data with the download, a
              copy is independent, and a move took the file out of the download folder.
            </div>
          </section>
        )}

        <section aria-label="The decision behind it">
            <div className="field-label" style={{ marginBottom: 6 }}>
              The decision behind it
            </div>
            {decision.error !== null && <ErrorNote>{decision.error}</ErrorNote>}
            {entry.loading ? (
              // The decision is only asked for once the file names it, so an
              // unread file is not evidence about the decision.
              <Loading label="loading decision" />
            ) : entry.data === null ? (
              <Empty title="No decision to look up">
                The file could not be read, so the decision behind it is not known.
              </Empty>
            ) : decisionId === null ? (
              <Empty title="Adopted from a scanned file">
                No decision exists for this row: a scan found the file already on disk and a
                person adopted it. Nothing was moved or rewritten.
              </Empty>
            ) : decision.data === null ? (
              decision.loading ? (
                <Loading label="loading decision" />
              ) : (
                <Empty title="No decision could be read">
                  This file names decision {decisionId}, and the server did not return it. A
                  not-found answer means the library and the record have drifted apart.
                </Empty>
              )
            ) : (
              <>
                <div className="toolbar" style={{ marginBottom: 10 }}>
                  <OutcomeBadge outcome={decision.data.decision.outcome} />
                  <Badge tone="neutral">{decision.data.decision.mediaType}</Badge>
                  <span className="small muted">
                    {decision.data.decision.action} · {formatDate(decision.data.decision.at)}
                  </span>
                  {decision.data.decision.runId !== null && (
                    <span className="mono small faint">run {decision.data.decision.runId}</span>
                  )}
                </div>
                <KeyValue
                  items={[
                    ["Item", decision.data.decision.subjectName],
                    ["ID", String(decision.data.decision.id)],
                    ["Main reason", decision.data.decision.gate ?? "—"],
                    ["Score", decision.data.decision.score === null ? "—" : decision.data.decision.score.toFixed(4)],
                    ["Quality", decision.data.decision.quality === null
                      ? "—"
                      : `${decision.data.decision.quality.label} (rank ${decision.data.decision.quality.rank}, ${decision.data.decision.quality.raterId} v${decision.data.decision.quality.raterVersion})`],
                  ]}
                />
                <div className="divider" />
                <div className="field-label" style={{ marginBottom: 6 }}>
                  Reasons ({(decision.data.decision.reasons ?? []).length})
                </div>
                {(decision.data.decision.reasons ?? []).length === 0 ? (
                  <Empty title="No reasons were recorded" />
                ) : (
                  <Table label="Import decision reasons">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Effect</th>
                        <th>Message</th>
                        <th>Rule</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(decision.data.decision.reasons ?? []).map((reason, index) => (
                        <tr key={`${reason.code}:${index}`}>
                          <td className="mono">{reason.code}</td>
                          <td>
                            <Badge tone={DECISION_SEVERITY_TONE[reason.severity]}>
                              {reason.severity}
                            </Badge>
                          </td>
                          <td className="small">{reason.message}</td>
                          <td className="mono small muted">{reason.source ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                )}
                <div className="divider" />
                <details>
                  <summary className="small">Score components</summary>
                  <pre className="code" style={{ margin: 0 }}>
                    {pretty(decision.data.decision.components ?? {})}
                  </pre>
                </details>
              </>
            )}
        </section>
    </>
  );
}

export function LibraryFiles() {
  const [mediaType, setMediaType] = useState<"" | MediaType>("");
  const [quality, setQuality] = useState("");
  const [text, setText] = useState("");
  const [limit, setLimit] = useState(50);
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (mediaType !== "") params.set("mediaType", mediaType);
  if (quality.trim() !== "") params.set("quality", quality.trim());
  if (text.trim() !== "") params.set("q", text.trim());

  const features = useApi<FeaturesResponse>("/api/features");
  const limitOptions = pageSizes(features.data?.limits?.maxLimit);
  const list = useApi<LibraryListResponse>(`/api/library?${params.toString()}`);
  const stats = useApi<LibraryStatsResponse>("/api/library/stats");

  const rows = list.data?.entries ?? [];
  const page = list.data?.page ?? null;
  const filtered = mediaType !== "" || quality.trim() !== "" || text.trim() !== "";
  const total = stats.data?.stats.total ?? rows.length;
  const counts = stats.data?.stats.byMediaType;

  function resetPaging(): void {
    setOffset(0);
  }

  return (
    <>
        <Card
          title={`Files (${total})`}
          subtitle={
            page === null
              ? "Newest first"
              : `${page.returned} on this page${filtered ? " · filtered" : ""}`
          }
          actions={<div className="toolbar">
            {counts && <span className="small muted">
              {counts.music} music · {counts.movie} {counts.movie === 1 ? "movie" : "movies"} · {counts.tv} TV
            </span>}
            <Button small disabled={list.loading} onClick={() => { list.reload(); stats.reload(); }}>Refresh files</Button>
          </div>}
        >
          {stats.error !== null && <ErrorNote>{stats.error}</ErrorNote>}
          {stats.data === null && !stats.loading && (
            <div className="small faint" style={{ marginBottom: 8 }}>
              No stats could be read
            </div>
          )}
          <div className="toolbar" style={{ marginBottom: 10 }}>
            <Field label="Media type">
              <select
                className="select"
                value={mediaType}
                onChange={(event) => {
                  setMediaType(event.target.value as "" | MediaType);
                  resetPaging();
                }}
              >
                {MEDIA_TYPES.map((entry) => (
                  <option key={entry.value || "any"} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Quality" hint="exact label, any case">
              <input
                className="input"
                type="text"
                value={quality}
                placeholder="e.g. flac-24"
                onChange={(event) => {
                  setQuality(event.target.value);
                  resetPaging();
                }}
              />
            </Field>
            <Field label="Text" hint="artist, title or folder">
              <input
                className="input"
                type="search"
                value={text}
                placeholder="artist, title, folder"
                onChange={(event) => {
                  setText(event.target.value);
                  resetPaging();
                }}
              />
            </Field>
            <Field label="Page size">
              <select
                className="select"
                value={limit}
                onChange={(event) => {
                  setLimit(Number(event.target.value));
                  resetPaging();
                }}
              >
                {limitOptions.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {stats.data !== null && stats.data.stats.byQuality.length > 0 && (
            <div className="chip-row" style={{ marginBottom: 10 }}>
              {stats.data.stats.byQuality.map((entry) => (
                <span className="chip" key={entry.label}>
                  {entry.label} · {entry.count}
                </span>
              ))}
            </div>
          )}

          {list.error !== null && <ErrorNote>{list.error}</ErrorNote>}

          {list.data === null ? (
            list.loading ? (
              <Loading />
            ) : (
              <Empty title="The library could not be read">
                The server did not answer; check that it is running, then reload this page.
              </Empty>
            )
          ) : rows.length === 0 ? (
            <Empty title={filtered ? "Nothing matches those filters" : "No files yet"}>
              {filtered
                ? "Clear a filter or widen the page size."
                : stats.data !== null && stats.data.stats.total === 0
                  ? "Files appear here once an import places them, or once a scan finds one you adopt."
                  : "Files appear here once an import places them with an approved decision."}
            </Empty>
          ) : (
            <Table label="Library files">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>File</th>
                  <th><span className="visually-hidden">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.id}
                    className={selectedId === row.id ? "selected" : undefined}
                    onClick={() => setSelectedId(row.id)}
                    style={{ cursor: "pointer" }}
                  >
                    <td>
                      <strong>{row.subjectName}</strong>
                      <div className="mono small faint">
                        {row.subjectKind}:{row.subjectId}
                      </div>
                    </td>
                    <td>
                      <div className="mono small ledger-path" title={row.path}>
                        {row.path}
                      </div>
                      <div className="ledger-facts">
                        <Badge tone="neutral">{row.mediaType}</Badge>
                        <Badge tone={row.origin === "adopted" ? "approved" : "neutral"}>
                          {row.origin}
                        </Badge>
                        <span className="small faint">{qualityLabel(row)}</span>
                        {row.placedHow !== row.origin && (
                          <span className="chip mono">{row.placedHow}</span>
                        )}
                        <span className="small faint">{formatDate(row.recordedAt)}</span>
                      </div>
                    </td>
                    <td>
                      <Button
                        small
                        onClick={() => setSelectedId(row.id)}
                        title="Open the file and the decision behind it"
                      >
                        Details
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {page !== null && (
            <>
              <div className="divider" />
              <div className="toolbar">
                <Button
                  small
                  disabled={page.offset === 0 || list.loading}
                  onClick={() => setOffset(Math.max(0, page.offset - page.limit))}
                >
                  Previous
                </Button>
                <Button
                  small
                  disabled={page.returned < page.limit || list.loading}
                  onClick={() => setOffset(page.offset + page.limit)}
                >
                  Next
                </Button>
                <span className="small faint">
                  {page.returned === 0
                    ? "0 rows"
                    : `rows ${page.offset + 1}–${page.offset + page.returned}`}
                </span>
              </div>
            </>
          )}
        </Card>
      {selectedId !== null && (
        <EntryDrawer key={selectedId} id={selectedId} onClose={() => setSelectedId(null)} />
      )}
    </>
  );
}
