/**
 * A service address: a host that may be an IPv4 literal or a DNS name, a port,
 * and — for a full URL — a scheme and a path.
 *
 * The host is the one part that is typed; it is validated as an IPv4 literal or
 * a DNS name rather than accepted as any string. The scheme, the port rule and
 * whether a path belongs in the value are closed sets, so a call site cannot
 * invent a shape the parser does not know.
 *
 * The UI may not import `core`; the server still validates every address it is
 * given, and a route refusal always wins.
 */

import { Ipv4PortRule, isCompleteIpv4, isNetmask } from "./ipv4";

/** Whether the value is an address and a port, or a full URL. */
export const ServiceAddressModeKind = {
  HostPort: "host-port",
  Url: "url",
} as const;
export type ServiceAddressModeKind =
  (typeof ServiceAddressModeKind)[keyof typeof ServiceAddressModeKind];

/** The only schemes a service address may name. */
export const ServiceScheme = {
  Http: "http",
  Https: "https",
} as const;
export type ServiceScheme = (typeof ServiceScheme)[keyof typeof ServiceScheme];

/** Which vocabulary a validated host belongs to. */
export const ServiceHostKind = {
  Address: "address",
  Dns: "dns",
} as const;
export type ServiceHostKind = (typeof ServiceHostKind)[keyof typeof ServiceHostKind];

export const ServiceAddressValueKind = {
  Empty: "empty",
  HostPort: "host-port",
  Url: "url",
  Invalid: "invalid",
} as const;
export type ServiceAddressValueKind =
  (typeof ServiceAddressValueKind)[keyof typeof ServiceAddressValueKind];

/** Why a draft is not a usable service address. `detail` carries the sentence. */
export const ServiceAddressProblem = {
  Shape: "shape",
  Host: "host",
  Port: "port",
  PortRequired: "port-required",
  Scheme: "scheme",
  Path: "path",
  Required: "required",
} as const;
export type ServiceAddressProblem =
  (typeof ServiceAddressProblem)[keyof typeof ServiceAddressProblem];

export const SERVICE_ADDRESS_PROBLEM_TEXT: Record<ServiceAddressProblem, string> = {
  [ServiceAddressProblem.Shape]:
    "Enter an address such as 192.168.1.50:8080 or nas.local:8080.",
  [ServiceAddressProblem.Host]: "Enter an IPv4 address or a name such as nas.local.",
  [ServiceAddressProblem.Port]: "Enter a port from 1 to 65535.",
  [ServiceAddressProblem.PortRequired]: "A port is required here.",
  [ServiceAddressProblem.Scheme]: "Use http:// or https://.",
  [ServiceAddressProblem.Path]: "Start the path with /, with no spaces, query or fragment.",
  [ServiceAddressProblem.Required]: "A value is required.",
};

export type ServiceAddressMode =
  | { readonly kind: typeof ServiceAddressModeKind.HostPort; readonly port: Ipv4PortRule }
  | {
      readonly kind: typeof ServiceAddressModeKind.Url;
      readonly port: Ipv4PortRule;
      /** The scheme a value without one is composed with. */
      readonly scheme: ServiceScheme;
      readonly allowPath: boolean;
    };

export type ServiceAddressValue =
  | { readonly kind: typeof ServiceAddressValueKind.Empty }
  | {
      readonly kind: typeof ServiceAddressValueKind.HostPort;
      readonly host: string;
      /** Null is legal only under `Ipv4PortRule.Optional`. */
      readonly port: number | null;
    }
  | {
      readonly kind: typeof ServiceAddressValueKind.Url;
      readonly scheme: ServiceScheme;
      readonly host: string;
      readonly port: number | null;
      readonly path: string;
    }
  | {
      readonly kind: typeof ServiceAddressValueKind.Invalid;
      readonly text: string;
      readonly problem: ServiceAddressProblem;
      readonly detail: string;
    };

export interface ServiceAddressDraftOptions {
  readonly mode: ServiceAddressMode;
  /** The scheme menu's choice, for `Url` mode. */
  readonly scheme?: ServiceScheme;
  /** The separate port input's draft. */
  readonly portText?: string;
  /** The separate path input's draft, when the mode offers one. */
  readonly pathText?: string;
}

/** The value before anyone types, for a controlled call site. */
export const SERVICE_ADDRESS_EMPTY: ServiceAddressValue = {
  kind: ServiceAddressValueKind.Empty,
};

