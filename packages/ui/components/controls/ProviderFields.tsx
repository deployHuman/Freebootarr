"use client";

/**
 * The dynamic provider form, shared by the manager and the first-run wizard.
 *
 * The fields come from the implementation descriptors the server publishes, not
 * from a list written here, so a new setting or secret appears in both places
 * at once. The wizard finding a qBittorrent must not grow a second, drifting
 * copy of this form — it imports this one.
 */

import { useId, type ReactNode } from "react";
import {
  SERVICE_ADDRESS_URL,
  ServiceAddressValueKind,
  serviceAddressValueOf,
} from "../../lib/serviceAddress";
import type {
  ProviderFieldKind,
  ProviderFieldSpec,
  ProviderImplementation,
  ProviderSecretSpec,
} from "../../lib/types";
import { FieldFrame } from "./FieldFrame";
import { ServiceAddressInput } from "./ServiceAddressField";

/** The declaration a generated form needs; providers and media servers share it. */
export interface FieldedImplementation {
  /** The human name, used to label the address boxes: "qBittorrent address". */
  label?: string;
  settings: readonly ProviderFieldSpec[];
  secrets: readonly ProviderSecretSpec[];
}

/**
 * Field names that only matter to a non-default deployment. They stay in the
 * form — the server reads them — but behind one disclosure, so a first run shows
 * the two or three boxes that make it work instead of every knob the adapter has.
 */
const ADVANCED_FIELDS: ReadonlySet<string> = new Set(["port", "downloadHosts", "pathMappings"]);

/** Words the camelCase split would otherwise lower-case into nonsense. */
const ACRONYMS: Readonly<Record<string, string>> = {
  url: "URL",
  api: "API",
  id: "ID",
  json: "JSON",
  dns: "DNS",
  ip: "IP",
  rss: "RSS",
  http: "HTTP",
  https: "HTTPS",
};

interface Labelled {
  readonly field: string;
  readonly label?: string | undefined;
}

/**
 * A descriptor's `field` is an API name (`downloadHosts`), not a label. The
 * server may send `label`; when it does not, the camelCase name is split and its
 * acronyms upper-cased so the form reads "Download hosts" instead of
 * "downloadHosts".
 */
export function fieldLabel(spec: Labelled): string {
  if (spec.label !== undefined && spec.label.trim().length > 0) return spec.label;
  return spec.field
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter((word) => word.length > 0)
    .map((word, index) => {
      const lower = word.toLowerCase();
      return ACRONYMS[lower] ?? (index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower);
    })
    .join(" ");
}

/** What the form calls a setting: the address control is "Address" when unnamed. */
export function settingLabel(spec: Labelled & { readonly kind?: ProviderFieldKind }): string {
  if (spec.label !== undefined && spec.label.trim().length > 0) return spec.label;
  return spec.kind === "url" ? "Address" : fieldLabel(spec);
}

/** A slug the manager's form and a discovered candidate's id both use. */
export function slugOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/** The values a field starts at: the descriptor's defaults, nothing guessed. */
export function initialSettings(impl: ProviderImplementation | null): Record<string, string> {
  const values: Record<string, string> = {};
  for (const spec of impl?.settings ?? []) {
    const fallback = impl?.defaults?.[spec.field];
    if (
      typeof fallback === "string" ||
      typeof fallback === "number" ||
      typeof fallback === "boolean"
    ) {
      values[spec.field] = String(fallback);
    }
  }
  return values;
}

export interface ProviderDraft {
  /** Empty means "derive from the name", exactly as the manager's form treats it. */
  id: string;
  name: string;
  values: Readonly<Record<string, string>>;
  secrets: Readonly<Record<string, string>>;
}

/**
 * The one create payload, so the manager and the wizard cannot disagree about
 * how a setting is parsed or when a secret is omitted.
 */
