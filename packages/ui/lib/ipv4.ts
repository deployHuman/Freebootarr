/**
 * The value shapes an IPv4 field produces, and the one parser behind them.
 *
 * The dashboard may never import `core`, so this is the UI's own home for the
 * shapes a control hands a page. It is deliberately not the authority: the
 * server's `expandHosts` still decides what a scan may touch, and a refusal
 * from the route always wins over anything here.
 *
 * The rule the module exists for: **a choice is an enum, a literal is text.** The
 * mode, the prefix and the value's kind are closed sets, so a call site cannot
 * misspell `"either"` or pass a `/23` the scan does not support. The only free
 * text left is the address itself, which has to be typed.
 */

/** What a field accepts. */
export const Ipv4ModeKind = {
  /** Exactly one device address. */
  Address: "address",
  /** An address plus one of the allowed prefixes. */
  Network: "network",
  /** The person chooses between one device and a network. */
  Either: "either",
  /** One address plus a port, for a service endpoint. */
  HostPort: "host-port",
} as const;
export type Ipv4ModeKind = (typeof Ipv4ModeKind)[keyof typeof Ipv4ModeKind];

/** Whether a host:port field may leave the port blank. */
export const Ipv4PortRule = {
  Required: "required",
  Optional: "optional",
} as const;
export type Ipv4PortRule = (typeof Ipv4PortRule)[keyof typeof Ipv4PortRule];

/**
 * Every prefix a network field may offer, as named members.
 *
 * A scan currently allows only `/24`, so its call site passes
 * `prefixes: [Ipv4Prefix.P24]`; a typo such as `/23` is a type error rather
 * than a runtime refusal.
 */
export const Ipv4Prefix = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
  P4: 4,
  P5: 5,
  P6: 6,
  P7: 7,
  P8: 8,
  P9: 9,
  P10: 10,
  P11: 11,
  P12: 12,
  P13: 13,
  P14: 14,
  P15: 15,
  P16: 16,
  P17: 17,
  P18: 18,
  P19: 19,
  P20: 20,
  P21: 21,
  P22: 22,
  P23: 23,
  P24: 24,
  P25: 25,
  P26: 26,
  P27: 27,
  P28: 28,
  P29: 29,
  P30: 30,
  P31: 31,
  P32: 32,
} as const;
export type Ipv4Prefix = (typeof Ipv4Prefix)[keyof typeof Ipv4Prefix];

/** What a field's current value is. */
export const Ipv4ValueKind = {
  Empty: "empty",
  Address: "address",
  Network: "network",
  HostPort: "host-port",
  Invalid: "invalid",
} as const;
export type Ipv4ValueKind = (typeof Ipv4ValueKind)[keyof typeof Ipv4ValueKind];

/** Why a draft is not a usable value. `detail` carries the sentence. */
export const Ipv4Problem = {
  Shape: "shape",
  Port: "port",
  PortNotAllowed: "port-not-allowed",
  Netmask: "netmask",
  Range: "range",
  Prefix: "prefix",
  Private: "private",
  Required: "required",
  PortRequired: "port-required",
} as const;
export type Ipv4Problem = (typeof Ipv4Problem)[keyof typeof Ipv4Problem];

export const IPV4_PROBLEM_TEXT: Record<Ipv4Problem, string> = {
  [Ipv4Problem.Shape]: "Enter an IPv4 address such as 192.168.1.50.",
  [Ipv4Problem.Port]: "Enter a port from 1 to 65535.",
  [Ipv4Problem.PortNotAllowed]: "Leave the port off; enter only the address.",
  [Ipv4Problem.Netmask]: "That is a netmask, not a device address.",
  [Ipv4Problem.Range]: "That is a range; enter one address.",
  [Ipv4Problem.Prefix]: "Choose a prefix from the menu.",
  [Ipv4Problem.Private]:
    "Only private networks can be scanned (192.168.x.x, 10.x.x.x, 172.16-31.x.x).",
  [Ipv4Problem.Required]: "A value is required.",
  [Ipv4Problem.PortRequired]: "A port is required here.",
};

export type Ipv4Mode =
  | { readonly kind: typeof Ipv4ModeKind.Address }
  | {
      readonly kind: typeof Ipv4ModeKind.Network;
      readonly prefixes: readonly Ipv4Prefix[];
    }
  | {
      readonly kind: typeof Ipv4ModeKind.Either;
      readonly prefixes: readonly Ipv4Prefix[];
    }
  | {
      readonly kind: typeof Ipv4ModeKind.HostPort;
      readonly port: Ipv4PortRule;
    };

