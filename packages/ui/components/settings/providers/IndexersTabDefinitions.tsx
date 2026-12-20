"use client";

import { Badge, Button, Card, Empty, ErrorNote, Table } from "../../ui";
import { idFromFile } from "./provider-indexers-model";
import type { IndexersTabModel } from "./provider-indexers-state";

export function IndexersTabDefinitionsCard({ model }: { model: IndexersTabModel }) {
  const {
    definitionProbeBusy,
    definitionProbeError,
    definitionProbes,
    definitionRemoveBusy,
    definitions,
    definitionsBusy,
    definitionsError,
    loadDefinitions,
    probeDefinition,
    removeDefinition,
  } = model;

  return (
      <Card
        title="Definitions"
        subtitle="Sites that need their own definition file"
        actions={
          <div className="chip-row">
            <Badge tone="neutral">files</Badge>
            <Button small onClick={() => void loadDefinitions()} disabled={definitionsBusy}>
              {definitionsBusy ? "loading…" : "Load definitions"}
            </Button>
          </div>
        }
      >
        <div className="small muted" style={{ lineHeight: 1.7 }}>
          A definition tells Freebootarr how to search one site. Nothing is read until you
          press Load definitions.
        </div>

        {definitionsError !== null ? <ErrorNote>{definitionsError}</ErrorNote> : null}
        {definitionProbeError !== null ? <ErrorNote>{definitionProbeError}</ErrorNote> : null}

        {definitions === null ? (
          <div className="small muted" style={{ marginTop: 8 }}>
            Nothing read yet. Choose “Load definitions” to see what is stored, including any
            file that no longer validates.
          </div>
        ) : (
          <>
            {definitions.definitions.length === 0 && definitions.broken.length === 0 ? (
              <Empty title="No definitions stored">
                Add one with <span className="mono">definitions add</span> in the terminal;
                this card reads, probes and removes them.
              </Empty>
            ) : null}

            {definitions.definitions.length > 0 ? (
              <Table label="Indexer definitions" style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th>Definition</th>
                    <th>Modes</th>
                    <th>Categories</th>
                    <th>Probe</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {definitions.definitions.map((definition) => {
                    const probe = definitionProbes[definition.id];
                    return (
                      <tr key={definition.id}>
                        <td>
                          <strong>{definition.name}</strong>
                          <div className="small faint mono">{definition.id}</div>
                          <div className="chip-row" style={{ marginTop: 4 }}>
                            <Badge tone="blue">{definition.protocol}</Badge>
                            <Badge tone="neutral">{definition.privacy}</Badge>
                          </div>
                          <div className="small faint" style={{ marginTop: 4 }}>
                            {definition.file}
                          </div>
                        </td>
                        <td>
                          {definition.modes.length === 0 ? (
                            <span className="small faint">none declared</span>
                          ) : (
                            <div className="chip-row">
                              {definition.modes.map((mode) => (
                                <span className="chip" key={mode}>{mode}</span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="small">
                          {definition.categories.length === 0
                            ? "no filtering"
                            : definition.categories.join(", ")}
                        </td>
                        <td>
                          {probe === undefined ? (
                            <span className="small faint">not probed</span>
                          ) : probe.ok ? (
                            <Badge tone="ready">ok</Badge>
                          ) : (
                            <div>
                              <Badge tone="rejected">{probe.kind ?? "refused"}</Badge>
                              <div className="small" style={{ marginTop: 4, color: "var(--red)" }}>
                                {probe.reason ?? "no reason reported"}
                              </div>
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="chip-row">
                            <Button
                              small
                              disabled={definitionProbeBusy !== null || definitionRemoveBusy !== null}
                              onClick={() => void probeDefinition(definition.id)}
                            >
                              {definitionProbeBusy === definition.id ? "probing…" : "Probe"}
                            </Button>
                            <Button
                              small
                              variant="danger"
                              disabled={definitionRemoveBusy !== null || definitionProbeBusy !== null}
                              onClick={() => void removeDefinition(definition.id)}
                            >
                              {definitionRemoveBusy === definition.id ? "removing…" : "Remove"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            ) : null}

            {definitions.broken.length > 0 ? (
              <>
                <div className="divider" />
                <div className="field-label" style={{ marginBottom: 6 }}>
                  Broken files ({definitions.broken.length})
                </div>
                <Table label="Broken site definitions">
                  <thead>
                    <tr>
                      <th>File</th>
                      <th>First error</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {definitions.broken.map((entry) => {
                      const first = entry.errors[0];
                      const id = idFromFile(entry.file);
                      return (
                        <tr key={entry.file} style={{ background: "var(--red-dim)" }}>
                          <td className="mono small">{entry.file}</td>
                          <td className="small" style={{ color: "var(--red)" }}>
                            {first === undefined
                              ? "does not validate"
                              : `${first.code} — ${first.field === "" ? first.message : `${first.field}: ${first.message}`}`}
                          </td>
                          <td>
                            <Button
                              small
                              variant="danger"
                              disabled={definitionRemoveBusy !== null || definitionProbeBusy !== null}
                              onClick={() => void removeDefinition(id)}
                            >
                              {definitionRemoveBusy === id ? "removing…" : "Remove"}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
                <div className="small faint" style={{ marginTop: 8 }}>
                  These files are on disk but not usable. Remove one to withdraw it.
                </div>
              </>
            ) : null}
          </>
        )}
      </Card>
  );
}
