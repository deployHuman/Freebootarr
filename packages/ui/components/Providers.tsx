"use client";

/**
 * A provider manager rendered from the implementation descriptors.
 *
 * The form is generated from `settings` and `secrets` specs the server publishes,
 * not written per tracker. That is the whole point of the plugin seam: adding a
 * Torznab-compatible site or a new client implementation must not require a
 * change here, only a descriptor. A hand-written form per implementation would
 * silently rot the moment an implementation gained a field.
 *
 * Secrets are write-only by design. The server returns a mask (`••••f9bc`) and
 * this component never asks for anything else — an unchanged secret field is
 * omitted from the payload rather than sent back as the mask, because sending
 * the mask would store the mask.
 */

import { useEffect, useRef, useState, type SubmitEvent, type ReactNode } from "react";
import { api, apiJson, errorText } from "../lib/api";
import { invalidateApi, useApi } from "../lib/useApi";
import { serviceName } from "../lib/services";
import {
  buildProviderPayload,
  initialSettings,
  missingRequired,
  ProviderFields,
  slugOf,
  TypePicker,
  type ProviderDraft,
} from "./controls";
import { Badge, Button, Card, Empty, ErrorNote, Field, Loading, Table } from "./ui";
import type {
  ProviderImplementation,
  ProviderImplementationsResponse,
  ProviderKind,
  ProviderTestResult,
  ProviderView,
  ProvidersResponse,
} from "../lib/types";

interface ProviderEdit {
  readonly provider: ProviderView;
  readonly initialValues: Readonly<Record<string, string>>;
  readonly draft: ProviderDraft;
}

function editValues(implementation: ProviderImplementation, provider: ProviderView): Record<string, string> {
  const values = initialSettings(implementation);
  for (const spec of implementation.settings) {
    const value = provider.settings[spec.field];
    if (Array.isArray(value)) values[spec.field] = value.join(", ");
    else if (typeof value === "string" || typeof value === "number") values[spec.field] = String(value);
  }
  return values;
}

function editPatch(
  edit: ProviderEdit,
  implementation: ProviderImplementation,
  current: ProviderView,
): Record<string, unknown> {
  const { draft, initialValues } = edit;
  const secrets = Object.fromEntries(
    Object.entries(draft.secrets).filter(([, secret]) => secret.trim() !== ""),
  );
  const parsed = buildProviderPayload(implementation, { ...draft, secrets });
  const patch: Record<string, unknown> = {};
  if (draft.name.trim() !== edit.provider.name) patch.name = draft.name.trim();
  if (parsed.secrets !== undefined) patch.secrets = parsed.secrets;

  const touched = implementation.settings.filter(({ field }) =>
    (draft.values[field] ?? "") !== (initialValues[field] ?? ""),
  );
  if (touched.length > 0) {
    // PATCH replaces the entire settings object. Preserve untouched values
    // exactly, including list entries that cannot round-trip through CSV text.
    const settings = { ...current.settings };
    const values = parsed.settings as Record<string, unknown>;
    for (const { field } of touched) {
      if (values[field] === undefined) delete settings[field];
      else settings[field] = values[field];
    }
    patch.settings = settings;
  }
  return patch;
}

/** What the form will ask for once this type is chosen, in two or three words. */
function credentialNote(impl: ProviderImplementation): string {
  const fields = new Set(impl.secrets.map((spec) => spec.field));
  if (fields.has("apiKey")) return "API key";
  if (fields.has("password")) return fields.has("twoFactor") ? "Login + 2FA" : "Login";
  return "No credential";
}

