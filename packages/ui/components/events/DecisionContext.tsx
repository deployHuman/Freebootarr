"use client";

import { useApi } from "../../lib/useApi";
import type { Decision } from "../../lib/types";
import {
  API_PATH,
  DECISION_SEVERITY_TONE,
  EVENT_CARD_LABEL,
  formatScore,
  type EventDecisionHint,
} from "../../lib/events";
import { Badge, Table } from "../ui";
import styles from "./events.module.css";

/**
 * The event payload carries the summary and, for newer rows, the reason and
 * components. The decision detail route supplies the complete record for old
 * rows and the full per-reason list the removed Decisions page used to show.
 */
export function DecisionContext({ hint }: { hint: EventDecisionHint }) {
  const fetched = useApi<{ decision: Decision }>(
    `${API_PATH.decisionDetailPrefix}${hint.id}`,
  );
  const decision = fetched.data?.decision ?? null;
  const reason = hint.reason ?? decision?.reason ?? null;
  const components = hint.components ?? decision?.components ?? null;
  const reasons = decision?.reasons ?? null;
  const nonZero =
    components === null
      ? []
      : Object.entries(components)
          .filter(([, value]) => value !== 0)
          .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));

  return (
    <div className={styles.decision}>
      <div className={styles.sectionLabel}>{EVENT_CARD_LABEL.whyDecision}</div>
      {reason === null && fetched.loading ? (
        <div className="small muted">
          {EVENT_CARD_LABEL.readingDecision} #{hint.id}…
        </div>
      ) : null}
      {reason === null && fetched.error !== null ? (
        <div className="small muted">{EVENT_CARD_LABEL.decisionUnreadable}</div>
      ) : null}
      {reason !== null ? (
        <div className="small">{reason}</div>
      ) : fetched.loading || fetched.error !== null ? null : (
        <div className="small muted">{EVENT_CARD_LABEL.noReason}</div>
      )}
      {nonZero.length > 0 ? (
        <div className={styles.components}>
          <span className="small muted">{EVENT_CARD_LABEL.scoreComponents}</span>
          {nonZero.map(([key, value]) => (
            <span key={key} className="chip">
              <span className="mono">{key}</span> {formatScore(value)}
            </span>
          ))}
        </div>
      ) : components !== null && !fetched.loading ? (
        <div className="small muted">{EVENT_CARD_LABEL.allComponentsZero}</div>
      ) : null}
      {reasons !== null && reasons.length > 0 ? (
        <div className={styles.reasonBlock}>
          <div className={styles.sectionLabel}>
            {EVENT_CARD_LABEL.reasons} ({reasons.length})
          </div>
          <Table label="Decision reasons">
            <thead>
              <tr>
                <th>Code</th>
                <th>Effect</th>
                <th>Message</th>
                <th>Rule</th>
              </tr>
            </thead>
            <tbody>
              {reasons.map((entry, index) => (
                <tr key={`${entry.code}-${index}`}>
                  <td className="mono small">{entry.code}</td>
                  <td>
                    <Badge tone={DECISION_SEVERITY_TONE[entry.severity]}>
                      {entry.severity}
                    </Badge>
                  </td>
                  <td className="small">{entry.message}</td>
                  <td className="mono small faint">{entry.source ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : decision !== null && !fetched.loading ? (
        <div className="small muted">{EVENT_CARD_LABEL.noReasons}</div>
      ) : null}
      <div className="small faint">Decision #{hint.id}</div>
    </div>
  );
}
