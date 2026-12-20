"use client";

/**
 * Turning a confirmed scan hit into a stored row.
 *
 * The wizard has already found the service and knows its address, so the panel
 * asks only for what the scan cannot know: the credential. A download client is
 * stored through `POST /api/providers`; a media server through
 * `POST /api/integrations`, with the kind and fields its descriptor declares.
 * Either way the same panel then calls the row's `test` route and says plainly
 * whether it answered — a row that exists is not the same thing as a row that
 * works.
 */

import { useRef, useState, type SubmitEvent } from "react";
import { apiJson, errorText } from "../../lib/api";
import { invalidateApi } from "../../lib/useApi";
import type {
  MediaServerImplementation,
  MediaType,
  ProviderImplementation,
  ProviderTestResult,
} from "../../lib/types";
import {
  buildProviderPayload,
  CredentialPageLink,
  initialSettings,
  ProviderFields,
  uniqueProviderId,
} from "../controls";
import { Button, ErrorNote, Field } from "../ui";
import { serviceName } from "../../lib/services";
import { LibraryConnect } from "./LibraryConnect";

/** The part of a scan candidate this panel needs, and nothing more. */
export interface DiscoveredTarget {
  host: string;
  port: number;
  app: string;
  label: string;
  /**
   * The full origin a person typed, when it carried a scheme or a path. A scan
   * candidate has none: its host and port are already the origin.
   */
  baseUrl?: string;
}

export interface DiscoveredAddress {
  readonly host: string;
  readonly port: number;
  /** The full origin, keeping any scheme and path prefix the person typed. */
  readonly baseUrl: string;
}

/**
 * Read a typed address: `host:port`, `host`, or a full URL.
 *
 * A bare host takes its conventional port — 80 for `http`, 443 for `https` —
 * rather than being rejected for the port it did not say. A full URL keeps its
 * scheme and path prefix, so `https://host/media` is not rewritten to
 * `http://host:443`. Anything unparseable is `null`: an action that guesses a
 * bad address is worse than one that waits for a better one.
 */
export function parseDiscoveredAddress(value: string): DiscoveredAddress | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname.length === 0) return null;
  const port = url.port.length > 0 ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return { host: url.hostname, port, baseUrl: `${url.origin}${path}` };
}

interface Outcome {
  readonly ok: boolean;
  readonly text: string;
}

function baseUrlOf(target: DiscoveredTarget): string {
  return target.baseUrl ?? `http://${target.host}:${target.port}`;
}

/** What the panel calls the service it is about to store. */
function addressOf(target: DiscoveredTarget): string {
  return target.baseUrl ?? `${target.host}:${target.port}`;
}

/** Two sentences, because "added" and "answers" are two different facts. */
function outcomeText(name: string, ok: boolean, detail: string | null): string {
  if (ok) return `${name} was added and answers.`;
  if (detail === null || detail.length === 0) {
    return `${name} was added, but it does not answer yet.`;
  }
  return `${name} was added, but it does not answer yet: ${detail}`;
}

function OutcomeLine({
  outcome,
  error,
}: {
  outcome: Outcome | null;
  error: string | null;
}) {
  return (
    <div aria-live="polite">
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {outcome !== null && (
        <div
          className="small"
          style={{ marginTop: 8, color: outcome.ok ? "var(--green)" : "var(--amber)" }}
        >
          {outcome.text}
        </div>
      )}
    </div>
  );
}

export interface AddDiscoveredClientProps {
  target: DiscoveredTarget;
  implementation: ProviderImplementation;
  /** Every id the registry already holds, so this row does not collide. */
  takenIds: readonly string[];
  onClose: () => void;
}

export function AddDiscoveredClient({
  target,
  implementation,
  takenIds,
  onClose,
}: AddDiscoveredClientProps) {
  const label = serviceName(target.app, target.label);
  const [name, setName] = useState(label);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const start = initialSettings(implementation);
    if (implementation.settings.some((spec) => spec.field === "baseUrl")) {
      start["baseUrl"] = baseUrlOf(target);
    }
    return start;
  });
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  async function add(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const addedName = name.trim();
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const id = uniqueProviderId(implementation.id, target.host, target.port, takenIds);
      const created = await apiJson<{ provider: { id: string } }>(
        "/api/providers",
        "POST",
        buildProviderPayload(implementation, { id, name: addedName, values, secrets }),
      );
      invalidateApi("/api/providers", "/api/setup");
      const createdId = created.provider.id.length > 0 ? created.provider.id : id;

      let ok = false;
      let detail: string | null = null;
      try {
        const tested = await apiJson<{ result: ProviderTestResult }>(
          `/api/providers/${encodeURIComponent(createdId)}/test`,
          "POST",
          {},
        );
        ok = tested.result.ok;
        detail = tested.result.ok ? null : (tested.result.message ?? null);
      } catch (failure) {
        detail = errorText(failure);
      }
      setOutcome({ ok, text: outcomeText(addedName, ok, detail) });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="region"
      aria-label={`New ${label} client`}
      style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--line)" }}
    >
      <div className="toolbar" style={{ justifyContent: "space-between" }}>
        <div className="small muted">
          Add the {label} at <span className="mono">{addressOf(target)}</span> as the{" "}
          <span className="mono">{implementation.id}</span> implementation. Its fields come from
          that adapter, not from a list typed here.
        </div>
        <Button small variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>

      <form onSubmit={(event) => void add(event)}>
        <div className="toolbar" style={{ marginTop: 8 }}>
          <Field label="Name">
            <input
              className="input"
              type="text"
              value={name}
              aria-label="Client name"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </div>

        <ProviderFields
          implementation={implementation}
          values={values}
          secrets={secrets}
          onSetting={(field, value) => setValues({ ...values, [field]: value })}
          onSecret={(field, value) => setSecrets({ ...secrets, [field]: value })}
          uncontrolledSecrets
        />

        <OutcomeLine outcome={outcome} error={error} />

        <div className="toolbar" style={{ marginTop: 10 }}>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || outcome !== null || name.trim().length === 0}
          >
            {busy ? "Adding…" : "Add client"}
          </Button>
        </div>
      </form>
    </div>
  );
}