export type Ipv4Value =
  | { readonly kind: typeof Ipv4ValueKind.Empty }
  | { readonly kind: typeof Ipv4ValueKind.Address; readonly address: string }
  | {
      readonly kind: typeof Ipv4ValueKind.Network;
      /** The address as typed. The wire form normalises it to the network. */
      readonly address: string;
      readonly prefix: Ipv4Prefix;
    }
  | {
      readonly kind: typeof Ipv4ValueKind.HostPort;
      readonly address: string;
      /** Null is a legal value only under `Ipv4PortRule.Optional`. */
      readonly port: number | null;
    }
  | {
      readonly kind: typeof Ipv4ValueKind.Invalid;
      readonly text: string;
      readonly problem: Ipv4Problem;
      readonly detail: string;
    };

export interface Ipv4DraftOptions {
  readonly mode: Ipv4Mode;
  /** Which half of `either` the person is editing. Ignored by the other modes. */
  readonly shape?: typeof Ipv4ValueKind.Address | typeof Ipv4ValueKind.Network;
  /** The prefix shown by the menu when the draft has no slash of its own. */
  readonly prefix?: Ipv4Prefix;
  /** The separate port input's draft, for `HostPort` mode. */
  readonly portText?: string;
  readonly requirePrivate?: boolean;
}

const OCTET = /^\d{1,3}$/;

/** The four octets of a complete IPv4 literal, or null. */
export function ipv4Octets(value: string): [number, number, number, number] | null {
  const parts = value.trim().split(".");
  if (parts.length !== 4) return null;
  const numbers: number[] = [];
  for (const part of parts) {
    if (!OCTET.test(part)) return null;
    const number = Number(part);
    if (!Number.isInteger(number) || number < 0 || number > 255) return null;
    numbers.push(number);
  }
  const [first, second, third, fourth] = numbers;
  if (first === undefined || second === undefined || third === undefined || fourth === undefined) {
    return null;
  }
  return [first, second, third, fourth];
}

/** A complete four-octet literal, without guessing at a half-typed one. */
export function isCompleteIpv4(value: string): boolean {
  return ipv4Octets(value) !== null;
}

export function formatIpv4(octets: readonly [number, number, number, number]): string {
  return octets.join(".");
}

/**
 * The 192.168/10/172.16-31 ranges the scan route accepts.
 *
 * A general address field does not call this; only `requirePrivate` does.
 */
export function isPrivateIpv4(value: string): boolean {
  const octets = ipv4Octets(value);
  if (octets === null) return false;
  const [first, second] = octets;
  if (first === 10) return true;
  if (first === 192 && second === 168) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  return false;
}

/** A contiguous netmask that is neither all ones nor all zeros. */
export function isNetmask(value: string): boolean {
  const octets = ipv4Octets(value);
  if (octets === null) return false;
  const bits = octets.map((octet) => octet.toString(2).padStart(8, "0")).join("");
  const firstZero = bits.indexOf("0");
  const lastOne = bits.lastIndexOf("1");
  return firstZero !== -1 && lastOne !== -1 && lastOne < firstZero;
}

/** The network address a host and prefix describe. */
export function networkAddressOf(address: string, prefix: Ipv4Prefix): string | null {
  const octets = ipv4Octets(address);
  if (octets === null) return null;
  const numeric =
    ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (numeric & mask) >>> 0;
  return formatIpv4([
    (network >>> 24) & 0xff,
    (network >>> 16) & 0xff,
    (network >>> 8) & 0xff,
    network & 0xff,
  ]);
}

function invalid(text: string, problem: Ipv4Problem, detail?: string): Ipv4Value {
  return {
    kind: Ipv4ValueKind.Invalid,
    text,
    problem,
    detail: detail ?? IPV4_PROBLEM_TEXT[problem],
  };
}

function shapeOf(
  options: Ipv4DraftOptions,
  text: string,
): typeof Ipv4ValueKind.Address | typeof Ipv4ValueKind.Network {
  if (options.mode.kind === Ipv4ModeKind.Address) return Ipv4ValueKind.Address;
  if (options.mode.kind === Ipv4ModeKind.Network) return Ipv4ValueKind.Network;
  if (options.mode.kind === Ipv4ModeKind.HostPort) return Ipv4ValueKind.Address;
  return options.shape ?? (text.includes("/") ? Ipv4ValueKind.Network : Ipv4ValueKind.Address);
}

