"use client";

/**
 * Importing one running *arr's settings.
 *
 * The panel is the wizard's face on `POST /api/setup/import/arr`: the same
 * route the CLI uses. A preview is a request with `dryRun: true`; the apply
 * sends the plan's confirmed roots and only the secrets the preview asked for.
 * The key lives in this component's state and is never written to storage.
 */

import { useEffect, useRef, useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import {
  SERVICE_ADDRESS_URL,
  serviceAddressValueOf,
  serviceAddressWire,
  type ServiceAddressValue,
} from "../../lib/serviceAddress";
import { invalidateApi } from "../../lib/useApi";
import { ServiceAddressField } from "../controls/ServiceAddressField";
import type {
  ArrImportAnswer,
  ArrImportIncludeKey,
  ArrImportKind,
  ArrImportNeed,
} from "../../lib/types";
import { Button, ErrorNote } from "../ui";

const INCLUDE_LABELS: Readonly<Record<ArrImportIncludeKey, string>> = {
  roots: "Library roots",
  mediaTypes: "Media types",
  clients: "Download clients",
  indexers: "Indexers",
};

const INCLUDES = Object.keys(INCLUDE_LABELS) as ArrImportIncludeKey[];

function allIncluded(): Record<ArrImportIncludeKey, boolean> {
  return Object.fromEntries(INCLUDES.map((key) => [key, true])) as Record<
    ArrImportIncludeKey,
    boolean
  >;
}

function actionText(action: string): string {
  switch (action) {
    case "create":
      return "will be created";
    case "create-disabled":
      return "will be created disabled until its credential is added";
    case "already":
      return "already here";
    case "skip":
      return "will be skipped";
    case "set":
      return "will be set";
    case "keep":
      return "already holds this value";
    case "conflict":
      return "differs from this server's value";
    default:
      return action;
  }
}

function needInput(
  need: ArrImportNeed,
  secrets: Record<string, Record<string, string>>,
  onChange: (itemKey: string, field: string, value: string) => void,
) {
  if (need.itemKey === null || need.field === null) return null;
  const value = secrets[need.itemKey]?.[need.field] ?? "";
  return (
    <div key={`${need.itemKey}:${need.field}`} className="field">
      <label className="field-label" htmlFor={`${need.itemKey}-${need.field}`}>
        {need.what}
      </label>
      <input
        id={`${need.itemKey}-${need.field}`}
        className="input"
        type="password"
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(need.itemKey as string, need.field as string, event.target.value)}
      />
    </div>
  );
}

export interface ArrImportPanelProps {
  readonly kind: ArrImportKind;
  readonly label: string;
  readonly initialAddress: string;
  readonly onClose: () => void;
  readonly onApplied?: (() => void) | undefined;
}