export interface AddDiscoveredIntegrationProps {
  target: DiscoveredTarget;
  implementation: MediaServerImplementation;
  onClose: () => void;
  /** The roots the saved server reports, so the wizard can show them at once. */
  onApplied?: ((roots: Partial<Record<MediaType, string>>) => void) | undefined;
}

export function AddDiscoveredIntegration({
  target,
  implementation,
  onClose,
  onApplied,
}: AddDiscoveredIntegrationProps) {
  const label = serviceName(implementation.id, implementation.label);
  const [name, setName] = useState(label);
  // The descriptor declares the settings and the secret; the panel renders
  // them rather than repeating `baseUrl` and `apiKey` for one product.
  const [values, setValues] = useState<Record<string, string>>({
    baseUrl: baseUrlOf(target),
  });
  // Uncontrolled for the reason the library panel gives: a request body is the
  // only place this secret is read, and it must never become rendered markup.
  const secrets = useRef<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const secretField = implementation.secrets[0] ?? null;

  async function add(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const addedName = name.trim();
    const baseUrl = (values.baseUrl ?? "").trim();
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const created = await apiJson<{ instance: { id: string } }>("/api/integrations", "POST", {
        kind: implementation.id,
        name: addedName,
        baseUrl,
        apiKey: secretField === null ? "" : (secrets.current[secretField.field] ?? ""),
      });

      let ok = false;
      let detail: string | null = null;
      try {
        const tested = await apiJson<{ ok: boolean; error?: { message?: string } }>(
          `/api/integrations/${encodeURIComponent(created.instance.id)}/test`,
          "POST",
          {},
        );
        ok = tested.ok === true;
        detail = ok ? null : (tested.error?.message ?? null);
      } catch (failure) {
        detail = errorText(failure);
      }
      setOutcome({ ok, text: outcomeText(addedName, ok, detail) });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="region"
      aria-label={`New ${label} integration`}
      style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--line)" }}
    >
      <div className="toolbar" style={{ justifyContent: "space-between" }}>
        <div className="small muted">
          Add the {label} at <span className="mono">{addressOf(target)}</span>{" "}
          as an integration. Its address is pre-filled; only the{" "}
          {secretField?.label ?? "credential"} is new input.
        </div>
        <Button small variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>

      <form onSubmit={(event) => void add(event)}>
        <div className="toolbar" style={{ marginTop: 8 }}>
          <Field label="Name">
            <input
              className="input"
              type="text"
              value={name}
              aria-label="Integration name"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </div>
        <ProviderFields
          implementation={implementation}
          values={values}
          secrets={secrets.current}
          onSetting={(field, value) =>
            setValues((current) => ({ ...current, [field]: value }))
          }
          onSecret={(field, value) => {
            secrets.current = { ...secrets.current, [field]: value };
          }}
          uncontrolledSecrets
        />

        <CredentialPageLink
          kind={implementation.id}
          baseUrl={values.baseUrl ?? ""}
          label={label}
        />

        <OutcomeLine outcome={outcome} error={error} />

        <div className="toolbar" style={{ marginTop: 10 }}>
          <Button
            type="submit"
            variant="primary"
            disabled={
              busy ||
              outcome !== null ||
              name.trim().length === 0 ||
              (values.baseUrl ?? "").trim().length === 0
            }
          >
            {busy ? "Adding…" : "Add integration"}
          </Button>
        </div>
      </form>

      {outcome?.ok === true &&
        implementation.capabilities.libraries &&
        secretField !== null && (
          <LibraryConnect
            kind={implementation.id}
            label={label}
            initialBaseUrl={values.baseUrl ?? ""}
            apiKey={secrets.current[secretField.field] ?? ""}
            saved
            onClose={onClose}
            {...(onApplied === undefined ? {} : { onApplied })}
          />
        )}
    </div>
  );
}
