"use client";

import { useApi } from "../../lib/useApi";
import type { Diagnostics } from "../../lib/types";
import { Shell } from "../../components/Shell";
import {
  Badge,
  Button,
  Card,
  ErrorNote,
  KeyValue,
  Loading,
  PageIntro,
  Table,
  formatDate,
} from "../../components/ui";

function formatPayloadBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fingerprintItems(
  fingerprint: NonNullable<Diagnostics["fingerprint"]>,
): [string, string][] {
  const items: [string, string][] = [
    ["switch", fingerprint.enabled ? "on" : "off"],
    ["configured", fingerprint.configured],
    ["resolved", fingerprint.path ?? "not found"],
    ["version", fingerprint.version ?? "not reported"],
  ];
  if (fingerprint.reason !== null) items.push(["reason", fingerprint.reason]);
  return items;
}

export default function DiagnosticsPage() {
  const diagnostics = useApi<Diagnostics>("/api/diagnostics");

  return (
    <Shell
      title="Diagnostics"
      subtitle="Whether the database is healthy and up to date"
      actions={
        <Button small onClick={diagnostics.reload} disabled={diagnostics.loading}>
          {diagnostics.loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <PageIntro>
        Everything this server knows lives in one database; this page shows which version is
        running, where the file is and what it has recorded. If an upgrade goes wrong, the
        database from before it sits beside the live file as{" "}
        <span className="mono">app.db.bak-v&lt;N&gt;</span>.
      </PageIntro>

      {diagnostics.error !== null && <ErrorNote>{diagnostics.error}</ErrorNote>}

      {diagnostics.data === null ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-2">
            <Card
              title="Schema"
              subtitle={diagnostics.data.system.pending ? "upgrade pending" : "up to date"}
              actions={
                <Badge tone={diagnostics.data.system.pending ? "deferred" : "valid"}>
                  v{diagnostics.data.system.schema} / v{diagnostics.data.system.latestSchema}
                </Badge>
              }
            >
              <div className="small muted" style={{ marginBottom: 8 }}>
                {diagnostics.data.system.pending
                  ? "An upgrade is waiting. Restart the server to apply it."
                  : "Nothing to do: the database matches this build."}
              </div>
              <KeyValue
                items={[
                  ["state dir", diagnostics.data.system.stateDir],
                  ["database", diagnostics.data.system.dbPath],
                  ["SQLite", diagnostics.data.system.sqliteVersion ?? "not reported"],
                  [
                    "migrations",
                    `${diagnostics.data.system.migrations.filter((migration) => migration.applied).length} of ${diagnostics.data.system.migrations.length} applied`,
                  ],
                ]}
              />
            </Card>

            <Card
              title="Unpacker"
              subtitle="The program this build calls for archives the built-in reader cannot open"
            >
              <KeyValue
                items={[
                  ["setting", diagnostics.data.unpack.configured],
                  ["resolved", diagnostics.data.unpack.tool ?? "not found"],
                  ["version", diagnostics.data.unpack.version ?? "not reported"],
                ]}
              />
            </Card>

            <Card
              title="Fingerprint"
              subtitle="The Chromaprint binary called for untagged music"
            >
              {diagnostics.data.fingerprint === undefined ? (
                <span className="small muted">This server does not report the fingerprint tool.</span>
              ) : (
                <KeyValue items={fingerprintItems(diagnostics.data.fingerprint)} />
              )}
            </Card>

            <Card
              title="Metadata cache"
              subtitle="Provider payloads kept in the database so a lookup is not paid for twice"
            >
              {diagnostics.data.metadataCache === undefined ? (
                <span className="small muted">This server does not report the metadata cache.</span>
              ) : diagnostics.data.metadataCache.length === 0 ? (
                <span className="small muted">No provider payloads cached yet.</span>
              ) : (
                <Table label="Metadata payload cache">
                  <thead>
                    <tr>
                      <th>Provider</th>
                      <th>Payloads</th>
                      <th>Size</th>
                      <th>Expired</th>
                      <th>Newest</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diagnostics.data.metadataCache.map((row) => (
                      <tr key={row.provider}>
                        <td className="mono">{row.provider}</td>
                        <td>{row.entries}</td>
                        <td>{formatPayloadBytes(row.bytes)}</td>
                        <td>{row.expired}</td>
                        <td>{formatDate(row.newestFetchedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>

            <Card title="Totals" subtitle="What has been decided and what has happened">
              <KeyValue
                items={[
                  ["decisions", String(diagnostics.data.decisions.total)],
                  ["events", String(diagnostics.data.events.total)],
                  ["latest decision", formatDate(diagnostics.data.decisions.latestAt)],
                  ["latest event", formatDate(diagnostics.data.events.latestAt)],
                ]}
              />
            </Card>
          </div>

          <Card
            title="Migrations"
            subtitle="Every schema change this build ships, and whether this database has it"
            tight
          >
            <div className="small muted" style={{ marginBottom: 8 }}>
              The schema version above says how far the database has got. A pending change is
              applied the next time the server starts, and the server refuses to start if a
              version is missing from the build.
            </div>
            <Table label="Database migrations">
              <thead>
                <tr><th>Version</th><th>Name</th><th>State</th></tr>
              </thead>
              <tbody>
                {diagnostics.data.system.migrations.map((migration) => (
                  <tr key={migration.version}>
                    <td className="mono">{migration.version}</td>
                    <td>{migration.name}</td>
                    <td>
                      <Badge tone={migration.applied ? "valid" : "deferred"}>
                        {migration.applied ? "applied" : "pending"}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>

          <Card title="Decisions by outcome" subtitle="Across every media type">
            <div className="chip-row">
              {Object.entries(diagnostics.data.decisions.byOutcome).length === 0 ? (
                <span className="small muted">No decisions recorded.</span>
              ) : (
                Object.entries(diagnostics.data.decisions.byOutcome).map(([outcome, count]) => (
                  <span className="chip" key={outcome}>
                    {outcome} {count}
                  </span>
                ))
              )}
            </div>
          </Card>
        </>
      )}
    </Shell>
  );
}
