"use client";

import { CredentialPageLink, ServiceAddressInput } from "../../controls";
import { serviceName } from "../../../lib/services";
import { Badge, Button, Card, Field } from "../../ui";
import type { ServersTabModel } from "./provider-servers-state";

export function ServersTabFormCard({ model }: { model: ServersTabModel }) {
  const {
    addingOpen,
    baseUrlField,
    busy,
    canSave,
    changeKind,
    chosen,
    closeForm,
    editing,
    form,
    formOpen,
    kindLabel,
    kindOptions,
    nameInput,
    save,
    secretField,
    setAddingOpen,
    setForm,
  } = model;

  return (
      <Card
        title={editing === null ? "Add media server" : `Update ${editing.name}`}
        subtitle="Address and credential for one media server"
        actions={
          editing === null ? (
            <Button small onClick={addingOpen ? closeForm : () => setAddingOpen(true)} disabled={busy !== null}>
              {addingOpen ? "Cancel" : "Add media server"}
            </Button>
          ) : (
            <Badge tone={chosen?.available === true ? "ready" : "planned"}>
              {chosen === null ? "media server" : serviceName(chosen.id, chosen.label)}
            </Badge>
          )
        }
        collapsed={!formOpen}
      >
        {formOpen && (
          <form className="stack" onSubmit={(event) => void save(event)}>
            <Field
              label="Kind"
              hint="the server product; it cannot change after the instance is added"
            >
              <select
                className="select"
                value={form.kind}
                onChange={(event) => changeKind(event.target.value)}
                disabled={editing !== null || busy !== null}
              >
                {kindOptions.length === 0 && <option value="">no media server adapter</option>}
                {kindOptions.map((implementation) => (
                  <option key={implementation.id} value={implementation.id}>
                    {serviceName(implementation.id, implementation.label)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Name">
              <input
                ref={nameInput}
                className="input"
                type="text"
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </Field>
            <ServiceAddressInput
              label={baseUrlField?.label ?? "Base URL"}
              hint={baseUrlField?.help ?? "the address you open the server on"}
              ariaLabel={baseUrlField?.label ?? "Base URL"}
              schemeLabel="Base URL scheme"
              portLabel="Base URL port"
              pathLabel="Base URL path"
              value={form.baseUrl}
              onChange={(baseUrl) => setForm({ ...form, baseUrl })}
            />
            <Field
              label={secretField?.label ?? "Secret"}
              hint={
                form.id === ""
                  ? (secretField?.help ?? "the credential the server accepts")
                  : "Stored credential kept unless a new one is entered"
              }
            >
              <input
                className="input"
                type="password"
                placeholder={form.id === "" ? "paste the credential" : "•••••••• (set)"}
                value={form.apiKey}
                onChange={(event) => setForm({ ...form, apiKey: event.target.value })}
              />
            </Field>
            {chosen?.capabilities.playlists === true && (
              <Field
                label="Playlist owner (optional)"
                hint="media-server account id or name that owns Freebootarr playlists; blank uses the server administrator"
              >
                <input
                  className="input"
                  type="text"
                  placeholder="server administrator"
                  value={form.playlistUserId}
                  onChange={(event) => setForm({ ...form, playlistUserId: event.target.value })}
                />
              </Field>
            )}
            <CredentialPageLink
              kind={form.kind}
              baseUrl={form.baseUrl}
              label={form.kind === "" ? undefined : kindLabel(form.kind)}
            />
            <div className="stack" style={{ flexDirection: "row", gap: 8 }}>
              <Button type="submit" variant="primary" disabled={!canSave || busy !== null}>
                {form.id === "" ? "Add instance" : "Save changes"}
              </Button>
              {form.id !== "" && (
                <Button variant="ghost" onClick={closeForm} disabled={busy !== null}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        )}
      </Card>
  );
}
