import { percent, type ClientState } from "./clientQueueModel";
import styles from "./downloads.module.css";

/** The in-cell progress bar a torrent client draws: fill, border and the number on top. */
export function QueueProgress({
  progress,
  label,
  state,
}: {
  progress: number;
  label: string;
  state?: ClientState | undefined;
}) {
  const value = percent(progress);
  return (
    <div
      className={styles.progress}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <span className={styles.progressFill} data-state={state} style={{ width: `${value}%` }} />
      <span className={styles.progressText}>{value}%</span>
    </div>
  );
}
