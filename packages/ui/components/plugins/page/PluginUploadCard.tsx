"use client";

import { formatShortBytes } from "../../../lib/bytes";
import { Badge, Button, Card, ErrorNote, Table } from "../../ui";
import { AnalysisBody } from "./PluginAnalysisViews";
import { GATE_NOTE, riskTone } from "./pluginModel";
import { usePluginUpload } from "./usePluginUpload";

export function PluginUploadCard({ onUploaded }: { onUploaded: () => void }) {
  const { picked, pickError, uploading, uploadResult, uploadError, pickFiles, upload, clear } =
    usePluginUpload(onUploaded);

  return (
    <Card
      id="plugin-upload"
      title="Upload a plugin"
      subtitle="A folder with plugin.json inside"
    >
      <div className="small muted" style={{ marginBottom: 10 }}>
        Choose the plugin folder. Everything in it is checked and stored{" "}
        <strong>switched off</strong>; nothing runs during the upload. Read the
        findings, then activate it when you are satisfied. Plugins are not
        signed; install only what you trust.
      </div>

      <input
        aria-label="Plugin folder"
        className="input"
        type="file"
        multiple
        onChange={(event) => void pickFiles(event)}
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
      />

      {pickError !== null && <ErrorNote>{pickError}</ErrorNote>}

      {picked.length > 0 && (
        <>
          <div className="divider" />
          <Table label="Selected plugin files">
            <thead>
              <tr><th>File</th><th>Size</th></tr>
            </thead>
            <tbody>
              {picked.map((file) => (
                <tr key={file.path}>
                  <td className="mono small">{file.path}</td>
                  <td className="small muted">{formatShortBytes(file.size)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="small muted" style={{ marginTop: 8 }}>
            {picked.length} file{picked.length === 1 ? "" : "s"} ·{" "}
            {formatShortBytes(picked.reduce((total, file) => total + file.size, 0))} total
          </div>
          <div className="chip-row" style={{ marginTop: 10 }}>
            <Button variant="primary" onClick={() => void upload()} disabled={uploading}>
              {uploading ? "Uploading…" : "Upload bundle"}
            </Button>
            <Button variant="ghost" onClick={clear} disabled={uploading}>
              Clear
            </Button>
          </div>
        </>
      )}

      {uploadError !== null && <ErrorNote>{uploadError}</ErrorNote>}

      {uploadResult !== null && (
        <>
          <div className="divider" />
          <div className="chip-row" style={{ marginBottom: 8 }}>
            <Badge tone={uploadResult.plugin.enabled ? "valid" : "neutral"}>
              {uploadResult.plugin.enabled ? "active" : "inactive"}
            </Badge>
            <Badge tone={riskTone(uploadResult.analysis.risk)}>
              risk {uploadResult.analysis.risk}
            </Badge>
            {uploadResult.analysis.blocking && <Badge tone="invalid">blocking</Badge>}
            <span className="mono small">{uploadResult.plugin.id}</span>
          </div>
          <AnalysisBody analysis={uploadResult.analysis} grants={null} />
        </>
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
