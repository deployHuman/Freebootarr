import { CONFIG } from "../../config/index.js";
import { definitionStatus } from "../../indexers/definition/store.js";
import { isRecord } from "../../json.js";
import type {
  ProviderFieldError,
  ProviderImplementation,
} from "../types.js";
import { MAX_TEXT_LIST_ENTRIES } from "./constants.js";

export function text(value: unknown): string | null {
  return typeof value === "string" ? value.trim() : null;
}

export function push(errors: ProviderFieldError[], field: string, message: string): void {
  errors.push({ field, message });
}

function checkUrl(value: unknown, field: string, errors: ProviderFieldError[]): void {
  const raw = text(value);
  if (raw === null || raw.length === 0) {
    push(errors, field, "is required");
    return;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    push(errors, field, "must be an absolute http or https URL");
    return;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    push(errors, field, `must use http or https (got ${url.protocol})`);
    return;
  }
  if (url.username !== "" || url.password !== "") {
    push(errors, field, "must not contain credentials; put the secret in the secret field");
    return;
  }
  if (url.search !== "") {
    push(errors, field, "must not carry a query string; put the key in the secret field");
    return;
  }
  if (url.hash !== "") {
    push(errors, field, "must not carry a fragment");
    return;
  }
  if (url.port !== "") {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      push(errors, field, `has a port outside 1..65535 (got ${url.port})`);
    }
  }
}

export function checkFields(
  descriptor: ProviderImplementation,
  raw: unknown,
  errors: ProviderFieldError[],
  allowedDefinitionIds?: ReadonlySet<string>,
): Record<string, unknown> {
  if (raw !== undefined && raw !== null && !isRecord(raw)) {
    push(errors, "settings", "must be an object");
    return {};
  }
  const supplied = isRecord(raw) ? raw : {};
  const specs = new Map(descriptor.settings.map((spec) => [spec.field, spec] as const));
  const defaults = descriptor.defaults;

  for (const key of Object.keys(supplied)) {
    if (!specs.has(key) && !Object.hasOwn(defaults, key)) {
      push(errors, `settings.${key}`, `is not a ${descriptor.id} setting`);
    }
  }

  const out: Record<string, unknown> = {};
  // A default without a declared field is a value nobody types — a shipped
  // site's `definitionId` names the document the implementation already is — so
  // it has no form field and still belongs in the row.
  for (const [key, value] of Object.entries(defaults)) {
    if (!specs.has(key)) out[key] = value;
  }
  for (const spec of descriptor.settings) {
    const field = `settings.${spec.field}`;
    // A descriptor's defaults are what its form starts with, and this is the one
    // place a row is written — so the UI, the CLI and a raw POST store the same
    // row. Without it a shipped site added as `--implementation blutopia` keeps
    // no `definitionId` and refuses to instantiate.
    const value = supplied[spec.field] ?? descriptor.defaults[spec.field];

    if (value === undefined || value === null || value === "") {
      if (spec.required) push(errors, field, "is required");
      continue;
    }

    switch (spec.kind) {
      case "url": {
        checkUrl(value, field, errors);
        const raw = text(value);
        if (raw !== null) out[spec.field] = raw;
        break;
      }
      case "text": {
        const raw = text(value);
        if (raw === null) {
          push(errors, field, "must be a string");
          break;
        }
        if (raw.length === 0) break;
        // `definitionId` is the one text field that names another store's
        // document: a provider pointing at a definition that is not on disk
        // would build an adapter that searches nothing, so the id is checked
        // where it is written. The field list stays data; this is the same
        // shape as the `downloadHosts` rule below.
        if (spec.field === "definitionId" && allowedDefinitionIds?.has(raw) !== true) {
          const status = definitionStatus(raw);
          if (status.state === "missing") {
            push(errors, field, "must name a stored definition; no definition has this id");
            break;
          }
          if (status.state === "invalid") {
            const codes = status.errors.map((error) => error.code).join(", ");
            push(errors, field, `names a definition that does not validate (${codes})`);
            break;
          }
        }
        out[spec.field] = raw;
        break;
      }
      case "integer": {
        if (typeof value !== "number" || !Number.isInteger(value)) {
          push(errors, field, "must be an integer");
        } else if (spec.min !== undefined && value < spec.min) {
          push(errors, field, `must be at least ${spec.min}`);
        } else if (spec.max !== undefined && value > spec.max) {
          push(errors, field, `must be at most ${spec.max}`);
        } else {
          out[spec.field] = value;
        }
        break;
      }
      case "enum": {
        if (typeof value !== "string" || !(spec.values ?? []).includes(value)) {
          push(errors, field, `must be one of ${(spec.values ?? []).join(", ")}`);
        } else {
          out[spec.field] = value;
        }
        break;
      }
      case "text-list": {
        if (!Array.isArray(value)) {
          push(errors, field, "must be an array of strings");
          break;
        }
        if (value.length > MAX_TEXT_LIST_ENTRIES) {
          push(errors, field, `must hold at most ${MAX_TEXT_LIST_ENTRIES} entries`);
          break;
        }
        const entries: string[] = [];
        for (const [index, entry] of value.entries()) {
          // `downloadHosts` is the one list whose entries are hosts: a bare,
          // lower-cased hostname. Any other text-list holds free text (a
          // `<client path>=<local path>` mapping may contain separators, a
          // colon and a case-sensitive path), so only emptiness is refused.
          if (spec.field === "downloadHosts") {
            const host = text(entry)?.toLowerCase() ?? "";
            if (host.length === 0) {
              push(errors, `${field}[${index}]`, "must be a non-empty host");
            } else if (host.includes("://") || host.includes("/") || /\s/.test(host)) {
              push(errors, `${field}[${index}]`, "must be a bare host, not a URL");
            } else {
              entries.push(host);
            }
            continue;
          }
          const entryText = typeof entry === "string" ? entry : "";
          if (entryText.trim().length === 0) {
            push(errors, `${field}[${index}]`, "must be a non-empty string");
          } else {
            entries.push(entryText);
          }
        }
        out[spec.field] = entries;
        break;
      }
      default: {
        const exhaustive: never = spec.kind;
        throw new TypeError(`${field} has a provider field kind with no validator: ${String(exhaustive)}`);
      }
    }
  }

  // The adapter, not the row, decides what dialect it speaks. A conflicting
  // value is a refusal rather than a silent rewrite, so a pasted config does
  // not mean something other than what it says.
  const fixedProtocol = descriptor.protocol;
  if (fixedProtocol !== null) {
    const suppliedProtocol = out.protocol;
    if (suppliedProtocol !== undefined && suppliedProtocol !== fixedProtocol) {
      const shown =
        typeof suppliedProtocol === "string"
          ? suppliedProtocol
          : JSON.stringify(suppliedProtocol) ?? typeof suppliedProtocol;
      push(errors, "settings.protocol", `${descriptor.id} speaks ${fixedProtocol}, not ${shown}`);
    }
    delete out.protocol;
  }

  const port = out.port;
  const baseUrl = out.baseUrl;
  if (typeof port === "number" && typeof baseUrl === "string") {
    try {
      const parsed = new URL(baseUrl);
      if (parsed.port !== "" && Number(parsed.port) !== port) {
        push(errors, "settings.port", "conflicts with the port written in settings.baseUrl");
      }
    } catch {
      // The URL error is already recorded; do not report a second one.
    }
  }

  return out;
}

