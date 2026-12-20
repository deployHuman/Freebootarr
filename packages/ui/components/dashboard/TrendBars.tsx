"use client";

import styles from "./dashboard.module.css";

export interface TrendSegment {
  key: string;
  label: string;
  value: number;
  color: string;
}

export interface TrendBar {
  day: string;
  segments: TrendSegment[];
}

/**
 * A compact stacked bar chart in plain CSS: no chart dependency, readable to a
 * screen reader as one labelled image, and each column carries its exact
 * numbers in a tooltip.
 */
export function TrendBars({
  bars,
  label,
  emptyText,
  formatValue,
}: {
  bars: readonly TrendBar[];
  label: string;
  emptyText: string;
  formatValue?: ((value: number) => string) | undefined;
}) {
  const format = formatValue ?? ((value: number) => String(value));
  const totals = bars.map((bar) => bar.segments.reduce((sum, segment) => sum + segment.value, 0));
  const max = Math.max(0, ...totals);
  if (max === 0) return <div className={styles.trendEmpty}>{emptyText}</div>;

  const first = bars[0]?.day ?? "";
  const last = bars[bars.length - 1]?.day ?? "";
  return (
    <div className={styles.trend} role="img" aria-label={label}>
      <div className={styles.trendBars}>
        {bars.map((bar, index) => {
          const total = totals[index] ?? 0;
          const title = [
            `${bar.day}: ${format(total)}`,
            ...bar.segments
              .filter((segment) => segment.value > 0)
              .map((segment) => `${segment.label} ${format(segment.value)}`),
          ].join(" · ");
          return (
            <div className={styles.trendColumn} key={bar.day} title={title}>
              <div
                className={styles.trendStack}
                style={{ height: `${Math.round((total / max) * 100)}%` }}
              >
                {bar.segments
                  .filter((segment) => segment.value > 0)
                  .map((segment) => (
                    <span
                      key={segment.key}
                      className={styles.trendSegment}
                      style={{ flexGrow: segment.value, background: segment.color }}
                    />
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className={styles.trendAxis} aria-hidden="true">
        <span>{first}</span>
        <span>{last}</span>
      </div>
    </div>
  );
}
