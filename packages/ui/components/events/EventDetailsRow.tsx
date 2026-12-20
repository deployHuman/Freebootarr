"use client";

import Link from "next/link";
import type { EventRecord } from "../../lib/types";
import { EVENT_CARD_LABEL, FACT_LABEL, type EventExplanation } from "../../lib/events";
import { formatDate, pretty, Table } from "../ui";
import { DecisionContext } from "./DecisionContext";
import styles from "./events.module.css";

export function EventDetailsRow({
  id,
  event,
  explanation,
}: {
  readonly id: string;
  readonly event: EventRecord;
  readonly explanation: EventExplanation;
}) {
  const subject =
    event.subjectKind !== null && event.subjectId !== null
      ? `${event.subjectKind} · ${event.subjectId}`
      : event.subjectId;
  return (
    <tr className={styles.detailRow} id={id}>
      <td colSpan={5}>
        <div className={styles.card}>
          <div className={styles.cardHead}>
            <div>
              <div className={styles.kicker}>
                <span className="chip">{explanation.classLabel}</span>
                <span className="chip">{event.type}</span>
                <span className="small muted">{explanation.subclass}</span>
              </div>
              <div className={styles.cardTitle}>{explanation.title}</div>
              <div className="small faint">
                Event #{event.id} · {event.actor}
                {event.mediaType === null ? "" : ` · ${event.mediaType}`}
                {subject === null ? "" : ` · ${subject}`}
              </div>
            </div>
            <div className="small faint nowrap">{formatDate(event.at)}</div>
          </div>

          <p className={styles.explanation}>{explanation.explanation}</p>

          {explanation.facts.length > 0 ? (
            <dl className={styles.facts}>
              {explanation.facts.map((fact, index) => (
                <div key={`${fact.label}-${index}`} className={styles.fact}>
                  <dt>{fact.label}</dt>
                  <dd className={fact.mono ? "mono small" : "small"}>{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}

          {explanation.affected !== undefined && explanation.affected.length > 0 ? (
            <div className={styles.affected}>
              <div className={styles.sectionLabel}>
                {EVENT_CARD_LABEL.affectedItems} ({explanation.affected.length})
              </div>
              <Table label={EVENT_CARD_LABEL.affectedItems}>
                <thead>
                  <tr>
                    <th>{EVENT_CARD_LABEL.affectedItem}</th>
                    <th>{EVENT_CARD_LABEL.affectedChange}</th>
                    <th>{FACT_LABEL.domain}</th>
                  </tr>
                </thead>
                <tbody>
                  {explanation.affected.map((entry, index) => (
                    <tr key={`${entry.name}-${index}`}>
                      <td className="small">{entry.name}</td>
                      <td className="small">{entry.change}</td>
                      <td className="mono small faint">{entry.detail ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ) : null}

          {explanation.decision !== null ? <DecisionContext hint={explanation.decision} /> : null}

          {explanation.actions.length > 0 ? (
            <div className={styles.manage}>
              <div className={styles.sectionLabel}>{EVENT_CARD_LABEL.manageHere}</div>
              <div className="chip-row">
                {explanation.actions.map((action) => (
                  <Link
                    key={`${action.href}-${action.label}`}
                    className="button small"
                    href={action.href}
                  >
                    {action.label}
                  </Link>
                ))}
              </div>
            </div>
          ) : null}

          <details className={styles.raw}>
            <summary className="small">{EVENT_CARD_LABEL.rawEventData}</summary>
            <pre className="code">{pretty(event)}</pre>
          </details>
        </div>
      </td>
    </tr>
  );
}
