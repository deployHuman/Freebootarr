"use client";

/**
 * The saved refresh report and the NFO/artwork write report, including the
 * preview-only and applied states of a write.
 */

import Link from "next/link";
import { Badge, Table, pretty } from "../../ui";
import type {
  MetadataRefreshReport,
  MetadataWriteReportView,
} from "../../../lib/types";
import { RefreshOutcomeChips, WriteCountsChips } from "./RefreshProgressViews";
import {
  OUTCOME_LABELS,
  RECORD_WORDS,
  SETTINGS_METADATA_HREF,
  WRITE_SWITCH_OFF,
  capitalize,
  countText,
  countsOfReport,
  outcomeSentence,
} from "./metadataModel";

export function ReportView({ report }: { report: MetadataRefreshReport }) {
  const write = report.write ?? null;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="toolbar">
        <Badge tone="approved">saved</Badge>
        <span className="small muted">
          {countText(report.written, RECORD_WORDS)} saved to the catalog
        </span>
      </div>
      <p className="small" style={{ margin: 0 }}>
        {outcomeSentence(report)}
      </p>
      <RefreshOutcomeChips counts={countsOfReport(report)} />
      <div className="small faint">
        {capitalize(OUTCOME_LABELS.skipped)} means complete cached metadata was kept. Local
        metadata comes from NFO and sidecar files; online matches come from the configured
        provider. {capitalize(OUTCOME_LABELS.review)} waits for your decision.
      </div>
      {write !== null &&
        (write.enabled ? (
          <div className="stack" style={{ gap: 4 }}>
            <span className="small">
              NFO and artwork files: {write.written} written, {write.skipped} skipped,{" "}
              {write.refused} refused, {write.failed} failed across{" "}
              {countText(write.pages, { one: "write page", many: "write pages" })}.
            </span>
            <WriteCountsChips write={write} />
            {!write.complete && (
              <span className="small muted">
                Library file writing stopped early; the next write continues from{" "}
                {write.nextOffset ?? 0}.
              </span>
            )}
          </div>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>
            {WRITE_SWITCH_OFF}{" "}
            <Link href={SETTINGS_METADATA_HREF}>Settings → Media → Metadata &amp; artwork</Link>
          </p>
        ))}
      {report.complete === false && (
        <p className="small muted" style={{ margin: 0 }}>
          This run stopped before the end of the library at title {report.nextOffset ?? 0}; run it
          again to continue from there.
        </p>
      )}
      <details>
        <summary className="small">Full report</summary>
        <pre className="code" style={{ margin: 0 }}>{pretty(report)}</pre>
      </details>
    </div>
  );
}

export function WriteReportView({
  report,
  applied,
}: {
  report: MetadataWriteReportView;
  applied: boolean;
}) {
  const counts = Object.entries({
    planned: report.planned,
    written: report.written,
    skipped: report.skipped,
    refused: report.refused,
    failed: report.failed,
  }).filter(([, value]) => value > 0);
  const shown = report.items.filter((item) => item.action !== "skip" || item.outcome === "skipped");
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="toolbar">
        <Badge tone={applied ? "approved" : "deferred"}>{applied ? "applied" : "preview only"}</Badge>
        <span className="small muted">
          {report.scanned} titles · {report.writeMetadata ? "writing enabled" : "writing switch off"}
        </span>
      </div>
      {counts.length > 0 && (
        <div className="chip-row">
          {counts.map(([name, value]) => (
            <span className="chip" key={name}>{name} · {String(value)}</span>
          ))}
        </div>
      )}
      {!report.complete && (
        <p className="small muted" style={{ margin: 0 }}>
          The run stopped at its limit. Run it again from {report.nextOffset ?? 0}.
        </p>
      )}
      {shown.length > 0 && (
        <Table label="Metadata writes">
          <thead>
            <tr>
              <th>Title</th>
              <th>Kind</th>
              <th>Target</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 25).map((item, index) => (
              <tr key={`${item.catalogKey}:${item.kind}:${item.targetPath}:${index}`}>
                <td className="small">{item.name}</td>
                <td className="mono small">{item.kind}</td>
                <td className="mono small">{item.targetPath || "—"}</td>
                <td className="small">
                  {item.outcome}
                  {item.code === null ? "" : ` (${item.code})`}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
