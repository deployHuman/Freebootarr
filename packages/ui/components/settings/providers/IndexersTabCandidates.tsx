"use client";

import Link from "next/link";
import type { SearchResponse } from "../../../lib/types";
import { sizeLabel } from "../../../lib/bytes";
import { Badge, Button, Table } from "../../ui";
import { CANDIDATE_PREVIEW } from "./provider-indexers-model";
import type { IndexersTabModel } from "./provider-indexers-state";

export function IndexersTabCandidates({
  model,
  search,
}: {
  model: IndexersTabModel;
  search: SearchResponse;
}) {
  const {
    searchBusy,
    sendBusy,
    sendCandidate,
    sendDraft,
    sendResult,
    setSendDraft,
    setSendResult,
    setShowAllCandidates,
    showAllCandidates,
  } = model;

  return (
    <>
            {search.candidates.length === 0 ? (
              <div className="small faint" style={{ marginTop: 8 }}>
                Nothing matched. The answer column above says whether every site refused,
                failed, was skipped, or was not reached.
              </div>
            ) : (
              <>
              <Table label="Search candidates" style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th>Candidate</th>
                    <th>Size</th>
                    <th>Seeders</th>
                    <th>Offered by</th>
                    <th>Grab</th>
                  </tr>
                </thead>
                <tbody>
                  {(showAllCandidates
                    ? search.candidates
                    : search.candidates.slice(0, CANDIDATE_PREVIEW)
                  ).map((candidate) => (
                    <tr key={candidate.id}>
                      <td>
                        {candidate.release.title}
                        <div className="small faint">
                          {candidate.release.categories.join(", ") || "uncategorised"} ·{" "}
                          {candidate.release.publishedAt?.slice(0, 10) ?? "no date"}
                        </div>
                      </td>
                      <td className="small">{sizeLabel(candidate.release.sizeBytes)}</td>
                      <td className="small">{candidate.release.seeders ?? "—"}</td>
                      <td className="small faint">
                        {candidate.sources.map((source) => source.indexerName).join(", ")}
                      </td>
                      <td>
                        {sendDraft === candidate.id ? (
                          <form
                            className="stack"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void sendCandidate(candidate);
                            }}
                          >
                            <p className="small muted">
                              Send this release to your download client? An approved manual
                              decision is recorded with it, so a finished download imports
                              automatically.
                            </p>
                            <div className="row">
                              <Button small type="submit" variant="primary" disabled={sendBusy !== null}>
                                {sendBusy === candidate.id ? "Grabbing…" : "Confirm grab"}
                              </Button>
                              <Button small disabled={sendBusy !== null} onClick={() => setSendDraft(null)}>
                                Cancel
                              </Button>
                            </div>
                          </form>
                        ) : (
                          <Button
                            small
                            onClick={() => {
                              setSendDraft(candidate.id);
                              setSendResult(null);
                            }}
                            disabled={sendBusy !== null || searchBusy}
                          >
                            Grab
                          </Button>
                        )}
                        {sendResult?.candidateId === candidate.id ? (
                          <div className="stack small" role="status">
                            <Badge tone={sendResult.tone}>{sendResult.label}</Badge>
                            {sendResult.message !== null && <span>{sendResult.message}</span>}
                            {sendResult.grabId !== undefined && (
                              <span>
                                <span className="mono">{sendResult.grabId}</span>{" · "}
                                <Link href={`/downloads?q=${encodeURIComponent(sendResult.grabId)}`}>View in Downloads</Link>
                              </span>
                            )}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              {search.candidates.length > CANDIDATE_PREVIEW ? (
                <div className="row" style={{ marginTop: 8 }}>
                  <Button small onClick={() => setShowAllCandidates((shown) => !shown)}>
                    {showAllCandidates
                      ? `Show first ${CANDIDATE_PREVIEW}`
                      : `Show all ${search.candidates.length} candidates`}
                  </Button>
                  {showAllCandidates ? null : (
                    <span className="small faint">
                      Showing {CANDIDATE_PREVIEW} of {search.candidates.length}; the server
                      order groups by origin site id.
                    </span>
                  )}
                </div>
              ) : null}
              </>
            )}
    </>
  );
}