export function Providers({
  kind,
  inSetup = false,
  rowDetail,
  headerActions,
}: {
  kind: ProviderKind;
  inSetup?: boolean;
  /** Extra per-row content (a capability report, for a site); adds one column when given. */
  rowDetail?: (provider: ProviderView) => ReactNode;
  /** Extra controls in the configured-rows card header. */
  headerActions?: ReactNode;
}) {
  const implementations = useApi<ProviderImplementationsResponse>("/api/providers/implementations");
  const providers = useApi<ProvidersResponse>(`/api/providers?kind=${kind}`);

  const [implId, setImplId] = useState<string>("");
  // The create form is a row, not a wall: it opens from a button and leaves the
  // configured rows unobstructed until someone adds one. Setup opens it for the
  // first row; once one exists, adding another folds away behind the header.
  const [addingOpen, setAddingOpen] = useState(false);
  const [adding, setAdding] = useState<ProviderDraft>({ id: "", name: "", values: {}, secrets: {} });
  const [editing, setEditing] = useState<ProviderEdit | null>(null);
  const [secretInputs, setSecretInputs] = useState(0);
  const nameInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<{ id: string; result: ProviderTestResult } | null>(null);

  const candidates = (implementations.data?.implementations ?? []).filter(
    (impl) => impl.kind === kind,
  );
  // A type this build cannot build is not a choice. It used to sit in the menu
  // disabled and suffixed "(unavailable)", which turned 20 usable types into a
  // 216-row wall where nineteen of every twenty entries were dead.
  const usable = candidates.filter((impl) => impl.available);
  const editingId = editing?.provider.id;
  const chosen = candidates.find((impl) => impl.id === (editing?.provider.implementation ?? implId)) ?? null;
  const draft = editing?.draft ?? adding;
  const rows = providers.data?.providers ?? [];
  const patch = editing !== null && chosen !== null
    ? editPatch(editing, chosen, rows.find((provider) => provider.id === editingId) ?? editing.provider)
    : null;
  const missing =
    chosen === null ? [] : missingRequired(chosen, draft, { requireSecrets: editing === null });
  const needed = [
    ...(editing === null && implId === "" ? ["a type"] : []),
    ...(draft.name.trim() === "" ? ["a name"] : []),
    ...missing,
  ];
  const canSubmit = busy === null && chosen !== null && needed.length === 0 &&
    (editing === null || (patch !== null && Object.keys(patch).length > 0));
  const providerLabel = kind === "site" ? "site" : "download client";
  const article = kind === "site" ? "a" : "a";
  const addTitle = inSetup
    ? providers.data === null
      ? `Add ${article} ${providerLabel}`
      : rows.length === 0
        ? `Add your first ${providerLabel}`
        : `Add another ${providerLabel}`
    : `Add ${article} ${providerLabel}`;
  const openAddLabel = kind === "site" ? "Add site" : "Add client";
  /** The wizard opens the form for the first row; a configured row is the state. */
  const firstSetupRow = inSetup && rows.length === 0;
  const formOpen = addingOpen || editing !== null || firstSetupRow;
  const showList = !inSetup || rows.length > 0;

  useEffect(() => {
    if (editingId !== undefined) nameInput.current?.focus();
  }, [editingId]);

  function reload(): void {
    invalidateApi("/api/providers", "/api/sites", "/api/setup");
  }

  function pick(next: string): void {
    setImplId(next);
    const impl = candidates.find((candidate) => candidate.id === next) ?? null;
    setAdding((current) => ({
      ...current,
      // A chosen type already has a name. Filling it saves typing; an emptied
      // name is never re-filled behind the operator's back.
      name:
        current.name.trim().length > 0 || impl === null
          ? current.name
          : serviceName(impl.id, impl.label),
      values: initialSettings(impl),
      secrets: {},
    }));
    setError(null);
  }

  function changeDraft(changes: Partial<ProviderDraft>): void {
    if (editing === null) {
      setAdding((current) => ({ ...current, ...changes }));
    } else {
      setEditing((current) => current === null
        ? current
        : { ...current, draft: { ...current.draft, ...changes } });
    }
  }

  function beginEdit(provider: ProviderView, implementation: ProviderImplementation): void {
    const values = editValues(implementation, provider);
    setEditing({
      provider,
      initialValues: values,
      draft: { id: provider.id, name: provider.name, values, secrets: {} },
    });
    // The create fields unmount. Do not keep a credential now absent from them.
    setAdding((current) => ({ ...current, secrets: {} }));
    setError(null);
  }

  function cancelEdit(): void {
    setEditing(null);
    setError(null);
  }

  function closeAdd(): void {
    setAddingOpen(false);
    setAdding({ id: "", name: "", values: {}, secrets: {} });
    setImplId("");
    setError(null);
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit || chosen === null) return;
    setError(null);
    setBusy(editing === null ? "create" : "save");
    try {
      if (editing === null) {
        await apiJson("/api/providers", "POST", buildProviderPayload(chosen, draft));
        setAdding((current) => ({ ...current, name: "", id: "", secrets: {} }));
        setSecretInputs((current) => current + 1);
        setAddingOpen(false);
      } else {
        await apiJson(`/api/providers/${encodeURIComponent(editing.provider.id)}`, "PATCH", patch);
        setTested((current) => current?.id === editing.provider.id ? null : current);
        setEditing(null);
      }
      reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function act(provider: ProviderView, action: "enable" | "disable" | "test" | "archive"): Promise<void> {
    setBusy(`${action}:${provider.id}`);
    setError(null);
    try {
      if (action === "archive") {
        await api(`/api/providers/${encodeURIComponent(provider.id)}`, { method: "DELETE" });
      } else if (action === "test") {
        const response = await apiJson<{ result: ProviderTestResult }>(
          `/api/providers/${encodeURIComponent(provider.id)}/test`,
          "POST",
          {},
        );
        setTested({ id: provider.id, result: response.result });
      } else {
        await apiJson(`/api/providers/${encodeURIComponent(provider.id)}/${action}`, "POST", {});
      }
      reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {showList ? (
        <Card
          title={kind === "site" ? "Your sites" : "Configured clients"}
          subtitle={inSetup ? undefined : "Each row is a stored instance, not a definition"}
          actions={headerActions}
        >
          {providers.loading && rows.length === 0 ? <Loading label="loading providers" /> : null}
          {providers.error !== null ? <ErrorNote>{providers.error}</ErrorNote> : null}
          {!providers.loading && rows.length === 0 ? (
            <Empty title={inSetup ? `No ${providerLabel}s yet` : "None configured"}>
              {inSetup ? undefined : `${addTitle} below. Its adapter is chosen from the implementation registry, so a new implementation appears here without a change to this page.`}
            </Empty>
          ) : null}
          {rows.length > 0 ? (
            <Table label={kind === "site" ? "Your sites" : "Configured clients"}>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Implementation</th>
                  <th>State</th>
                  <th>Secret</th>
                  {rowDetail !== undefined && <th>Capabilities</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((provider) => {
                  const implementation = candidates.find((candidate) => candidate.id === provider.implementation);
                  return (
                    <tr key={provider.id}>
                      <td>
                        <strong>{provider.name}</strong>
                        <div className="small faint">{provider.id}</div>
                      </td>
                      <td className="small">{serviceName(provider.implementation)}</td>
                      <td>
                        <Badge tone={provider.enabled ? "ready" : "planned"}>
                          {provider.enabled ? "enabled" : "disabled"}
                        </Badge>
                        {provider.available ? null : (
                          <div className="small faint">{provider.unavailableReason ?? "unavailable"}</div>
                        )}
                      </td>
                      <td className="small">{provider.hasSecrets ? "stored" : "none"}</td>
                      {rowDetail !== undefined && <td>{rowDetail(provider)}</td>}
                      <td>
                        <div className="chip-row">
                          <Button
                            onClick={() => { if (implementation !== undefined) beginEdit(provider, implementation); }}
                            disabled={busy !== null || implementation === undefined || provider.archived ||
                              editingId === provider.id}
                            title={`Edit ${provider.name}`}
                          >
                            Edit
                          </Button>
                          <Button
                            onClick={() => void act(provider, "test")}
                            disabled={busy !== null}
                          >
                            {busy === `test:${provider.id}` ? "testing…" : "Test"}
                          </Button>
                          <Button
                            onClick={() => void act(provider, provider.enabled ? "disable" : "enable")}
                            disabled={busy !== null}
                          >
                            {provider.enabled ? "Disable" : "Enable"}
                          </Button>
                          <Button onClick={() => void act(provider, "archive")} disabled={busy !== null}>
                            Remove
                          </Button>
                        </div>
                        {tested?.id === provider.id ? (
                          <div className="small" style={{ marginTop: 6 }}>
                            {tested.result.ok ? (
                              <Badge tone="ready">connection ok</Badge>
                            ) : (
                              <Badge tone="rejected">{tested.result.message ?? "connection failed"}</Badge>
                            )}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          ) : null}
        </Card>
      ) : providers.error !== null ? (
        <ErrorNote>{providers.error}</ErrorNote>
      ) : null}

      <Card
        title={editing === null ? addTitle : `Edit ${editing.provider.name}`}
        subtitle={
          editing !== null
            ? chosen === null ? undefined : serviceName(chosen.id, chosen.label)
            : firstSetupRow ? "One is enough to start." : undefined
        }
        actions={
          editing !== null ? (
            chosen === null || inSetup ? undefined : (
              <Badge tone={chosen.available ? "ready" : "planned"}>
                {chosen.available ? "available" : chosen.unavailableReason ?? "unavailable"}
              </Badge>
            )
          ) : inSetup ? (
            rows.length > 0 ? (
              <Button small onClick={addingOpen ? closeAdd : () => setAddingOpen(true)}>
                {addingOpen ? "Cancel" : openAddLabel}
              </Button>
            ) : undefined
          ) : (
            <Button small onClick={addingOpen ? closeAdd : () => setAddingOpen(true)}>
              {addingOpen ? "Cancel" : openAddLabel}
            </Button>
          )
        }
        collapsed={!formOpen}
      >
        {formOpen ? (
          <form onSubmit={(event) => void submit(event)}>
            <fieldset disabled={busy !== null} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              <div className="toolbar">
                {editing === null && (
                  <TypePicker
                    label={inSetup ? (kind === "site" ? "Site" : "Client type") : "Implementation"}
                    placeholder={inSetup ? "Type a name, e.g. Blutopia" : "type a name…"}
                    value={implId}
                    onChange={pick}
                    choices={usable.map((impl) => ({
                      id: impl.id,
                      name: serviceName(impl.id, impl.label),
                      note: credentialNote(impl),
                    }))}
                  />
                )}
                <Field label="Name">
                  <input
                    ref={nameInput}
                    className="input"
                    type="text"
                    value={draft.name}
                    onChange={(event) => changeDraft({ name: event.target.value })}
                    placeholder={inSetup ? `My ${providerLabel}` : "My tracker"}
                  />
                </Field>
                {editing === null && !inSetup && (
                  <Field label="Id (optional)">
                    <input
                      className="input"
                      type="text"
                      value={draft.id}
                      onChange={(event) => changeDraft({ id: event.target.value })}
                      placeholder={slugOf(draft.name) || "my-tracker"}
                    />
                  </Field>
                )}
              </div>


              {chosen === null ? (inSetup ? null : (
                <div className="small faint" style={{ marginTop: 10 }}>
                  Choose an implementation to see the fields it needs.
                </div>
              )) : (
                <ProviderFields
                  key={editingId === undefined
                    ? `create:${chosen.id}:${secretInputs}`
                    : `edit:${editingId}`}
                  implementation={chosen}
                  values={draft.values}
                  secrets={draft.secrets}
                  onSetting={(field, value) => changeDraft({ values: { ...draft.values, [field]: value } })}
                  onSecret={(field, value) => changeDraft({ secrets: { ...draft.secrets, [field]: value } })}
                  uncontrolledSecrets
                  requiredOnly={inSetup && kind === "site" && editing === null}
                />
              )}
            </fieldset>

            {editing !== null && (chosen?.secrets.length ?? 0) > 0 && (
              <p className="field-hint">Leave a credential blank to keep the stored value.</p>
            )}

            {error !== null ? <ErrorNote>{error}</ErrorNote> : null}

            <div className="toolbar" style={{ marginTop: 12 }}>
              {needed.length > 0 ? (
                <span className="small faint">Still needed: {needed.join(", ")}.</span>
              ) : null}
              <div className="spacer" />
              {editing !== null && <Button onClick={cancelEdit} disabled={busy !== null}>Cancel</Button>}
              <Button
                type="submit"
                variant="primary"
                disabled={!canSubmit}
              >
                {editing === null ? (busy === "create" ? "Adding…" : "Add") : (busy === "save" ? "Saving…" : "Save")}
              </Button>
            </div>
          </form>
        ) : null}
      </Card>
    </>
  );
}
