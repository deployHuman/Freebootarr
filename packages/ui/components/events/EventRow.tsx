"use client";

import type { EventRecord } from "../../lib/types";
import type { EventExplanation } from "../../lib/events";
import { EVENT_CARD_LABEL, eventDetailId } from "../../lib/events";
import { formatDate } from "../ui";
import styles from "./events.module.css";

export function EventRow({
  event,
  explanation,
  open,
  onToggle,
}: {
  readonly event: EventRecord;
  readonly explanation: EventExplanation;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <tr
      className={[open ? "selected" : "", styles.clickableRow].filter(Boolean).join(" ")}
      onClick={onToggle}
    >
      <td className="mono">{event.id}</td>
      <td className="small nowrap">{formatDate(event.at)}</td>
      <td className={styles.classCell}>
        <span className="chip">{explanation.classLabel}</span>
        <div className={styles.typeLine}>
          <span className="mono">{event.type}</span>
          {" · "}
          <span className="mono">{event.actor}</span>
        </div>
      </td>
      <td>
        <div className={styles.rowTitle}>{explanation.title}</div>
        <div className={styles.rowSub}>
          {explanation.subclass}
          {event.mediaType === null ? "" : ` · ${event.mediaType}`}
        </div>
      </td>
      <td className="nowrap">
        <button
          className="table-action"
          type="button"
          aria-expanded={open}
          aria-controls={eventDetailId(event.id)}
          aria-label={`${open ? EVENT_CARD_LABEL.hideDetailsForEvent : EVENT_CARD_LABEL.showDetailsForEvent} ${event.id}`}
          onClick={(clickEvent) => {
            clickEvent.stopPropagation();
            onToggle();
          }}
        >
          {open ? EVENT_CARD_LABEL.hide : EVENT_CARD_LABEL.details}
        </button>
      </td>
    </tr>
  );
}