/**
 * Whatever the field currently holds, parsed against the field's own rules.
 *
 * A partial draft is still `Invalid`, but with `problem: shape`; the component
 * decides when that is worth a red sentence (only on blur or once the address
 * is complete). Nothing here rewrites the text the person is typing.
 */
function hostPortValue(text: string, options: Ipv4DraftOptions): Ipv4Value {
  const mode = options.mode;
  if (mode.kind !== Ipv4ModeKind.HostPort) return invalid(text, Ipv4Problem.Shape);
  const requirePrivate = options.requirePrivate === true;
  let address = text;
  let pastedPort: string | null = null;
  const colon = address.lastIndexOf(":");
  if (colon !== -1) {
    const suffix = address.slice(colon + 1);
    if (suffix.length > 0 && /^\d+$/.test(suffix)) {
      pastedPort = suffix;
      address = address.slice(0, colon);
    } else {
      return invalid(address, Ipv4Problem.Shape, "Enter an IPv4 address and a port.");
    }
  }
  if (address.includes("/")) {
    return invalid(address, Ipv4Problem.Range, "Enter one address, not a range.");
  }
  if (isNetmask(address)) return invalid(address, Ipv4Problem.Netmask);
  if (!isCompleteIpv4(address)) return invalid(address, Ipv4Problem.Shape);
  if (requirePrivate && !isPrivateIpv4(address)) return invalid(address, Ipv4Problem.Private);
  const portText = pastedPort ?? options.portText?.trim() ?? "";
  if (portText.length === 0) {
    if (mode.port === Ipv4PortRule.Required) return invalid(address, Ipv4Problem.PortRequired);
    return { kind: Ipv4ValueKind.HostPort, address, port: null };
  }
  if (!/^\d+$/.test(portText)) return invalid(address, Ipv4Problem.Port);
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return invalid(address, Ipv4Problem.Port);
  }
  return { kind: Ipv4ValueKind.HostPort, address, port };
}

export function ipv4ValueFromDraft(text: string, options: Ipv4DraftOptions): Ipv4Value {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { kind: Ipv4ValueKind.Empty };

  if (options.mode.kind === Ipv4ModeKind.HostPort) return hostPortValue(trimmed, options);

  const shape = shapeOf(options, trimmed);
  const allowed = options.mode.kind === Ipv4ModeKind.Address ? [] : options.mode.prefixes;
  const requirePrivate = options.requirePrivate === true;
  const slash = trimmed.indexOf("/");

  if (shape === Ipv4ValueKind.Address) {
    if (slash !== -1) return invalid(trimmed, Ipv4Problem.Range);
    if (trimmed.includes(":")) return invalid(trimmed, Ipv4Problem.PortNotAllowed);
    if (isNetmask(trimmed)) return invalid(trimmed, Ipv4Problem.Netmask);
    if (!isCompleteIpv4(trimmed)) {
      // A half-typed literal is the same `shape` problem; the component keeps it
      // quiet until blur, so the distinction is only whether the address is
      // complete enough for a red sentence.
      return invalid(trimmed, Ipv4Problem.Shape);
    }
    if (requirePrivate && !isPrivateIpv4(trimmed)) return invalid(trimmed, Ipv4Problem.Private);
    return { kind: Ipv4ValueKind.Address, address: trimmed };
  }

  if (slash === -1) {
    if (trimmed.includes(":")) return invalid(trimmed, Ipv4Problem.PortNotAllowed);
    if (isNetmask(trimmed)) {
      return invalid(
        trimmed,
        Ipv4Problem.Netmask,
        "Enter the address first, then choose the prefix.",
      );
    }
    if (!isCompleteIpv4(trimmed)) return invalid(trimmed, Ipv4Problem.Shape);
    const prefix = options.prefix ?? allowed[0];
    if (prefix === undefined) return invalid(trimmed, Ipv4Problem.Prefix);
    if (!allowed.includes(prefix)) {
      return invalid(trimmed, Ipv4Problem.Prefix, `A prefix of /${prefix} is not allowed here.`);
    }
    if (requirePrivate && !isPrivateIpv4(trimmed)) return invalid(trimmed, Ipv4Problem.Private);
    return { kind: Ipv4ValueKind.Network, address: trimmed, prefix };
  }

  const address = trimmed.slice(0, slash);
  const suffix = trimmed.slice(slash + 1);
  if (address.length === 0 || suffix.length === 0) {
    return invalid(trimmed, Ipv4Problem.Shape);
  }
  if (ipv4Octets(suffix) !== null) {
    return invalid(
      trimmed,
      Ipv4Problem.Netmask,
      "Choose the prefix from the menu; dotted masks are not accepted.",
    );
  }
  if (!/^\d+$/.test(suffix)) return invalid(trimmed, Ipv4Problem.Shape);
  if (!isCompleteIpv4(address)) return invalid(trimmed, Ipv4Problem.Shape);
  const prefix = Number(suffix);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return invalid(trimmed, Ipv4Problem.Prefix);
  }
  if (!allowed.includes(prefix as Ipv4Prefix)) {
    return invalid(
      trimmed,
      Ipv4Problem.Prefix,
      `A prefix of /${prefix} is not allowed here; choose from ${allowed
        .map((value) => `/${value}`)
        .join(", ")}.`,
    );
  }
  if (requirePrivate && !isPrivateIpv4(address)) return invalid(trimmed, Ipv4Problem.Private);
  return { kind: Ipv4ValueKind.Network, address, prefix: prefix as Ipv4Prefix };
}

