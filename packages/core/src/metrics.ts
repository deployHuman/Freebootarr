/**
 * The scrape snapshot: counts from the record, rendered as Prometheus text.
 *
 * Nothing here is a second store. Every number is a SQL count over a table the
 * record already writes (decisions, events, grabs, imports, library rows), so a
 * metric cannot disagree with the page that shows the same rows. The renderer
 * is separate from the collector so a test can assert the text and the server
 * can add its own process gauges without teaching core about `process`.
 *
 * The endpoint is opt-in (`metrics.enabled`) and reuses the API token: a
 * scrape is a read, and a read that authentication would refuse over `/api`
 * must not be open here.
 */

import { selectMetricsCounts } from "./persist/metrics.js";

export interface MetricCount {
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

/** The raw counts `selectMetricsCounts` returns, before the process gauges. */
export interface MetricsCounts {
  readonly schemaVersion: number;
  readonly decisions: readonly MetricCount[];
  readonly events: number;
  readonly grabs: readonly MetricCount[];
  readonly imports: readonly MetricCount[];
  readonly library: readonly MetricCount[];
}

export interface MetricsSnapshot extends MetricsCounts {
  /** Process gauges, supplied by the host so core never reads `process`. */
  readonly process?: {
    readonly rssBytes: number;
    readonly uptimeSeconds: number;
  };
}

export function collectMetrics(): MetricsSnapshot {
  return selectMetricsCounts();
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function labelsOf(labels: Readonly<Record<string, string>>): string {
  const entries = Object.entries(labels);
  if (entries.length === 0) return "";
  return `{${entries.map(([name, value]) => `${name}="${escapeLabel(value)}"`).join(",")}}`;
}

/**
 * Prometheus's text exposition format. Every family has a HELP and a TYPE so a
 * scraper documents itself, and a series is emitted only when it exists: an
 * absent outcome is not a zero, it is a row that was never written.
 */
export function renderMetrics(snapshot: MetricsSnapshot): string {
  const lines: string[] = [];
  const family = (
    name: string,
    type: "counter" | "gauge",
    help: string,
    series: readonly { labels?: Readonly<Record<string, string>>; value: number }[],
  ): void => {
    lines.push(`# HELP ${name} ${help}`);
    lines.push(`# TYPE ${name} ${type}`);
    for (const point of series) {
      lines.push(`${name}${labelsOf(point.labels ?? {})} ${point.value}`);
    }
  };

  family("freebootarr_up", "gauge", "1 while the process is answering scrapes.", [{ value: 1 }]);
  family("freebootarr_schema_version", "gauge", "The applied migration version.", [
    { value: snapshot.schemaVersion },
  ]);

  family(
    "freebootarr_decisions_total",
    "counter",
    "Decision rows by media type and outcome.",
    snapshot.decisions.map((entry) => ({
      labels: { media_type: entry.labels.media_type ?? "", outcome: entry.labels.outcome ?? "" },
      value: entry.value,
    })),
  );

  family("freebootarr_events_total", "counter", "Events on the append-only stream.", [
    { value: snapshot.events },
  ]);

  family(
    "freebootarr_grabs",
    "gauge",
    "Grab rows by download state.",
    snapshot.grabs.map((entry) => ({ labels: { state: entry.labels.state ?? "" }, value: entry.value })),
  );

  family(
    "freebootarr_imports",
    "gauge",
    "Import rows by state.",
    snapshot.imports.map((entry) => ({ labels: { state: entry.labels.state ?? "" }, value: entry.value })),
  );

  family(
    "freebootarr_library_files",
    "gauge",
    "Library rows by media type.",
    snapshot.library.map((entry) => ({
      labels: { media_type: entry.labels.media_type ?? "" },
      value: entry.value,
    })),
  );

  family(
    "freebootarr_library_bytes",
    "gauge",
    "Bytes recorded by library rows, by media type.",
    snapshot.library.map((entry) => ({
      labels: { media_type: entry.labels.media_type ?? "" },
      value: Number(entry.labels.bytes ?? 0),
    })),
  );

  if (snapshot.process !== undefined) {
    family("freebootarr_process_resident_memory_bytes", "gauge", "Resident memory of the process.", [
      { value: snapshot.process.rssBytes },
    ]);
    family("freebootarr_process_uptime_seconds", "gauge", "Seconds since the process started.", [
      { value: snapshot.process.uptimeSeconds },
    ]);
  }

  return `${lines.join("\n")}\n`;
}