export function checkSecrets(
  descriptor: ProviderImplementation,
  values: Record<string, string> | null,
  present: ReadonlySet<string>,
  settings: Record<string, unknown>,
  errors: ProviderFieldError[],
): Record<string, string> | null {
  if (values !== null) {
    const specs = new Map(descriptor.secrets.map((spec) => [spec.field, spec] as const));
    for (const key of Object.keys(values)) {
      if (!specs.has(key)) push(errors, `secrets.${key}`, `is not a ${descriptor.id} secret`);
    }
  }

  const max = CONFIG.registry.maxSecretLength.default;
  const cleaned: Record<string, string> = {};
  for (const spec of descriptor.secrets) {
    const value = values === null ? undefined : values[spec.field];
    if (value === undefined || value === null) continue;

    const secret = typeof value === "string" ? value.trim() : null;
    if (secret === null) {
      push(errors, `secrets.${spec.field}`, "must be a string");
      continue;
    }
    if (secret.length === 0) continue;
    if (secret.length > max) {
      push(errors, `secrets.${spec.field}`, `must be at most ${max} characters`);
      continue;
    }
    cleaned[spec.field] = secret;
  }

  for (const spec of descriptor.secrets) {
    const required =
      spec.required === true ||
      (spec.requiredWith !== undefined && settings[spec.requiredWith] !== undefined);
    const held = values === null ? present.has(spec.field) : cleaned[spec.field] !== undefined;
    if (required && !held) {
      push(
        errors,
        `secrets.${spec.field}`,
        spec.requiredWith === undefined
          ? "is required"
          : `is required when settings.${spec.requiredWith} is set`,
      );
    }
  }

  return values === null ? null : cleaned;
}
