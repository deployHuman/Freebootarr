"use client";

import Link from "next/link";
import { Badge, Table, WarningNote } from "../ui";
import type {
  LibraryAdoptResponse,
  OrganisePlanResponse,
  SettingsDescription,
  TagRepairResponse,
  UndoPlanResponse,
} from "../../lib/types";

/**
 * How the library will be named, and the vocabulary to change it.
 *
 * The templates are settings, not a dialog: a library is organised the same way
 * every time, so the answer to "how do I get Artist/Album/Track" is a setting
 * somebody edits once, and this is where they find out that it exists. The
 * tokens come from each setting's own help text, so this cannot drift from the
 * keys the renderer accepts.
 */
export function TemplateGuide({ settings }: { settings: readonly SettingsDescription[] }) {
  const templates = settings.filter(
    (setting) => setting.key.startsWith("media.") && setting.key.includes(".naming."),
  );
  if (templates.length === 0) return null;
  return (
    <div className="small muted" style={{ marginBottom: 8 }}>
      <div className="field-label" style={{ marginBottom: 4 }}>
        How files are named
      </div>
      <ul style={{ margin: "0 0 4px 16px", padding: 0 }}>
        {templates.map((setting) => (
          <li key={setting.key}>
            <code>{setting.key}</code>{" "}
            <code>{String(setting.value)}</code>
          </li>
        ))}
      </ul>
      {templates[0]?.help ?? ""} Change them in Settings → Music / Movies / TV → Library & quality; a path
      is never invented from a missing value, so a template that names one refuses rather than
      writing "undefined" into a name.
    </div>
  );
}