export function buildProviderPayload(
  implementation: ProviderImplementation,
  draft: ProviderDraft,
): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  for (const spec of implementation.settings) {
    const raw = draft.values[spec.field];
    if (raw === undefined || raw === "") continue;
    settings[spec.field] =
      spec.kind === "integer"
        ? Number(raw)
        : spec.kind === "text-list"
          ? raw
              .split(",")
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0)
          : raw;
  }

  const secretPayload: Record<string, unknown> = {};
  for (const spec of implementation.secrets) {
    const raw = draft.secrets[spec.field];
    // An untouched secret is omitted, never sent back as its mask: storing the
    // mask would replace the real value with dots.
    if (raw !== undefined && raw !== "") secretPayload[spec.field] = raw;
  }

  return {
    id: draft.id.trim().length > 0 ? draft.id.trim() : slugOf(draft.name),
    kind: implementation.kind,
    implementation: implementation.id,
    name: draft.name.trim(),
    enabled: true,
    settings,
    ...(Object.keys(secretPayload).length === 0 ? {} : { secrets: secretPayload }),
  };
}

/**
 * What still stands between the draft and a create the server would accept.
 *
 * The Add button is disabled until this is empty, and the form says what the
 * names are: a disabled button with no sentence is the same dead end as a
 * button that does nothing. Only the fields the descriptor marks required are
 * listed — an optional setting is never the reason a draft cannot be sent.
 *
 * `requireSecrets: false` is the edit case: an untouched secret field means
 * "keep the stored value" (the PATCH omits it), so demanding it again would make
 * a rename impossible without retyping a credential the server already holds.
 */
export function missingRequired(
  implementation: FieldedImplementation,
  draft: ProviderDraft,
  options: { readonly requireSecrets?: boolean } = {},
): string[] {
  const missing: string[] = [];
  for (const spec of implementation.settings) {
    if (!spec.required) continue;
    const raw = (draft.values[spec.field] ?? "").trim();
    if (raw.length === 0) {
      missing.push(settingLabel(spec));
      continue;
    }
    if (
      spec.kind === "url" &&
      serviceAddressValueOf(raw, SERVICE_ADDRESS_URL).kind === ServiceAddressValueKind.Invalid
    ) {
      missing.push(settingLabel(spec));
    }
  }
  if (options.requireSecrets ?? true) {
    for (const spec of implementation.secrets) {
      const paired =
        spec.requiredWith !== undefined && (draft.values[spec.requiredWith] ?? "").trim().length > 0;
      if ((spec.required || paired) && (draft.secrets[spec.field] ?? "").trim().length === 0) {
        missing.push(fieldLabel(spec));
      }
    }
  }
  return missing;
}

/** A stable, short suffix from an address, so the same scan proposes the same id. */
function addressSuffix(host: string, port: number): string {
  const input = `${host}:${port}`;
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(36).slice(0, 4).padStart(4, "0");
}

/**
 * An id for a discovered client that the registry has not handed out already.
 * The suffix is its address: two qBittorrents on different hosts get different
 * ids, and a rescan of the same host proposes the same one.
 */
