"use client";

import { useApi } from "../../../lib/useApi";
import type {
  DiscoveredPlugin,
  PluginAnalysis,
  PluginAnalysisView,
  PluginGrants,
} from "../../../lib/types";
import { Badge, Card, Empty, ErrorNote, Loading, Table } from "../../ui";
import {
  GATE_NOTE,
  PLUGINS_PATH,
  grantSentences,
  riskTone,
  severityTone,
} from "./pluginModel";

export function PluginAnalysisCard({ plugin }: { plugin: DiscoveredPlugin }) {
  const id = plugin.manifest?.id ?? "";
  const detail = useApi<PluginAnalysisView>(
    id.length === 0 ? null : `${PLUGINS_PATH}/${encodeURIComponent(id)}/analysis`,
  );

  const analysis = detail.data?.analysis ?? null;
  const grants = detail.data?.manifest?.capabilities ?? plugin.grants;

  return (
    <Card
      title={`Checks · ${id}`}
      subtitle="What it declares, and what the checks found"
      actions={
        <Badge tone={riskTone(analysis?.risk ?? plugin.risk)}>
          risk {analysis?.risk ?? plugin.risk ?? "unknown"}
        </Badge>
      }
    >
      {detail.error !== null && <ErrorNote>{detail.error}</ErrorNote>}
      {analysis === null && detail.loading ? (
        <Loading label="Reading analysis" />
      ) : analysis === null ? (
        <Empty title="No analysis returned" />
      ) : (
        <AnalysisBody analysis={analysis} grants={grants} />
      )}
      <div className="divider" />
      <details>
        <summary className="small">
          What the checks do not protect against
        </summary>
        <div className="small faint" style={{ marginTop: 6 }}>
          {GATE_NOTE}
        </div>
      </details>
    </Card>
  );
}

export function AnalysisBody({
  analysis,
  grants,
}: {
  analysis: PluginAnalysis;
  grants: PluginGrants | null;
}) {
  return (
    <>
      {analysis.blocking && (
        <div className="small" style={{ color: "var(--red)", marginBottom: 8 }}>
          This plugin cannot be activated until the blocking finding is fixed. Upload
          the corrected folder.
        </div>
      )}

      {analysis.summary.length > 0 && (
        <>
          <div className="small muted" style={{ marginBottom: 4 }}>What it says it does</div>
          <ul className="small" style={{ margin: "0 0 10px 16px", padding: 0 }}>
            {analysis.summary.map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </>
      )}

      <div className="small muted" style={{ marginBottom: 4 }}>What the checks found</div>
      {analysis.findings.length === 0 ? (
        <div className="small muted">No problems found.</div>
      ) : (
        <Table label="Plugin analysis findings">
          <thead>
            <tr><th>Severity</th><th>Finding</th><th>Evidence</th></tr>
          </thead>
          <tbody>
            {analysis.findings.map((finding) => (
              <tr key={`${finding.id}-${finding.title}`}>
                <td>
                  <Badge tone={severityTone(finding.severity)}>{finding.severity}</Badge>
                </td>
                <td className="small">
                  <div>{finding.title}</div>
                  <div className="faint mono">{finding.id}</div>
                  {finding.detail !== undefined && (
                    <div className="faint" style={{ marginTop: 4 }}>{finding.detail}</div>
                  )}
                </td>
                <td className="small">
                  {finding.evidence === undefined ? (
                    <span className="muted">—</span>
                  ) : (
                    <pre className="code small">{finding.evidence}</pre>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <div className="small muted" style={{ margin: "12px 0 4px" }}>What it is allowed to use</div>
      {grants === null ? (
        <div className="small muted">
          Its permissions are named in the summary above.
        </div>
      ) : (
        <ul className="small" style={{ margin: "0 0 0 16px", padding: 0 }}>
          {grantSentences(grants).map((sentence) => (
            <li key={sentence}>{sentence}</li>
          ))}
        </ul>
      )}
    </>
  );
}
