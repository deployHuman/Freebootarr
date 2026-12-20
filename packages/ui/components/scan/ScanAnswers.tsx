import type { ScanAnswer } from "./types";

/**
 * What answered and named nothing. Its own section, not a row in the results
 * table: an unnamed port has no service, no icon and nothing to add, and three
 * guesses about it are exactly what this app used to print.
 */
export function ScanAnswers({
  answers,
  hint,
}: {
  answers: readonly ScanAnswer[];
  /** A screen's own next step when the wizard's picker sentence does not fit. */
  hint?: string | undefined;
}) {
  if (answers.length === 0) return null;
  return (
    <div style={{ marginTop: 10 }}>
      <div className="small muted">Answered, not identified:</div>
      <ul className="scan-answers">
        {answers.map((answer) => (
          <li key={`${answer.host}:${answer.port}`} className="small">
            <span className="mono">
              {answer.host}:{answer.port}
            </span>
            <span className="faint">
              {answer.status === undefined ? "answered" : `HTTP ${answer.status}`}
              {answer.server === undefined ? "" : ` · ${answer.server}`}
            </span>
          </li>
        ))}
      </ul>
      <p className="small faint" style={{ marginTop: 4 }}>
        {hint ??
          "A router, a printer or a dashboard answers here; it does not identify as one of these apps. Open the address in a browser, or add the service from the picker below."}
      </p>
    </div>
  );
}