export function ArrImportPanel({
  kind,
  label,
  initialAddress,
  onClose,
  onApplied,
}: ArrImportPanelProps) {
  const [addressValue, setAddressValue] = useState(() =>
    serviceAddressValueOf(initialAddress, SERVICE_ADDRESS_URL),
  );
  const [sourceKey, setSourceKey] = useState("");
  const [include, setInclude] = useState(allIncluded);
  const [answer, setAnswer] = useState<ArrImportAnswer | null>(null);
  const [rootValues, setRootValues] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const section = useRef<HTMLElement | null>(null);

  // The panel answers a click made somewhere else on the card — a scan row or a
  // picked manager — so it brings itself into view rather than growing out of
  // sight and leaving the click looking like it did nothing.
  useEffect(() => {
    section.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const address = serviceAddressWire(addressValue);

  function body(dryRun: boolean): Record<string, unknown> {
    return {
      kind,
      baseUrl: address.trim(),
      ...(sourceKey.trim().length === 0 ? {} : { apiKey: sourceKey.trim() }),
      dryRun,
      include,
      rootChoices: rootValues,
      secrets,
    };
  }

  function invalidate(): void {
    setAnswer(null);
    setError(null);
  }

  async function preview(): Promise<void> {
    setBusy("preview");
    setError(null);
    setAnswer(null);
    try {
      const next = await apiJson<ArrImportAnswer>("/api/setup/import/arr", "POST", body(true));
      setAnswer(next);
      setRootValues(
        Object.fromEntries(next.plan.roots.map((root) => [root.key, root.to])),
      );
      setSecrets({});
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  async function apply(): Promise<void> {
    setBusy("apply");
    setError(null);
    try {
      const next = await apiJson<ArrImportAnswer>("/api/setup/import/arr", "POST", body(false));
      setAnswer(next);
      invalidateApi("/api/providers", "/api/settings", "/api/media", "/api/setup");
      onApplied?.();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  const applied = answer?.result !== null && answer?.result !== undefined;
  const secretNeeds = answer?.plan.needs.filter((need) => need.kind === "secret") ?? [];

  return (
    <section
      ref={section}
      className="setup-arr-import"
      aria-label={`Import settings from ${label}`}
      style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--line, #ddd)" }}
    >
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <strong>Import settings from {label}</strong>
        <Button small variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>

      <p className="small muted" style={{ marginTop: 6 }}>
        The old app answers as this server can reach it. Leave the key blank when it answers
        without a sign-in; otherwise paste the key from its own Settings → General page.
      </p>

      <ServiceAddressField
        label="Address"
        ariaLabel={`${label} import address`}
        schemeLabel={`${label} import address scheme`}
        portLabel={`${label} import address port`}
        pathLabel={`${label} import address path`}
        hint="an address or a local name, as this server can reach it"
        value={addressValue}
        mode={SERVICE_ADDRESS_URL}
        allowEmpty
        onChange={(next: ServiceAddressValue) => {
          setAddressValue(next);
          invalidate();
        }}
      />
      <div className="field">
        <label className="field-label" htmlFor={`${kind}-import-key`}>
          API key
        </label>
        <input
          id={`${kind}-import-key`}
          className="input"
          type="password"
          autoComplete="off"
          value={sourceKey}
          onChange={(event) => {
            setSourceKey(event.target.value);
            invalidate();
          }}
          placeholder="leave blank to try the app's own key"
        />
        <span className="field-hint">
          from the app&rsquo;s own Settings → General page
        </span>
      </div>

      <div className="toolbar" style={{ marginTop: 8, flexWrap: "wrap" }}>
        {INCLUDES.map((key) => (
          <label key={key} className="small" style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={include[key]}
              onChange={(event) => {
                setInclude((current) => ({ ...current, [key]: event.target.checked }));
                invalidate();
              }}
            />
            {INCLUDE_LABELS[key]}
          </label>
        ))}
      </div>

      <div className="row" style={{ marginTop: 10 }}>
        <Button small onClick={() => void preview()} disabled={busy !== null || address.trim().length === 0}>
          {busy === "preview" ? "Reading…" : "Preview import"}
        </Button>
        {answer !== null && !applied && (
          <Button small variant="primary" onClick={() => void apply()} disabled={busy !== null}>
            {busy === "apply" ? "Importing…" : "Apply import"}
          </Button>
        )}
      </div>

      {error !== null && <ErrorNote>{error}</ErrorNote>}

      {answer !== null && (
        <div style={{ marginTop: 10 }}>
          <p className="small">
            {answer.app.appName} {answer.app.version}
            {answer.app.instanceName.length > 0 ? ` (${answer.app.instanceName})` : ""} at{" "}
            {answer.app.address} · key {answer.app.keySource === "initialize" ? "read from the app" : "pasted"}
          </p>

          {answer.plan.roots.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <div className="small faint">Library roots</div>
              {answer.plan.roots.map((root) => (
                <div key={root.key} className="small" style={{ marginTop: 4 }}>
                  <code>{root.from}</code> becomes{" "}
                  <input
                    type="text"
                    value={rootValues[root.key] ?? ""}
                    placeholder="choose a folder here"
                    onChange={(event) =>
                      setRootValues((current) => ({ ...current, [root.key]: event.target.value }))
                    }
                    style={{ minWidth: 220 }}
                  />{" "}
                  <span className="faint">{actionText(root.action)}</span>
                </div>
              ))}
            </div>
          )}

          {answer.plan.mediaTypes.length > 0 && (
            <p className="small" style={{ marginTop: 8 }}>
              {answer.plan.mediaTypes
                .map((media) => `${media.mediaType} ${media.action === "set" ? "will be enabled" : "is already on"}`)
                .join("; ")}
            </p>
          )}

          {answer.plan.clients.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <div className="small faint">Download clients</div>
              {answer.plan.clients.map((client) => (
                <div key={client.key} className="small" style={{ marginTop: 4 }}>
                  <strong>{client.name}</strong> — {actionText(client.action)}
                  {client.reason !== null && <span className="faint"> ({client.reason})</span>}
                </div>
              ))}
            </div>
          )}

          {answer.plan.indexers.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <div className="small faint">Indexers</div>
              {answer.plan.indexers.map((indexer) => (
                <div key={indexer.key} className="small" style={{ marginTop: 4 }}>
                  <strong>{indexer.name}</strong> — {actionText(indexer.action)}
                  {indexer.viaProwlarr && <span className="faint"> (via Prowlarr)</span>}
                  {indexer.definitionId !== null && (
                    <span className="faint"> (direct site login)</span>
                  )}
                  {indexer.settings !== undefined && (
                    <span className="faint"> (built-in site)</span>
                  )}
                  {indexer.reason !== null && <span className="faint"> ({indexer.reason})</span>}
                </div>
              ))}
            </div>
          )}

          {secretNeeds.length > 0 && !applied && (
            <div style={{ marginTop: 10 }}>
              <div className="small faint">Needs your input</div>
              {secretNeeds.map((need) =>
                needInput(need, secrets, (itemKey, field, value) =>
                  setSecrets((current) => ({
                    ...current,
                    [itemKey]: { ...(current[itemKey] ?? {}), [field]: value },
                  })),
                ),
              )}
            </div>
          )}

          {answer.plan.skipped.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div className="small faint">Not imported</div>
              <ul className="small" style={{ margin: "4px 0 0 18px" }}>
                {answer.plan.skipped.map((entry, index) => (
                  <li key={`${entry.what}:${index}`}>
                    {entry.what} — {entry.why}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {answer.plan.warnings.length > 0 && (
            <ul className="small faint" style={{ margin: "8px 0 0 18px" }}>
              {answer.plan.warnings.map((warning, index) => (
                <li key={`${warning.code}:${index}`}>{warning.message}</li>
              ))}
            </ul>
          )}

          {answer.result !== null && (
            <div style={{ marginTop: 10 }}>
              <p className="small" role="status">
                Imported: {answer.result.counts.created} created, {answer.result.counts.already} already here,{" "}
                {answer.result.counts.set} set, {answer.result.counts.skipped} skipped,{" "}
                {answer.result.counts.failed} failed.
              </p>
              <ul className="small" style={{ margin: "4px 0 0 18px" }}>
                {answer.result.items.map((item) => (
                  <li key={item.key}>
                    {item.name}: {item.result} — {item.detail}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
