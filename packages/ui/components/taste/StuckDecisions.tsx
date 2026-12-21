"use client";

import { useState } from "react";
import { DECISION_OUTCOME, formatScore } from "../../lib/events";
import { discoveryGateLabel } from "../../lib/gates";
import type { Decision } from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { Badge, Button, Empty, ErrorNote, Loading } from "../ui";
import styles from "./taste.module.css";

const PAGE_SIZE = 50;
const PAGE_INCREMENT = 100;
const DECISION_LIMIT = 1000;

const COMPONENT_LABEL: Readonly<Record<string, string>> = {
  chart: "Chart",
  relevance: "Taste match",
  popularity: "Popularity",
  recency: "Recency",
  radio: "Radio",
};

const OUTCOME_LABEL: Readonly<Record<string, string>> = {
  [DECISION_OUTCOME.published]: "Recommended",
  [DECISION_OUTCOME.rejected]: "Rejected",
  [DECISION_OUTCOME.deferred]: "Deferred",
  [DECISION_OUTCOME.belowFloor]: "Below floor",
  [DECISION_OUTCOME.approved]: "Approved",
};

const OUTCOME_TONE: Readonly<Record<string, string>> = {
  [DECISION_OUTCOME.rejected]: "rejected",
  [DECISION_OUTCOME.deferred]: "deferred",
  [DECISION_OUTCOME.belowFloor]: "deferred",
};

function kindOf(decision: Decision): string {
  return decision.gate ?? DECISION_OUTCOME.belowFloor;
}

function kindLabel(kind: string): string {
  return kind === DECISION_OUTCOME.belowFloor ? discoveryGateLabel(null) : discoveryGateLabel(kind);
}

function ScoreGains({
  decision,
  scoreWeights,
}: {
  decision: Decision;
  scoreWeights: Readonly<Record<string, number>>;
}) {
  if (decision.components === null) {
    return (
      <p className="small muted">
        No score was calculated — this release was refused before scoring.
      </p>
    );
  }
  const components = Object.entries(decision.components)
    .map(([key, value]) => {
      const stored = Object.hasOwn(scoreWeights, key) ? scoreWeights[key] : undefined;
      const weight = typeof stored === "number" && Number.isFinite(stored) ? stored : null;
      return {
        key,
        label: COMPONENT_LABEL[key] ?? key,
        value,
        weight,
        contribution: weight === null ? value : value * weight,
      };
    })
    .sort((left, right) => right.contribution - left.contribution || left.key.localeCompare(right.key));
  const maxContribution = components.reduce((max, entry) => Math.max(max, entry.contribution), 0);
  return (
    <>
      <div className={styles.gainBars}>
        {components.map(({ key, label, value, weight, contribution }) => {
          const width = maxContribution > 0 ? Math.max(0, (contribution / maxContribution) * 100) : 0;
          return (
            <div key={key} className={styles.gainRow}>
              <span className={styles.gainName}>{label}</span>
              <span className={styles.gainTrack} aria-hidden="true">
                <span className={styles.gainFill} style={{ width: `${width}%` }} />
              </span>
              <span
                className={styles.gainValue}
                title={weight === null
                  ? `component ${formatScore(value)}`
                  : `${formatScore(value)} × weight ${formatScore(weight)}`}
              >
                {weight === null ? formatScore(value) : `+${formatScore(contribution)}`}
              </span>
            </div>
          );
        })}
      </div>
      <p className="small muted">
        Gain = component × scoring weight. Taste match carries the matched genre gain; 1 means
        the strongest gain you set.
      </p>
    </>
  );
}

function StuckDetail({
  decision,
  scoreWeights,
  scoreFloor,
}: {
  decision: Decision;
  scoreWeights: Readonly<Record<string, number>>;
  scoreFloor: number | null;
}) {
  const reasons = decision.reasons ?? [];
  return (
    <section className={styles.stuckDetail} aria-label="Selected stuck release">
      <h3 className={styles.stuckDetailTitle}>{decision.subjectName || decision.subjectId}</h3>
      <div className={styles.stuckDetailBadges}>
        <Badge tone={OUTCOME_TONE[decision.outcome] ?? "neutral"}>
          {OUTCOME_LABEL[decision.outcome] ?? decision.outcome}
        </Badge>
        <Badge tone="neutral">{discoveryGateLabel(decision.gate)}</Badge>
        {decision.score !== null && (
          <span className="small muted">Score {formatScore(decision.score)}</span>
        )}
        {scoreFloor !== null && (
          <span className="small muted">floor {formatScore(scoreFloor)}</span>
        )}
      </div>
      {reasons.length > 0 ? (
        <ul className={styles.stuckReasons}>
          {reasons.map((reason, index) => (
            <li key={`${reason.code}-${index}`}>{reason.message}</li>
          ))}
        </ul>
      ) : decision.reason !== null ? (
        <p className="small muted">{decision.reason}</p>
      ) : null}
      <div className={styles.gainSection}>
        <h4 className={styles.gainHeading}>Score gains</h4>
        <ScoreGains decision={decision} scoreWeights={scoreWeights} />
      </div>
    </section>
  );
}