export function OrganiseResult({
  plan,
  undo,
}: {
  plan: OrganisePlanResponse | null;
  undo: UndoPlanResponse | null;
}) {
  if (plan === null && undo === null) return null;
  return (
    <>
      {plan !== null && (
        <>
          <div className="toolbar" style={{ marginBottom: 8 }}>
            <Badge tone={plan.dryRun ? "neutral" : "approved"}>
              {plan.dryRun ? "organise preview" : "organised"}
            </Badge>
            <span className="small muted">
              {plan.counts.moves} moves · {plan.counts.holds} holds · {plan.counts.skipped} skipped ·{" "}
              {plan.counts.refused} refused
            </span>
            {plan.runId !== null && <span className="mono small faint">run {plan.runId}</span>}
          </div>
          {plan.bulk !== null && (
            <div className="small muted" style={{ marginBottom: 8 }}>
              Bulk bound: {plan.bulk.targets} targets, limit {plan.bulk.targetLimit}
              {plan.bulk.overLimit ? " · over the count bound" : ""}
              {plan.bulk.overShare ? " · over the share bound" : ""}
            </div>
          )}
          {plan.templates.length > 0 && (
            <div className="small faint mono" style={{ marginBottom: 8 }}>
              {plan.templates.join("  ·  ")}
            </div>
          )}
          {plan.refusals.some((refusal) => refusal.code === "library-read-only") && (
            <WarningNote title="The library is mounted read-only.">
              Scanning and previews work, but files cannot be organised or moved until the
              library is writable. Mount the share read-write (remove <code>ro</code> from the
              host mount, or change a Docker Compose <code>:ro</code> mount to <code>:rw</code>),
              join the group that owns it, or relax the folder&apos;s mode, then re-run{" "}
              <Link href="/setup">Setup → Verify</Link>. See <Link href="/storage">Storage</Link>{" "}
              for the mount guide.
            </WarningNote>
          )}
          <Table label="Organise steps">
            <thead>
              <tr>
                <th>Item</th>
                <th>From</th>
                <th>To</th>
                <th>Outcome</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {plan.steps.map((step, index) => (
                <tr key={`${step.itemId}:${step.kind}:${index}`}>
                  <td className="mono small">{step.itemId}</td>
                  <td className="mono small">{step.from}</td>
                  <td className="mono small">{step.to}</td>
                  <td>
                    <Badge tone={step.outcome === "failed" ? "rejected" : "neutral"}>
                      {step.outcome}
                    </Badge>
                  </td>
                  <td className="small muted">{step.reason}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          {plan.refusals.length > 0 && (
            <div className="small" style={{ marginTop: 8 }}>
              {plan.refusals.map((refusal, index) => (
                <div key={`${refusal.code}:${index}`}>
                  <span className="mono">{refusal.code}</span> {refusal.path}: {refusal.message}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {undo !== null && (
        <div style={{ marginTop: 10 }}>
          <div className="toolbar" style={{ marginBottom: 6 }}>
            <Badge tone={undo.dryRun ? "neutral" : "approved"}>
              {undo.dryRun ? "undo preview" : "undone"}
            </Badge>
            <span className="small muted">
              {undo.dryRun
                ? `${undo.steps.length} planned · ${undo.counts.refused} refused`
                : `${undo.counts.undone} undone · ${undo.counts.refused} refused`}
            </span>
          </div>
          <Table label="Undo steps">
            <thead>
              <tr>
                <th>From</th>
                <th>To</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {undo.steps.map((step) => (
                <tr key={step.moveId}>
                  <td className="mono small">{step.from}</td>
                  <td className="mono small">{step.to}</td>
                  <td>
                    <Badge tone={step.outcome === "failed" ? "rejected" : "neutral"}>
                      {step.outcome}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </>
  );
}

export function TagRepairResultView({ result }: { result: TagRepairResponse | null }) {
  if (result === null) return null;
  return (
    <div style={{ marginTop: 10 }}>
      <div className="toolbar" style={{ marginBottom: 8 }}>
        <Badge tone={result.dryRun ? "neutral" : "approved"}>
          {result.dryRun ? "tag repair preview" : "tags repaired"}
        </Badge>
        <span className="small muted">
          {result.counts.planned} planned · {result.counts.written} written ·{" "}
          {result.counts.skipped} skipped · {result.counts.refused} refused ·{" "}
          {result.counts.failed} failed
        </span>
        {!result.writeTags && <Badge tone="deferred">music.write_tags is off</Badge>}
      </div>
      <Table label="Tag repair">
        <thead>
          <tr>
            <th>Item</th>
            <th>Path</th>
            <th>Outcome</th>
            <th>Changes</th>
            <th>Backup</th>
          </tr>
        </thead>
        <tbody>
          {result.items.map((item) => (
            <tr key={`${item.itemId}:${item.path}`}>
              <td className="mono small">{item.itemId}</td>
              <td className="mono small">{item.path || "—"}</td>
              <td>
                <Badge
                  tone={
                    item.outcome === "refused" || item.outcome === "failed"
                      ? "rejected"
                      : "neutral"
                  }
                >
                  {item.outcome}
                </Badge>
                {item.code !== null && <div className="small faint">{item.code}</div>}
              </td>
              <td className="small">
                {item.changes.length === 0
                  ? (item.message ?? "—")
                  : item.changes.map((change) => (
                      <div key={change.field} className="mono small">
                        {change.field}: {change.before ?? "(absent)"} → {change.after}
                      </div>
                    ))}
              </td>
              <td className="mono small">{item.backupPath ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </Table>
      {!result.dryRun && (
        <div className="small muted" style={{ marginTop: 8 }}>
          Rescan before previewing again: the scan now describes the files as they were.
        </div>
      )}
    </div>
  );
}

export function AdoptionResult({ result }: { result: LibraryAdoptResponse }) {
  return (
    <>
      <div className="toolbar" style={{ marginBottom: 8 }}>
        <Badge tone={result.dryRun ? "neutral" : "approved"}>
          {result.dryRun ? "dry run" : "applied"}
        </Badge>
        <span className="small muted">
          {result.counts.adopted} adopted · {result.counts.wouldAdopt} would adopt ·{" "}
          {result.counts.alreadyOwned} already owned · {result.counts.refused} refused
        </span>
      </div>
      <Table label="Adoption result">
        <thead>
          <tr>
            <th>Path</th>
            <th>Action</th>
            <th>Subject</th>
            <th>Reason</th>
          </tr>
        </thead>
        <tbody>
          {result.items.map((item) => (
            <tr key={`${item.itemId}:${item.path}`}>
              <td className="mono small">{item.path || `item ${item.itemId}`}</td>
              <td>
                <Badge tone={item.action === "refused" ? "rejected" : "neutral"}>
                  {item.action}
                </Badge>
              </td>
              <td className="small">
                {item.entry?.subjectName ?? item.proposed?.subjectName ?? "—"}
              </td>
              <td className="small muted">{item.code ?? item.message ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}
