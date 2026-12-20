import { Button, ErrorNote } from "../ui";
import type { FindingsRow } from "./FindingsTable";
import { ScanProgressPanel } from "./ScanProgressPanel";
import { ScanTargetField } from "./ScanTargetField";
import type { ScanCandidate } from "./types";
import type { NetworkScan } from "./useNetworkScan";

/**
 * One click, both checks. The sentence above the button is the notice, because
 * the click is the consent for both requests: the router check when no range was
 * chosen, then the sweep. A second checkbox would only add a step.
 */
export function NetworkScanForm({
  scan,
  onStart,
  row,
  notice,
  findings,
  serviceTotals,
}: {
  scan: NetworkScan;
  onStart: () => void | Promise<void>;
  row?: FindingsRow | undefined;
  /** What this screen's click consents to, said above the button. */
  notice: string;
  /** Live service findings to show; [] hides the table when a screen wants storage only. */
  findings?: readonly ScanCandidate[] | undefined;
  /** Whether the progress line counts service hits and unnamed answers. */
  serviceTotals?: boolean | undefined;
}) {
  return (
    <div className="setup-scan-fields">
      <ScanTargetField
        value={scan.target}
        onChange={(next) => scan.setTarget(next)}
        commonTargets={scan.commonTargets}
        onPickCommon={(target) => scan.chooseCommon(target)}
      />
      {scan.detected !== null ? (
        <p data-router-check role="status" className="small muted">
          {scan.detected.summary}
        </p>
      ) : scan.containerWarning ? (
        <p data-network-warning className="setup-network-warning">
          This is this server&apos;s own container network. Pick a common network or enter the
          range your devices are on.
        </p>
      ) : null}
      <p className="small muted setup-scan-notice">{notice}</p>
      {scan.busy && (
        <ScanProgressPanel
          scan={scan}
          row={row}
          findings={findings}
          serviceTotals={serviceTotals}
        />
      )}
      <Button
        variant={scan.busy ? "danger" : "primary"}
        onClick={() => (scan.busy ? scan.stop() : void onStart())}
        disabled={!scan.busy && scan.invalid !== null}
      >
        {scan.busy ? "Stop scan" : "Scan my network"}
      </Button>
      {scan.error !== null && <ErrorNote>{scan.error}</ErrorNote>}
    </div>
  );
}
