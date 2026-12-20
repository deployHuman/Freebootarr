/**
 * Finding what else is on the network, one probe at a time.
 *
 * The rule this module exists for: **the port is a hint, the body is the
 * evidence.** The defaults collide badly — 8080 is qBittorrent, SABnzbd *and*
 * Kodi; 8096 is Jellyfin *and* Emby; 9090 and 9091 are Kodi and Transmission one
 * digit apart — so a single open port must never become a proposal. A candidate
 * exists only when a probe **identified** a product: one `confirm` fingerprint,
 * or two independent `hint`s. An answer nothing could name is a
 * `DiscoveryAnswer`, not three guesses.
 *
 * Adding a client is a data edit plus one probe function. Nothing here knows what
 * a "Sonarr" is; the catalogue does.
 *
 * Three layers, and only the first is privileged:
 *
 * 1. **Transport** — `fetch` for HTTP, and a `net.Socket` for SCGI, which is how
 *    rTorrent answers XML-RPC; UDP beacons are the third. Pure Node: `-sT` needs
 *    no capability, and nmap gates its SYN scan on `euid == 0` rather than on
 *    `CAP_NET_RAW`, so the default stays pure Node; the bundled naabu backend is
 *    an opt-in SYN path, not an identification dependency.
 * 2. **Probe** — a pure function over what came back, so a test feeds it a
 *    recorded payload and needs no network.
 * 3. **Ranker** — merges evidence, dedupes, requires two signals.
 */

/** How much of a response body a probe keeps. One bound for every transport. */
export const BODY_PREFIX_BYTES = 4_096;

/** One request in a probe's list: where to send it, and how. */
export interface ProbeRequest {
  readonly path: string;
  /** Defaults to `GET`. */
  readonly verb?: "POST" | undefined;
  /** JSON body for a `POST` request. */
  readonly body?: string | undefined;
}

/** What a single probe managed to observe. */
export interface ProbeObservation {
  readonly open: boolean;
  /** The HTTP status, when the transport was HTTP. */
  readonly status?: number | undefined;
  /** A body prefix, bounded by the transport. */
  readonly body?: string | undefined;
  /** Response headers worth keeping: the identifying ones only. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** The error code when the probe failed, so "refused" and "filtered" differ. */
  readonly failure?: string | undefined;
}

/** The identifying evidence one probe contributes. */
export interface Evidence {
  /** The app this evidence names. */
  readonly app: string;
  /** What was seen, in a sentence a person can read. */
  readonly seen: string;
  /**
   * The path prefix the evidence was found under, when the app is mounted at
   * `/sonarr` rather than at the root. Import and links must keep it.
   */
  readonly basePath?: string;
  /**
   * How much this observation proves on its own.
   *
   * `confirm` is a response that **names the product**: a `ProductName`, a plain
   * `"Jellyfin Server"`, a login page titled `Login - Lidarr`, a `Server` header
   * or auth realm that says Transmission, a version payload whose shape is the
   * product's own. `hint` narrows the field without naming anything: a bare
   * `403`, a redirect, a JSON-RPC envelope that says "not authenticated". One
   * `confirm` confirms; `hint`s need a second, independent one.
   */
  readonly strength: "confirm" | "hint";
}

/**
 * One app's identifying probe.
 *
 * `path` is the request per transport: an HTTP path for `http`, the datagram to
 * send for `udp-beacon`, and the XML-RPC body for `scgi`. `identify` receives
 * only what travelled back, so it is pure.
 */
export interface AppProbe {
  /** Stable id: the app, not the product line. `jellyfin`, `qbittorrent`, … */
  readonly id: string;
  readonly label: string;
  /** Which section of the wizard's manual fallback names it. */
  readonly kind: "media-server" | "download-client" | "manager";
  /** Ports to try, in the order worth trying. Never authoritative. */
  readonly ports: readonly number[];
  /**
   * `http` and `udp-beacon` cover the documented protocols; `scgi` is a raw
   * socket carrying an XML-RPC call, which rTorrent speaks and neither of the
   * other two can.
   */
  readonly transport: "http" | "udp-beacon" | "scgi";
  /** HTTP path, UDP datagram, or — for `scgi` — the XML-RPC request body. */
  readonly path: string;
  /**
   * The HTTP verb for the `http` transport. JSON-RPC answers a POST body and
   * not a query string, so Kodi, aria2 and Deluge say so here.
   */
  readonly verb?: "POST" | undefined;
  /** The request body for a `POST` probe, sent as `application/json`. */
  readonly body?: string | undefined;
  /**
   * More requests to try at the same port, for a product whose API version is
   * not stable across releases: the *arr family answers `/api/v3/…` or
   * `/api/v1/…` depending on the product and its age — or for a probe that
   * checks a page after an API. When present it is the complete ordered list and
   * `path` repeats its first entry. A bare string uses the probe's `verb` and
   * `body`; an object carries its own, so one probe can POST to its API and GET
   * its login page.
   */
  readonly paths?: readonly (string | ProbeRequest)[] | undefined;
  /**
   * The app ids this probe may name, primary first. Defaults to `[id]`.
   *
   * Jellyfin and Emby answer the same endpoint, so one probe names both; this
   * is the single home for that fact, and the manual picker derives an entry
   * per id from it instead of a second hand-typed list.
   */
  readonly identifies?: readonly string[] | undefined;
  /**
   * Reads the response and returns evidence, or null when this is not that app.
   *
   * **Never throws**: a probe sees whatever a stranger's server sends, so a
   * malformed body is "not this app", not a crash that ends a scan.
   */
  identify(observation: ProbeObservation): Evidence | null;
}

/**
 * A host and port that answered while no probe could name it.
 *
 * Its own type, not a candidate with a blank name: a router or a printer's admin
 * page is a real observation, and reporting it as three services because three
 * probes happen to share the port is a lie. The UI shows these as one
 * "answered, not identified" line.
 */
export interface DiscoveryAnswer {
  readonly host: string;
  readonly port: number;
  /** The HTTP status, when the answer was HTTP. */
  readonly status?: number | undefined;
  /** The `Server` header when one was sent; a hint, never identification. */
  readonly server?: string | undefined;
}

/** One host and port that a probe identified, and the evidence that named it. */
export interface DiscoveryCandidate {
  readonly host: string;
  readonly port: number;
  readonly app: string;
  readonly label: string;
  readonly kind: AppProbe["kind"];
  /** Every signal that fired, so the confidence is auditable rather than a number. */
  readonly evidence: readonly Evidence[];
  /**
   * `confirmed` needs two independent product identifications; one is
   * `possible`, which the wizard shows separately and never pre-fills a
   * connection from. The port is never one of the two.
   */
  readonly confidence: "confirmed" | "possible";
  /** The path prefix the app was found under, when it is not mounted at the root. */
  readonly basePath?: string;
}