export function StuckDecisions({
  runId,
  scoreWeights,
  scoreFloor,
}: {
  runId: string;
  scoreWeights: Readonly<Record<string, number>>;
  scoreFloor: number | null;
}) {
  const query = new URLSearchParams({
    runId,
    mediaType: "music",
    action: "search",
    limit: String(DECISION_LIMIT),
  });
  const { data, loading, error } = useApi<{ decisions: Decision[] }>(`/api/decisions?${query}`);
  const [filter, setFilter] = useState<string | null>(null);
  const [term, setTerm] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  if (loading && data === null) return <Loading label="Reading what was stuck" />;
  if (error !== null) return <ErrorNote>{error}</ErrorNote>;
  const decisions = data?.decisions ?? [];
  if (decisions.length === 0) {
    return <p className="small muted">No decisions were recorded for this run.</p>;
  }

  const stuck = decisions.filter((decision) => decision.outcome !== DECISION_OUTCOME.published);
  const published = decisions.length - stuck.length;
  if (stuck.length === 0) {
    return <p className="small muted">Every decision in this run made the preview.</p>;
  }

  const counts = new Map<string, number>();
  for (const decision of stuck) {
    const kind = kindOf(decision);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const kinds = [...counts.entries()].sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  );
  const needle = term.trim().toLocaleLowerCase();
  const filtered = stuck
    .filter((decision) => (
      (filter === null || kindOf(decision) === filter) &&
      (needle === "" || decision.subjectName.toLocaleLowerCase().includes(needle))
    ))
    .sort((left, right) => (
      (right.score ?? Number.NEGATIVE_INFINITY) - (left.score ?? Number.NEGATIVE_INFINITY) ||
      left.subjectName.localeCompare(right.subjectName)
    ));
  const shown = filtered.slice(0, visible);
  const selected = (selectedId === null
    ? null
    : filtered.find((decision) => decision.id === selectedId) ?? null) ?? filtered[0] ?? null;

  return (
    <div className={styles.stuckPanel}>
      <p className="small muted">
        {stuck.length} of {decisions.length} decisions got stuck · {published} published.
        {decisions.length >= DECISION_LIMIT ? ` Showing the first ${DECISION_LIMIT} decisions.` : ""}
      </p>
      <div className={styles.stuckControls}>
        <input
          className="input"
          type="search"
          aria-label="Filter stuck releases"
          placeholder="Filter by artist or title"
          value={term}
          onChange={(event) => {
            setTerm(event.target.value);
            setVisible(PAGE_SIZE);
          }}
        />
        <div className={styles.stuckFilters} role="group" aria-label="Stuck reasons">
          <button
            type="button"
            className={styles.stuckFilter}
            aria-pressed={filter === null}
            onClick={() => {
              setFilter(null);
              setVisible(PAGE_SIZE);
            }}
          >
            All stuck ({stuck.length})
          </button>
          {kinds.map(([kind, count]) => (
            <button
              key={kind}
              type="button"
              className={styles.stuckFilter}
              aria-pressed={filter === kind}
              onClick={() => {
                setFilter(kind);
                setVisible(PAGE_SIZE);
              }}
            >
              {kindLabel(kind)} ({count})
            </button>
          ))}
        </div>
      </div>
      {filtered.length === 0 ? (
        <Empty title="No stuck releases match">Try another reason or search.</Empty>
      ) : (
        <div className={styles.stuckLayout}>
          <div className={styles.stuckListColumn}>
            <div className={styles.stuckList} role="group" aria-label="Stuck releases">
              {shown.map((decision) => {
                const isSelected = selected?.id === decision.id;
                return (
                  <button
                    key={decision.id}
                    type="button"
                    className={styles.stuckRow}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedId(decision.id)}
                  >
                    <span className={styles.stuckRowName}>
                      {decision.subjectName || decision.subjectId}
                    </span>
                    <span className={styles.stuckRowMeta}>
                      <Badge tone={OUTCOME_TONE[decision.outcome] ?? "neutral"}>
                        {discoveryGateLabel(decision.gate)}
                      </Badge>
                      <span className="small faint">
                        {decision.score === null ? "no score" : `score ${formatScore(decision.score)}`}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            {filtered.length > shown.length && (
              <div className={styles.stuckMore}>
                <span className="small muted">Showing {shown.length} of {filtered.length}</span>
                <Button small onClick={() => setVisible((current) => current + PAGE_INCREMENT)}>
                  Show more
                </Button>
              </div>
            )}
          </div>
          {selected !== null && (
            <StuckDetail decision={selected} scoreWeights={scoreWeights} scoreFloor={scoreFloor} />
          )}
        </div>
      )}
    </div>
  );
}
