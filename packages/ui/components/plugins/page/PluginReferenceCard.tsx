"use client";

import { Card, KeyValue, Table } from "../../ui";

const KINDS = [
  ["client", "Fetches downloads from a service Freebootarr does not support."],
  ["indexer", "Adds a tracker description; no code runs."],
  ["source", "Adds a feed or a place to discover releases."],
  ["metadata", "Looks up details such as artist, album or runtime."],
  ["rater", "Ranks quality for one media type."],
  ["scorer", "Adds one preference to the score."],
  ["validator", "Adds a reason to reject a release; never hides one."],
];

export function PluginReferenceCard() {
  return (
    <Card title="Plugin reference">
      <details>
        <summary className="small">Format, kinds and manifest example</summary>
        <div className="stack" style={{ marginTop: 10 }}>
          <h3 className="field-label">Plugin format</h3>
          <KeyValue
            items={[
              ["Plugin API", "1"],
              ["Manifest", "plugin.json (strict JSON)"],
              ["Permissions", "only those listed in the manifest"],
              ["Signing", "none — install only what you trust"],
            ]}
          />
          <div className="small muted">
            Reading plugin.json never runs the plugin. A misspelled field or capability is
            refused, so a typo cannot quietly change what it is allowed to do.
          </div>
          <h3 className="field-label">Plugin kinds</h3>
          <Table label="Plugin kinds">
            <thead>
              <tr><th>Kind</th><th>Contributes</th></tr>
            </thead>
            <tbody>
              {KINDS.map(([kind, description]) => (
                <tr key={kind}>
                  <td><span className="chip">{kind}</span></td>
                  <td className="small muted">{description}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          <h3 className="field-label">Manifest example</h3>
          <pre className="code">{`{
  "id": "org.example.edition-scorer",
  "name": "Edition scorer",
  "version": "1.0.0",
  "coreApi": 1,
  "entry": "main.js",
  "kinds": ["scorer"],
  "mediaTypes": ["movie", "music"],
  "components": ["preferred_edition"],
  "capabilities": {
    "network": [],
    "readPaths": [],
    "writePaths": [],
    "secrets": [],
    "events": ["decision.recorded"]
  }
}`}</pre>
          <div className="small faint">
            <span className="mono">coreApi</span> must be the plugin API this server
            supports — 1 for this build. A field or capability spelled differently is
            refused, so a typo cannot quietly change what the plugin may do.
          </div>
        </div>
      </details>
    </Card>
  );
}
