"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { SCHEDULED_TASKS_HREF } from "../../lib/jobs";
import { useApi } from "../../lib/useApi";
import type { FeaturesResponse } from "../../lib/types";
import { pageSizes } from "../../lib/page-sizes";
import { Shell } from "../../components/Shell";
import {
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  Loading,
  PageIntro,
  Table,
  formatDate,
} from "../../components/ui";

interface LogRecord {
  at: string;
  level: "trace" | "debug" | "info" | "warn" | "error" | "fatal";
  module: string;
  message: string;
  source: { file: string | null; line: number | null; method: string | null };
  context?: Record<string, unknown> | null;
  error?: { name: string; message: string; stack: string | null; code: string | null } | null;
  runId?: string | null;
}

const LEVELS = ["", "trace", "debug", "info", "warn", "error", "fatal"];

const TONE: Record<string, string> = {
  trace: "muted",
  debug: "muted",
  info: "ok",
  warn: "warn",
  error: "error",
  fatal: "error",
};

/**
 * `/api/logs` does not project the row id, so a row's identity is its content.
 * Repeated identical lines are told apart by their occurrence in the page.
 */
function rowsOf(logs: readonly LogRecord[]): { record: LogRecord; key: string }[] {
  const seen = new Map<string, number>();
  return logs.map((record) => {
    const base = JSON.stringify([
      record.at,
      record.level,
      record.module,
      record.source.file,
      record.source.line,
      record.source.method,
      record.message,
    ]);
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return { record, key: occurrence === 0 ? base : `${base}|${occurrence}` };
  });
}

function where(source: LogRecord["source"]): string {
  if (source.file === null) return "—";
  const file = source.file.split("/").slice(-2).join("/");
  const method = source.method === null ? "" : `${source.method}()`;
  const line = source.line === null ? "" : `:${source.line}`;
  return `${file}${line}${method.length > 0 ? ` · ${method}` : ""}`;
}

export default function LogsPage() {
  const [level, setLevel] = useState("");
  const [module, setModule] = useState("");
  const [limit, setLimit] = useState(200);
  const [openKey, setOpenKey] = useState<string | null>(null);

  const params = new URLSearchParams({ limit: String(limit) });
  if (level !== "") params.set("level", level);
  if (module.trim() !== "") params.set("module", module.trim());

  const features = useApi<FeaturesResponse>("/api/features");
  // The log page opens at 100 and offers the larger pages a diagnostic read needs.
  const limitOptions = pageSizes(features.data?.limits?.maxLimit, 100);
  const feed = useApi<{ logs: LogRecord[] }>(`/api/logs?${params.toString()}`);
  const logs = feed.data?.logs ?? [];

  return (
    <Shell
      title="Logs"
      subtitle="What the server has been doing, for when something goes wrong"
      actions={
        <Button small onClick={feed.reload} disabled={feed.loading}>
          {feed.loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <PageIntro>
        Filter the server log by level and module. Old entries are cleared
        automatically, so copy anything you need to keep.
      </PageIntro>
      <div className="small muted" style={{ marginBottom: 16 }}>
        Decisions and abnormal job attempts are recorded separately in{" "}
        <Link href="/events">Events</Link>, with the schedule in{" "}
        <Link href={SCHEDULED_TASKS_HREF}>Scheduled tasks</Link>.
      </div>

      <Card title="Filters" subtitle="Narrow the list to one level, one module, or a longer page">
        <div className="toolbar">
          <Field label="Level" hint="trace is the most detailed, fatal the most severe">
            <select className="select" value={level} onChange={(event) => setLevel(event.target.value)}>
              {LEVELS.map((value) => (
                <option key={value || "any"} value={value}>
                  {value === "" ? "any" : value}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Module" hint="part of a module name, such as downloads">
            <input
              className="input"
              type="text"
              value={module}
              placeholder="core.downloads"
              onChange={(event) => setModule(event.target.value)}
            />
          </Field>
          <Field label="Limit" hint="how many entries to show">
            <select className="select" value={limit} onChange={(event) => setLimit(Number(event.target.value))}>
              {limitOptions.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <details style={{ marginTop: 10 }}>
          <summary className="small faint" style={{ cursor: "pointer" }}>
            Levels, and how long entries are kept
          </summary>
          <div className="small faint" style={{ marginTop: 6 }}>
            From most to least detailed: <span className="mono">trace</span>,{" "}
            <span className="mono">debug</span>, <span className="mono">info</span>,{" "}
            <span className="mono">warn</span>, <span className="mono">error</span> and{" "}
            <span className="mono">fatal</span>. By default an entry is deleted after 14 days
            or when the log reaches 200,000 rows, oldest first; both limits are settings.
          </div>
        </details>
      </Card>

      {feed.error !== null && <ErrorNote>{feed.error}</ErrorNote>}

      <Card
        title="Entries"
        subtitle={`${logs.length} record${logs.length === 1 ? "" : "s"}; newest first`}
      >
        {feed.data === null ? (
          feed.loading ? (
            <Loading />
          ) : (
            <Empty title="The log could not be read">
              Reload the page; if it stays empty, check that the server is running.
            </Empty>
          )
        ) : logs.length === 0 ? (
          level === "" && module.trim() === "" ? (
            <Empty title="Nothing has been logged yet">
              Entries appear here as the server runs.
            </Empty>
          ) : (
            <Empty title="Nothing matches those filters">
              Clear the level or module filter to see every entry.
            </Empty>
          )
        ) : (
          <Table label="Log entries">
            <thead>
              <tr>
                <th>At</th>
                <th>Level</th>
                <th>Module</th>
                <th>Where</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {rowsOf(logs).map(({ record, key }, index) => {
                const open = openKey === key;
                const detailsId = `log-entry-${index}`;
                return (
                  <Fragment key={key}>
                    <tr>
                      <td className="mono">
                        <button
                          className="table-action"
                          type="button"
                          aria-label={`Log entry at ${formatDate(record.at)}: ${record.message}`}
                          aria-expanded={open}
                          aria-controls={open ? detailsId : undefined}
                          onClick={() => setOpenKey(open ? null : key)}
                        >
                          {formatDate(record.at)}
                        </button>
                      </td>
                      <td>
                        <span className={`badge ${TONE[record.level] ?? "muted"}`}>{record.level}</span>
                      </td>
                      <td className="mono">{record.module}</td>
                      <td className="mono muted">{where(record.source)}</td>
                      <td>{record.message}</td>
                    </tr>
                    {open && (
                      <tr id={detailsId}>
                        <td colSpan={5}>
                          <pre className="code">
                            {JSON.stringify(
                              {
                                context: record.context ?? null,
                                error: record.error ?? null,
                                runId: record.runId ?? null,
                              },
                              null,
                              2,
                            )}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
    </Shell>
  );
}
