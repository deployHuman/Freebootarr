"use client";

import type { ReactNode } from "react";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  KeyValue,
  Stat,
} from "../ui";
import styles from "./discover.module.css";
import { capSummary, emptyExplanation } from "./wanted-model";
import type { WantedStateModel } from "./wanted-state";

function GateBreakdown({ byGate }: { byGate: Record<string, number> }) {
  const entries = Object.entries(byGate).sort(
    ([leftName, leftCount], [rightName, rightCount]) =>
      rightCount - leftCount || leftName.localeCompare(rightName),
  );
  if (entries.length === 0) {
    return <div className="small muted">This run recorded no reasons.</div>;
  }
  return (
    <div className="chip-row">
      {entries.map(([gate, count]) => (
        <Badge tone="deferred" key={gate}>
          {gate} · {count}
        </Badge>
      ))}
    </div>
  );
}

export function WantedTools({ state }: { state: WantedStateModel }) {
  const {
    active,
    activeEnabled,
    selectedSources,
    setSelectedSources,
    floor,
    setFloor,
    limit,
    setLimit,
    promote,
    setPromote,
    run,
    running,
    runError,
  } = state;
  if (active === null) return null;
  return (
    <details className={styles.tools}>
      <summary>Discovery tools</summary>
      <div className="grid grid-2">
      <Card title={active.label} subtitle={active.description}>
        <KeyValue
          items={[
            ["Domain", <span className="mono" key="id">{active.id}</span>],
            ["Media", active.mediaType],
            ["One item is a", active.unit],
            [
              "Sources",
              active.hasSources
                ? active.sources.map((source) => source.label).join(", ")
                : "none yet",
            ],
            ...(active.limits === undefined
              ? []
              : [["Wanted caps", capSummary(active.limits)] as [string, ReactNode]]),
          ]}
        />
        {!active.hasSources && <div className="divider" />}
        {!active.hasSources && <div className="small muted">{active.note}</div>}
      </Card>

      <Card
        title="Run discovery"
        subtitle="Check your sources for new items"
        actions={
          <Badge tone={promote ? "partial" : "neutral"}>
            {promote ? "promote" : "dry run"}
          </Badge>
        }
      >
        {active.hasSources ? (
          <>
            <Field label="Sources">
              <div className="chip-row">
                {active.sources.map((source) => (
                  <label className="chip" key={source.id} style={{ cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={selectedSources.includes(source.id)}
                      onChange={(event) => {
                        setSelectedSources((current) =>
                          event.target.checked
                            ? [...current, source.id]
                            : current.filter((id) => id !== source.id),
                        );
                      }}
                    />{" "}
                    {source.label}
                  </label>
                ))}
              </div>
            </Field>
            <div className="toolbar" style={{ marginTop: 12 }}>
              <Field label="Minimum score" hint="leave blank to use the saved default">
                {/* The floor bound is `min_score` (0–10) in /api/settings; this
                    page does not fetch that document, so only the shape is
                    declared here and the server remains the authority. */}
                <input
                  className="input"
                  type="text"
                  inputMode="decimal"
                  pattern="^-?[0-9]*[.]?[0-9]*$"
                  placeholder="saved default"
                  value={floor}
                  onChange={(event) => setFloor(event.target.value)}
                />
              </Field>
              <Field label="Per-source limit" hint="leave blank to use the saved default">
                {/* The real ceiling is `max_subjects` in /api/settings and the
                    positive-integer check in POST /api/wanted/run. */}
                <input
                  className="input"
                  type="text"
                  inputMode="numeric"
                  pattern="^[0-9]*$"
                  placeholder="saved default"
                  value={limit}
                  onChange={(event) => setLimit(event.target.value)}
                />
              </Field>
              <Field label="Add survivors">
                <label className="small muted">
                  <input
                    type="checkbox"
                    checked={promote}
                    onChange={(event) => setPromote(event.target.checked)}
                  />{" "}
                  add them to the wanted list
                </label>
              </Field>
            </div>
            <div className="divider" />
            <div className="small muted">
              A dry run records what it found and why, but adds nothing to the list.
              Adding survivors is safe to repeat: the same item is never added twice.
            </div>
            <div style={{ marginTop: 12 }}>
              <Button
                variant="primary"
                onClick={() => void run()}
                disabled={running || !activeEnabled || selectedSources.length === 0}
              >
                {running ? "Running…" : promote ? "Run and add" : "Run dry"}
              </Button>
            </div>
          </>
        ) : (
          <Empty title="No sources yet">{emptyExplanation(active)}</Empty>
        )}
        {runError !== null && <ErrorNote>{runError}</ErrorNote>}
      </Card>
      </div>
    </details>
  );
}

export function WantedLastRun({ state }: { state: WantedStateModel }) {
  const { report } = state;
  if (report === null) return null;
  return (
    <Card
      title="Last run"
      subtitle={report.note ?? "What the last run found"}
    >
      <div className="grid grid-4">
        <Stat label="Considered" value={report.considered} />
        <Stat label="Passed" value={report.published} tone="green" />
        <Stat
          label="Below minimum"
          value={report.belowFloor}
          tone={report.belowFloor > 0 ? "amber" : undefined}
        />
        <Stat
          label="Rejected"
          value={report.rejected}
          tone={report.rejected > 0 ? "red" : undefined}
        />
      </div>
      <div className="grid grid-4" style={{ marginTop: 12 }}>
        <Stat label="Held back" value={report.deferred} tone="amber" />
        <Stat label="Added" value={report.promoted} tone="blue" />
        {(report.held ?? 0) > 0 && (
          <Stat label="Held by cap" value={report.held} tone="amber" />
        )}
        <Stat label="Duration" value={`${report.durationMs} ms`} />
        <Stat label="Sources" value={report.sources.length} />
      </div>
      <div className="divider" />
      <div className="small muted" style={{ marginBottom: 6 }}>
        Reasons recorded
      </div>
      <GateBreakdown byGate={report.byGate} />
      {report.errors.length > 0 && (
        <>
          <div className="divider" />
          {report.errors.map((error) => (
            <ErrorNote key={`${error.source}:${error.message}`}>
              {error.source}: {error.message}
            </ErrorNote>
          ))}
        </>
      )}
    </Card>
  );
}