/** The default for a field that asks for a service's absolute base URL. */
export const SERVICE_ADDRESS_URL: ServiceAddressMode = {
  kind: ServiceAddressModeKind.Url,
  port: Ipv4PortRule.Optional,
  scheme: ServiceScheme.Http,
  allowPath: true,
};

const DNS_LABEL = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

/**
 * A DNS name a person could reasonably reach on a home network: `nas`,
 * `qbittorrent.lan`, `media.example.com`, with an optional final dot.
 *
 * A name made only of digits and dots is refused on purpose: `192.168.1` is a
 * mistyped IPv4, not a host called "192.168.1".
 */
export function isDnsName(value: string): boolean {
  const host = value.endsWith(".") ? value.slice(0, -1) : value;
  if (host.length === 0 || host.length > 253) return false;
  if (/^[0-9.]+$/.test(host)) return false;
  return host.split(".").every((label) => DNS_LABEL.test(label));
}

/** Which vocabulary a host belongs to, or null if it is neither. */
export function serviceHostKind(host: string): ServiceHostKind | null {
  if (isCompleteIpv4(host)) return ServiceHostKind.Address;
  if (isDnsName(host)) return ServiceHostKind.Dns;
  return null;
}

function invalid(
  text: string,
  problem: ServiceAddressProblem,
  detail: string = SERVICE_ADDRESS_PROBLEM_TEXT[problem],
): ServiceAddressValue {
  return { kind: ServiceAddressValueKind.Invalid, text, problem, detail };
}

type PortResult =
  | { readonly ok: true; readonly port: number | null }
  | {
      readonly ok: false;
      readonly problem:
        | typeof ServiceAddressProblem.Port
        | typeof ServiceAddressProblem.PortRequired;
    };

function portValue(text: string, rule: Ipv4PortRule): PortResult {
  if (text.length === 0) {
    return rule === Ipv4PortRule.Required
      ? { ok: false, problem: ServiceAddressProblem.PortRequired }
      : { ok: true, port: null };
  }
  if (!/^\d+$/.test(text)) return { ok: false, problem: ServiceAddressProblem.Port };
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, problem: ServiceAddressProblem.Port };
  }
  return { ok: true, port };
}

type PathResult = { readonly ok: true; readonly path: string } | { readonly ok: false };

