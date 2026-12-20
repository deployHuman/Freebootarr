import type { ReactNode } from "react";
import { Badge } from "../ui";
import { serviceName } from "../../lib/services";
import { ServiceIcon } from "./ServiceIcon";
import { ServiceLink } from "./ServiceLink";
import { findingKey, type ScanCandidate } from "./types";

/** How sure the sweep is: two independent signals, or one. */
export function ConfidenceStatus({ candidate }: { candidate: ScanCandidate }) {
  return candidate.confidence === "confirmed" ? (
    <Badge tone="ready">Verified</Badge>
  ) : (
    <span className="small faint">Possible</span>
  );
}

/** Per-row rendering a caller can extend; the table itself stays presentational. */
export interface FindingsRow {
  renderStatus?: ((candidate: ScanCandidate) => ReactNode) | undefined;
  renderAction?: ((candidate: ScanCandidate) => ReactNode) | undefined;
}

/**
 * Every scan result view — live, stopped, confirmed, possible — is this table.
 * It only presents: what an action is, and whether a hit is supportable at all,
 * belongs to the caller, so the same table can be reused where a hit has no add
 * panel behind it. The detail cell carries the evidence and nothing else; the
 * status is a pill, not a sentence repeated on every row.
 */
export function FindingsTable({
  candidates,
  row = {},
  live = false,
}: {
  candidates: readonly ScanCandidate[];
  row?: FindingsRow | undefined;
  live?: boolean;
}) {
  const { renderStatus = (candidate) => <ConfidenceStatus candidate={candidate} />, renderAction } =
    row;
  return (
    <div
      className={live ? "scan-table-wrap scan-table-live" : "scan-table-wrap"}
      role="region"
      aria-label="Scan findings"
      tabIndex={0}
      {...(live ? { "aria-live": "polite" as const } : {})}
    >
      <table className="scan-table">
        <thead>
          <tr>
            <th scope="col">Service</th>
            <th scope="col">Address</th>
            <th scope="col">Status</th>
            <th scope="col">Details</th>
            {renderAction !== undefined && <th scope="col">Action</th>}
          </tr>
        </thead>
        <tbody>
          {candidates.map((candidate) => {
            const name = serviceName(candidate.app, candidate.label);
            return (
              <tr key={findingKey(candidate)}>
                <td>
                  <span className="scan-service">
                    <ServiceIcon
                      app={candidate.app}
                      host={candidate.host}
                      port={candidate.port}
                      label={name}
                    />
                    <strong className="scan-service-label">{name}</strong>
                  </span>
                </td>
                <td className="mono scan-address">
                  {`${candidate.host}:${candidate.port}`}
                  <ServiceLink
                    host={candidate.host}
                    port={candidate.port}
                    label={name}
                  />
                </td>
                <td>{renderStatus(candidate)}</td>
                <td className="small faint">
                  {candidate.confidence === "confirmed"
                    ? candidate.evidence.map((entry) => entry.seen).join("; ")
                    : ""}
                </td>
                {renderAction !== undefined && (
                  <td className="scan-table-action">{renderAction(candidate)}</td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
