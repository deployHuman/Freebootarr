"use client";

import { formatScore } from "../../lib/events";
import type { Decision } from "../../lib/types";
import styles from "./taste.module.css";

const COMPONENT_LABEL: Readonly<Record<string, string>> = {
  chart: "Chart",
  relevance: "Taste match",
  popularity: "Popularity",
  recency: "Recency",
  radio: "Radio",
};

/**
 * The score a discovery decision earned, split into what each component
 * contributed: `component × scoring weight`. Used on the recommended picks and
 * on the stuck decisions, so both read the same arithmetic.
 */
export function ScoreGains({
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
    <div className={styles.gainSection}>
      <h4 className={styles.gainHeading}>Score gains</h4>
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
    </div>
  );
}