function pathValue(text: string): PathResult {
  if (text.length === 0) return { ok: true, path: "" };
  if (!text.startsWith("/") || /[\s?#]/.test(text)) return { ok: false };
  return { ok: true, path: text };
}

function hostProblem(host: string, text: string): ServiceAddressValue | null {
  if (host.length === 0) return invalid(text, ServiceAddressProblem.Shape);
  if (isNetmask(host)) {
    return invalid(text, ServiceAddressProblem.Host, "That is a netmask, not an address.");
  }
  return serviceHostKind(host) === null ? invalid(text, ServiceAddressProblem.Host) : null;
}

/** The host and port of `authority`, with a final `:port` split off. */
function hostAndPort(authority: string): { host: string; portText: string } {
  const colon = authority.lastIndexOf(":");
  if (colon === -1) return { host: authority, portText: "" };
  return { host: authority.slice(0, colon), portText: authority.slice(colon + 1) };
}

/**
 * Read a stored address back into a value. A bare `host:port` in URL mode
 * gains the mode's default scheme, which is what the route's own normalisation
 * does.
 */
export function serviceAddressValueOf(
  text: string,
  mode: ServiceAddressMode,
): ServiceAddressValue {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { kind: ServiceAddressValueKind.Empty };

  const named = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  let scheme: ServiceScheme | null = null;
  let rest = trimmed;
  if (named !== null) {
    const name = (named[1] ?? "").toLowerCase();
    scheme =
      name === ServiceScheme.Http
        ? ServiceScheme.Http
        : name === ServiceScheme.Https
          ? ServiceScheme.Https
          : null;
    if (scheme === null) return invalid(trimmed, ServiceAddressProblem.Scheme);
    rest = trimmed.slice(named[0].length);
    if (rest.length === 0) return invalid(trimmed, ServiceAddressProblem.Shape);
  }

  if (mode.kind === ServiceAddressModeKind.HostPort) {
    if (scheme !== null) {
      return invalid(
        trimmed,
        ServiceAddressProblem.Shape,
        "Leave the scheme off; enter an address and a port.",
      );
    }
    if (rest.includes("/")) {
      return invalid(
        trimmed,
        ServiceAddressProblem.Shape,
        "Enter an address and a port, not a path.",
      );
    }
    const { host, portText } = hostAndPort(rest);
    const badHost = hostProblem(host, trimmed);
    if (badHost !== null) return badHost;
    const port = portValue(portText, mode.port);
    if (!port.ok) return invalid(trimmed, port.problem);
    return { kind: ServiceAddressValueKind.HostPort, host, port: port.port };
  }

  const slash = rest.indexOf("/");
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? "" : rest.slice(slash);
  const { host, portText } = hostAndPort(authority);
  const badHost = hostProblem(host, trimmed);
  if (badHost !== null) return badHost;
  const port = portValue(portText, mode.port);
  if (!port.ok) return invalid(trimmed, port.problem);
  if (path.length > 0 && !mode.allowPath) {
    return invalid(trimmed, ServiceAddressProblem.Path, "This address has no path.");
  }
  const checked = pathValue(path);
  if (!checked.ok) return invalid(trimmed, ServiceAddressProblem.Path);
  return {
    kind: ServiceAddressValueKind.Url,
    scheme: scheme ?? mode.scheme,
    host,
    port: port.port,
    path: checked.path,
  };
}

/**
 * Build a value from the host box and the separate scheme, port and path
 * boxes. A pasted full URL or `host:port` in the host box wins over the boxes
 * it duplicates, so a paste fills the form rather than being refused.
 */
export function serviceAddressFromDraft(
  text: string,
  options: ServiceAddressDraftOptions,
): ServiceAddressValue {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { kind: ServiceAddressValueKind.Empty };

  if (trimmed.includes("://")) return serviceAddressValueOf(trimmed, options.mode);

  const { host, portText: pastedPort } = hostAndPort(trimmed);
  if (host.includes(":") || (pastedPort.length > 0 && !/^\d+$/.test(pastedPort))) {
    return invalid(trimmed, ServiceAddressProblem.Host);
  }
  const badHost = hostProblem(host, trimmed);
  if (badHost !== null) return badHost;

  const port = portValue(
    pastedPort.length > 0 ? pastedPort : (options.portText?.trim() ?? ""),
    options.mode.port,
  );
  if (!port.ok) return invalid(host, port.problem);

  if (options.mode.kind === ServiceAddressModeKind.HostPort) {
    return { kind: ServiceAddressValueKind.HostPort, host, port: port.port };
  }

  const path = pathValue(options.pathText?.trim() ?? "");
  if (!path.ok) return invalid(host, ServiceAddressProblem.Path);
  if (path.path.length > 0 && !options.mode.allowPath) {
    return invalid(host, ServiceAddressProblem.Path, "This address has no path.");
  }
  return {
    kind: ServiceAddressValueKind.Url,
    scheme: options.scheme ?? options.mode.scheme,
    host,
    port: port.port,
    path: path.path,
  };
}

/** The string a route or a setting takes; empty for a value that is not usable. */
export function serviceAddressWire(value: ServiceAddressValue): string {
  switch (value.kind) {
    case ServiceAddressValueKind.HostPort:
      return value.port === null ? value.host : `${value.host}:${value.port}`;
    case ServiceAddressValueKind.Url: {
      const authority = value.port === null ? value.host : `${value.host}:${value.port}`;
      return `${value.scheme}://${authority}${value.path}`;
    }
    default:
      return "";
  }
}

/** The host box's text. An invalid draft is shown exactly as typed. */
export function serviceAddressDraft(value: ServiceAddressValue): string {
  switch (value.kind) {
    case ServiceAddressValueKind.Empty:
      return "";
    case ServiceAddressValueKind.Invalid:
      return value.text;
    default:
      return value.host;
  }
}

/** The port box's text. */
export function serviceAddressPortDraft(value: ServiceAddressValue): string {
  if (
    value.kind !== ServiceAddressValueKind.HostPort &&
    value.kind !== ServiceAddressValueKind.Url
  ) {
    return "";
  }
  return value.port === null ? "" : String(value.port);
}

/** The path box's text. */
export function serviceAddressPathDraft(value: ServiceAddressValue): string {
  return value.kind === ServiceAddressValueKind.Url ? value.path : "";
}

/** The scheme menu's choice for a value; the fallback while the value is empty. */
export function serviceAddressScheme(
  value: ServiceAddressValue,
  fallback: ServiceScheme,
): ServiceScheme {
  return value.kind === ServiceAddressValueKind.Url ? value.scheme : fallback;
}

/** A stable key for effect dependencies. */
export function serviceAddressKey(value: ServiceAddressValue): string {
  return serviceAddressWire(value);
}