export function uniqueProviderId(
  implementation: string,
  host: string,
  port: number,
  taken: readonly string[],
): string {
  const base = `${slugOf(implementation)}-${addressSuffix(host, port)}`;
  const existing = new Set(taken);
  if (!existing.has(base)) return base;
  let suffix = 2;
  while (existing.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export interface ProviderFieldsProps {
  implementation: FieldedImplementation;
  values: Readonly<Record<string, string>>;
  secrets: Readonly<Record<string, string>>;
  onSetting: (field: string, value: string) => void;
  onSecret: (field: string, value: string) => void;
  /**
   * Render secret inputs uncontrolled. A controlled password field echoes the
   * typed value as a `value` attribute (React 19), which is exactly what a panel
   * asserting "the credential never appears in the document" must not do. The
   * manager leaves this off to keep its behaviour unchanged; the first-run panel
   * turns it on.
   */
  uncontrolledSecrets?: boolean;
  /**
   * The wizard's indexer step asks only for what a person knows before the row
   * exists: the required settings and the credential. Protocol, privacy and the
   * optional knobs keep their descriptor defaults and stay editable on the
   * Indexers page.
   */
  requiredOnly?: boolean;
}

/**
 * A declared `url` setting is a service address, so it gets the address, DNS
 * name, scheme, port and path boxes rather than one free-text URL.
 *
 * The boxes are named after the implementation ("qBittorrent address"), which
 * is what tells two address fields on one page apart; the visible label stays
 * "Address" because the card already says which service this is.
 */
function ServiceSetting({
  spec,
  name,
  raw,
  onChange,
}: {
  spec: ProviderFieldSpec;
  name: string;
  raw: string;
  onChange: (value: string) => void;
}) {
  // A descriptor that names its address keeps that name in every box, which is
  // the contract its tests and its operators already know. An unnamed one is
  // named for the implementation, so two address fields on a page differ.
  const spoken = spec.label !== undefined && spec.label.trim().length > 0 ? spec.label : `${name} address`;
  return (
    <ServiceAddressInput
      className="service-address-field"
      label={`${settingLabel(spec)}${spec.required ? " *" : ""}`}
      hint={spec.help}
      ariaLabel={spoken}
      schemeLabel={`${spoken} scheme`}
      portLabel={`${spoken} port`}
      pathLabel={`${spoken} path`}
      // Nothing is red before the field has been touched: the form says what is
      // still missing instead of flagging a box the operator has not reached.
      allowEmpty
      value={raw}
      onChange={onChange}
    />
  );
}

/** One generated field: label, control, and the descriptor's help under it. */
function SettingField({
  spec,
  children,
}: {
  spec: ProviderFieldSpec | ProviderSecretSpec;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={`${fieldLabel(spec)}${spec.required ? " *" : ""}`} hint={spec.help}>
      {children(id)}
    </FieldFrame>
  );
}

/**
 * The declared settings and secret fields.
 *
 * Order is what a create needs: the required settings, then the credentials,
 * then the optional knobs — so a Torznab form reads Address, API key, Protocol,
 * Privacy rather than burying the two boxes that make it work behind two menus.
 * Within each group the descriptor's order is kept, so a new setting still needs
 * no change here.
 */
export function ProviderFields({
  implementation,
  values,
  secrets,
  onSetting,
  onSecret,
  uncontrolledSecrets = false,
  requiredOnly = false,
}: ProviderFieldsProps) {
  const name = implementation.label ?? "Service";
  const primary = implementation.settings.filter(
    (spec) => !ADVANCED_FIELDS.has(spec.field) && (!requiredOnly || spec.required),
  );
  const advanced = requiredOnly
    ? []
    : implementation.settings.filter((spec) => ADVANCED_FIELDS.has(spec.field));

  const setting = (spec: ProviderFieldSpec) =>
    spec.kind === "url" ? (
      <ServiceSetting
        key={spec.field}
        spec={spec}
        name={name}
        raw={values[spec.field] ?? ""}
        onChange={(value) => onSetting(spec.field, value)}
      />
    ) : (
      scalar(spec)
    );

  const scalar = (spec: ProviderFieldSpec) => (
    <SettingField key={spec.field} spec={spec}>
      {(id) =>
        spec.kind === "enum" ? (
          <select
            id={id}
            className="input"
            value={values[spec.field] ?? ""}
            onChange={(event) => onSetting(spec.field, event.target.value)}
          >
            <option value="">choose…</option>
            {(spec.values ?? []).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={id}
            className="input"
            type={spec.kind === "integer" ? "number" : "text"}
            inputMode={spec.kind === "integer" ? "numeric" : undefined}
            min={spec.kind === "integer" ? spec.min : undefined}
            max={spec.kind === "integer" ? spec.max : undefined}
            step={spec.kind === "integer" ? 1 : undefined}
            value={values[spec.field] ?? ""}
            onChange={(event) => onSetting(spec.field, event.target.value)}
            placeholder={spec.kind === "text-list" ? "comma-separated" : undefined}
          />
        )
      }
    </SettingField>
  );

  return (
    <>
      <div className="divider" />
      <div className="toolbar provider-fields">
        {primary.filter((spec) => spec.required).map(setting)}
        {implementation.secrets.map((spec) => (
          <div key={spec.field} className="provider-secret">
            <SettingField spec={spec}>
              {(id) => (
                <input
                  id={id}
                  className="input"
                  type="password"
                  {...(uncontrolledSecrets ? {} : { value: secrets[spec.field] ?? "" })}
                  onChange={(event) => onSecret(spec.field, event.target.value)}
                  placeholder="stored encrypted, never shown again"
                  autoComplete="new-password"
                />
              )}
            </SettingField>
          </div>
        ))}
        {primary.filter((spec) => !spec.required).map(setting)}
      </div>
      {advanced.length > 0 && (
        <details className="provider-advanced">
          <summary className="small muted">
            More options — {advanced.map((spec) => fieldLabel(spec).toLowerCase()).join(", ")}
          </summary>
          <div className="toolbar provider-fields">
            {advanced.map(setting)}
          </div>
        </details>
      )}
    </>
  );
}