/**
 * Parse a complete value that arrived from the server or a picker.
 *
 * Unlike `ipv4ValueFromDraft`, this fills in no prefix from a menu: a bare
 * address is an address, and a slash must already carry a prefix.
 */
export function ipv4ValueOf(text: string): Ipv4Value {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { kind: Ipv4ValueKind.Empty };
  const slash = trimmed.indexOf("/");
  if (slash === -1) {
    const colon = trimmed.lastIndexOf(":");
    if (colon !== -1) {
      const address = trimmed.slice(0, colon);
      const suffix = trimmed.slice(colon + 1);
      if (!/^\d+$/.test(suffix) || !isCompleteIpv4(address)) {
        return invalid(trimmed, Ipv4Problem.Shape, "Enter an IPv4 address, optionally with a port.");
      }
      const port = Number(suffix);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return invalid(trimmed, Ipv4Problem.PortNotAllowed);
      }
      return { kind: Ipv4ValueKind.HostPort, address, port };
    }
    if (isNetmask(trimmed) || !isCompleteIpv4(trimmed)) {
      return invalid(trimmed, Ipv4Problem.Shape);
    }
    return { kind: Ipv4ValueKind.Address, address: trimmed };
  }
  const address = trimmed.slice(0, slash);
  const suffix = trimmed.slice(slash + 1);
  if (!isCompleteIpv4(address) || !/^\d+$/.test(suffix)) {
    return invalid(trimmed, Ipv4Problem.Shape);
  }
  const prefix = Number(suffix);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return invalid(trimmed, Ipv4Problem.Prefix);
  }
  return { kind: Ipv4ValueKind.Network, address, prefix: prefix as Ipv4Prefix };
}

/** The string the route takes, with a network normalised to its network address. */
export function ipv4Wire(value: Ipv4Value): string {
  if (value.kind === Ipv4ValueKind.Address) return value.address;
  if (value.kind === Ipv4ValueKind.Network) {
    const network = networkAddressOf(value.address, value.prefix) ?? value.address;
    return `${network}/${value.prefix}`;
  }
  if (value.kind === Ipv4ValueKind.HostPort) {
    return value.port === null ? value.address : `${value.address}:${value.port}`;
  }
  return "";
}

/** The text the address input shows for a value. */
export function ipv4Draft(value: Ipv4Value): string {
  if (
    value.kind === Ipv4ValueKind.Address ||
    value.kind === Ipv4ValueKind.Network ||
    value.kind === Ipv4ValueKind.HostPort
  ) {
    return value.address;
  }
  if (value.kind === Ipv4ValueKind.Invalid) return value.text;
  return "";
}

/** The port input's text for a host:port value. */
export function ipv4PortDraft(value: Ipv4Value): string {
  return value.kind === Ipv4ValueKind.HostPort && value.port !== null ? String(value.port) : "";
}

/** A stable key for comparing two values without comparing object identity. */
export function ipv4ValueKey(value: Ipv4Value): string {
  if (value.kind === Ipv4ValueKind.Invalid) return `invalid:${value.text}`;
  return `${value.kind}:${ipv4Wire(value)}`;
}
