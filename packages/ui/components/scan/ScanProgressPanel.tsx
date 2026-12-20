import { elapsedText } from "../../lib/duration";
import type { ScanCandidate } from "./types";
import { FindingsTable, type FindingsRow } from "./FindingsTable";
import type { NetworkScan } from "./useNetworkScan";

/**
 * What the running sweep is doing: the range it reads, how far it got, the host
 * and port in flight, and every hit so far — the last of which is what makes a
 * minute-long wait useful instead of opaque.
 */
export function ScanProgressPanel({
  scan,
  row,
  findings,
  serviceTotals = true,
}: {
  scan: NetworkScan;
  row?: FindingsRow | undefined;
  /** What the live list shows; absent means the service findings this sweep made. */
  findings?: readonly ScanCandidate[] | undefined;
  /** Whether the progress line counts service hits and unnamed answers. */
  serviceTotals?: boolean | undefined;
}) {
  const liveFindings = findings ?? scan.findings;
  if (scan.phase === "router") {
    return (
      <div className="scan-progress" data-scan-progress>
        <p className="small muted">Checking your router… {elapsedText(scan.elapsedMs)}</p>
      </div>
    );
  }

  const { plan, progress, probe } = scan;
  const stage = progress?.phase ?? scan.stage ?? "identify";
  const phaseLabel = stage === "ports" ? "Scanning ports" : "Identifying";
  const unit = stage === "ports" ? "port checks" : "hosts";
  return (
    <div className="scan-progress" data-scan-progress>
      <div className="scan-progress-line">
        <span className="small">
          {progress === null
            ? `${phaseLabel} ${scan.scanning ?? "the network"}… ${elapsedText(scan.elapsedMs)}`
            : `${phaseLabel}: ${progress.done} / ${progress.total} ${unit} · ${elapsedText(scan.elapsedMs)}${
                !serviceTotals || progress.found === 0 ? "" : ` · ${progress.found} found`
              }${
                !serviceTotals || scan.answers.length === 0
                  ? ""
                  : ` · ${scan.answers.length} unnamed`
              }`}
        </span>
        {plan !== null && (
          <span className="small faint">
            {`${plan.hosts} hosts × ${plan.ports} ports · ${plan.backend ?? "connect"}${
              plan.scanType === "syn" ? " / SYN" : ""
            } · ${plan.probes ?? plan.concurrency} in flight`}
          </span>
        )}
      </div>
      {plan === null ? (
        <progress className="scan-progress-bar" aria-label="Scan progress" />
      ) : (
        <progress
          className="scan-progress-bar"
          aria-label="Scan progress"
          value={progress?.done ?? 0}
          max={Math.max(
            1,
            progress?.total ?? (stage === "ports" ? plan.hosts * plan.ports : plan.hosts),
          )}
        />
      )}
      {probe !== null && (
        <p className="small muted" data-scan-probe>
          {probe.phase === "identify" ? "Identifying" : "Checking"} {probe.host}:{probe.port}…
        </p>
      )}
      {progress !== null && progress.done === 0 && probe === null && (
        <p className="small muted">
          Waiting for the first hosts to finish; a silent host can take a while.
        </p>
      )}
      {stage === "identify" && progress !== null && progress.host.length > 0 && (
        <p className="small muted">Checked {progress.host}</p>
      )}
      {liveFindings.length > 0 && (
        <FindingsTable candidates={liveFindings} row={row} live />
      )}
    </div>
  );
}
