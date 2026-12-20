"use client";

import { Badge, Button, Card, Empty, ErrorNote, Field, Table } from "../../ui";
import type { ServersTabModel } from "./provider-servers-state";

export function ServersTabSearchCard({ model }: { model: ServersTabModel }) {
  const {
    busy,
    refreshLibrary,
    search,
    searchError,
    searchItems,
    searchTerm,
    searchableInstances,
    selected,
    selectedImplementation,
    setSearchInstance,
    setSearchTerm,
    target,
    test,
  } = model;

  return (
        <Card title="Search a media server">
          <form className="stack" onSubmit={(event) => void search(event)}>
            <Field label="Library search" hint="an actor, a film, a show or a track">
              <select
                className="select"
                value={target}
                onChange={(event) => setSearchInstance(event.target.value)}
              >
                {searchableInstances.length === 0 && (
                  <option value="">no searchable media server</option>
                )}
                {searchableInstances.map((instance) => (
                  <option key={instance.id} value={instance.id}>
                    {instance.name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="stack" style={{ flexDirection: "row", gap: 8 }}>
              <input
                className="input"
                type="search"
                placeholder="film, show or track"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
              />
              <Button type="submit" disabled={target === "" || searchTerm.trim() === "" || busy !== null}>
                Search
              </Button>
            </div>
            {selected !== undefined && (
              <div className="stack" style={{ flexDirection: "row", gap: 8 }}>
                <Button small onClick={() => void test(selected)} disabled={busy !== null}>
                  {busy === `test:${selected.id}` ? "Testing…" : "Test connection"}
                </Button>
                {selectedImplementation?.capabilities.refresh === true && (
                  <Button
                    small
                    onClick={() => void refreshLibrary(selected)}
                    disabled={busy !== null}
                  >
                    Refresh library
                  </Button>
                )}
              </div>
            )}
          </form>

          {searchError !== null && <ErrorNote>{searchError}</ErrorNote>}
          {searchItems !== null && searchItems.length === 0 && (
            <Empty title="Nothing matched">The server answered, but it holds no such item.</Empty>
          )}
          {searchItems !== null && searchItems.length > 0 && (
            <Table label="Media search results">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Year</th>
                  <th>Provider ids</th>
                </tr>
              </thead>
              <tbody>
                {searchItems.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div>{item.name}</div>
                      <div className="mono small faint">{item.path ?? item.id}</div>
                    </td>
                    <td>
                      <Badge tone="neutral">{item.type}</Badge>
                    </td>
                    <td className="num">{item.productionYear ?? "—"}</td>
                    <td className="mono small">
                      {Object.entries(item.providerIds)
                        .map(([key, value]) => `${key}:${value}`)
                        .join(" · ") || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
  );
}
