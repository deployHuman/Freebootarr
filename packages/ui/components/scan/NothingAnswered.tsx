import type { ScanReport } from "./types";

/**
 * The sweep finished and nothing answered. A refusal means "not installed"; a
 * timeout means "firewalled from this container" — two different sentences and
 * two different fixes, which is why they are not collapsed into "no results".
 */
export function NothingAnswered({ report }: { report: ScanReport }) {
  return (
    <div style={{ marginTop: 12 }}>
      <div className="small muted">
        Nothing answered on {report.hosts.length} host
        {report.hosts.length === 1 ? "" : "s"} across {report.ports.length} ports.
      </div>
      <p className="small" style={{ marginTop: 6 }}>
        <strong>Two different reasons, two different fixes.</strong> A host that refuses the
        connection immediately is not running the service at all. A host that times out is
        usually a firewall between this container and it: publish the service on the host, or
        run this container with <span className="mono">network_mode: host</span> so it shares
        the host&apos;s network. {report.hint ?? ""}
      </p>
    </div>
  );
}
