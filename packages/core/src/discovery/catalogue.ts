/**
 * The catalogue: one entry per app we can recognise.
 *
 * Each `identify` is deliberately narrow. It looks for the exact shape that app
 * returns and nothing more, because the alternative — a fuzzy "looks like a media
 * server" — is how a wizard pre-fills a connection to the wrong product.
 *
 * Two of these need a note:
 *
 * - **qBittorrent** does not expose a version endpoint anonymously; only
 *   `auth/login` is public and everything else hits `isAuthNeeded()`. So the
 *   fingerprint is the login page, which is still distinctive.
 * - **Kodi** ships its web server **disabled**, so an 8080 answer is far more
 *   likely qBittorrent or SABnzbd. Kodi is recognised only by the JSON-RPC ping,
 *   which cannot answer unless someone turned the server on.
 *
 * Ports are hints. `8080` appears three times on purpose.
 *
 * ## What was verified, and against what (2026-12-05)
 *
 * Every endpoint below was read from a source, not guessed at. Where a vendor
 * publishes no reference, the source is named and the claim is weaker:
 *
 * - **Prowlarr / Readarr / Lidarr** — `<repo>/develop/src/<Product>.Api.V1/
 *   openapi.json`, which declares `GET /api/v1/system/status` and a
 *   `SystemResource` with `appName`; the same file's `servers` block gives the
 *   default ports 9696 / 8787 / 8686. **Sonarr and Radarr** answer `/api/v3/`
 *   (`Sonarr.Api.V5/openapi.json`, `Radarr.Api.V3/openapi.json`), so the manager
 *   helper tries both versions and lets `appName` decide. Sonarr's `develop`
 *   branch has already moved to `/api/v5/system/status`; that version is not
 *   probed here, and adding it is one entry in `ARR_STATUS_PATHS`.
 * - **Seerr / Jellyseerr / Overseerr** — `seerr-team/seerr/develop/
 *   seerr-api.yml`, servers `{server}/api/v1`, `GET /status` with `security: []`
 *   and a body carrying `version` and `commitTag`. The three names are one
 *   codebase now (the old Jellyseerr repository redirects to `seerr-team/seerr`),
 *   and the body has **no `appName`**, so the evidence is the field combination
 *   and the probe reports the family rather than inventing a product. The
 *   Overseerr spec (`sct/overseerr/develop/overseerr-api.yml`) declares the same
 *   base path and the same status fields.
 * - **Plex** — `GET /identity` is unauthenticated (`security: []`) and answers a
 *   `MediaContainer` with `machineIdentifier`, `version`, `claimed` and `size`.
 *   The shape is from `LukasParke/plex-api-spec` (a community-maintained OpenAPI
 *   for the Plex Media Server), because Plex publishes no HTTP reference of its
 *   own; the port 32400 is from Plex's own support article 201543147. The probe
 *   accepts the XML document and the JSON form the spec documents, because our
 *   `Accept` header asks for JSON first and Plex honours it.
 * - **rTorrent** — `system.client_version ≫ string ‹version›` from
 *   `rtorrent-community/rtorrent-docs`, `docs/include-cmd-system.rst`; the SCGI
 *   framing is the protocol document at python.ca/scgi/protocol.txt. Port 5000
 *   is a convention that the sample `rtorrent.rc` comments out, so a bare open
 *   port on 5000 is only ever `possible`; the version reply is what confirms it.
 * - **Jackett** — the API needs a key, but the Login page does not:
 *   `UIController.Login` is `[AllowAnonymous]` and serves
 *   `src/Jackett.Common/Content/login.html`, whose `<title>Jackett</title>` and
 *   `jacket_medium.png` logo are the identity. There is one honest limit: with no
 *   admin password configured, `SecurityService.CheckAuthorised("")` returns
 *   true and the same route redirects instead of serving the page, so a default
 *   install identifies nothing and is not proposed. The route's
 *   `cookiesChecked=1` query skips the cookie test it would otherwise redirect
 *   to. Port 9117 from `src/Jackett.Common/Models/Config/ServerConfig.cs`.
 *
 * ## The second pass (2026-12-07)
 *
 * - **Jellyfin / Emby** also answer `GET /System/Ping` with the plain text
 *   `"Jellyfin Server"` / `"Emby Server"`, which names the product even when the
 *   public info body does not.
 * - **The \*arr family** protects `/` and every API path once authentication is
 *   on, but `GET /login` is anonymous and titles itself `Login - Lidarr`; that is
 *   the cheap identity, with `appName` as the confirming one when auth is off.
 * - **qBittorrent** names itself on the login page and refuses its non-public API
 *   with `403`; the title confirms, the refusal is a second hint.
 * - **Deluge** answers a JSON-RPC envelope (`Not authenticated`, or the quiet
 *   `{"result": false}` from `auth.check_session`) and titles its login page.
 * - **aria2** answers `system.listMethods` without the RPC token, even when
 *   `--rpc-secret` is set.
 * - **Transmission** names itself in `Server` and in its auth realm before the
 *   `409` is ever reached.
 *
 * A service installed under its own name (`/sabnzbd`, `/sonarr`) is found by the
 * sweep's single prefixed retry; the catalogue does not carry a second copy of
 * every path.
 */

import { isRecord } from "../json.js";
import { BODY_PREFIX_BYTES } from "./types.js";
import type { AppProbe, Evidence, ProbeObservation, ProbeRequest } from "./types.js";

/** A body prefix is enough to match on and bounded by the transport. */
function text(observation: ProbeObservation): string {
  return (observation.body ?? "").slice(0, BODY_PREFIX_BYTES);
}

function json(observation: ProbeObservation): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text(observation));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** A string field from a stranger's JSON, or `""` when it is anything else. */
function str(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function header(observation: ProbeObservation, name: string): string {
  const headers = observation.headers ?? {};
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return "";
}

export interface AppDefinition {
  readonly id: string;
  readonly label: string;
  readonly kind: AppProbe["kind"];
  readonly ports: readonly number[];
  readonly transport: AppProbe["transport"];
  readonly path: string;
  /** The HTTP verb for the `http` transport; JSON-RPC needs POST. */
  readonly verb?: AppProbe["verb"];
  /** The request body a `POST` probe sends, as JSON. */
  readonly body?: AppProbe["body"];
  /** Complete ordered request list; a string uses this probe's verb and body. */
  readonly paths?: readonly (string | ProbeRequest)[] | undefined;
  /** App ids this probe may name, primary first. Defaults to `[id]`. */
  readonly identifies?: readonly string[] | undefined;
  identify(observation: ProbeObservation): Evidence | null;
}

/**
 * Jellyfin and Emby answer the same public endpoint, and Emby's documentation says
 * that endpoint requires authentication while its observed behaviour often does
 * not. So a `ProductName` is authoritative and anything else is reported as
 * "Jellyfin or Emby" — an honest uncertainty rather than a coin flip.
 */
const jellyfin: AppDefinition = {
  id: "jellyfin",
  label: "Jellyfin",
  kind: "media-server",
  ports: [8096, 8920],
  transport: "http",
  path: "/System/Info/Public",
  // `/System/Ping` answers a plain `"Jellyfin Server"` / `"Emby Server"`, which
  // names the product even when the public info body does not.
  paths: ["/System/Info/Public", "/System/Ping"],
  // Emby answers the same endpoint and is the same product shape, so one probe
  // names both. The picker reads these ids, which is why Emby no longer needs an
  // entry of its own.
  identifies: ["jellyfin", "emby"],
  identify(observation) {
    // The ping answers a plain `"Jellyfin Server"` / `"Emby Server"`, so it is
    // checked before the JSON body that may not be JSON at all.
    const document = text(observation).trim();
    const ping = /^"?(Jellyfin|Emby) Server"?$/.exec(document);
    if (ping !== null) {
      const name = ping[1] ?? "";
      return {
        app: name.toLowerCase() === "emby" ? "emby" : "jellyfin",
        seen: `/System/Ping answered ${name} Server`,
        strength: "confirm",
      };
    }
    const body = json(observation);
    if (body === null) return null;
    const product = str(body, "ProductName");
    const version = str(body, "Version");
    if (/jellyfin/i.test(product)) {
      return {
        app: "jellyfin",
        seen: `/System/Info/Public named Jellyfin ${version}`.trim(),
        strength: "confirm",
      };
    }
    if (/emby/i.test(product)) {
      return {
        app: "emby",
        seen: `/System/Info/Public named Emby ${version}`.trim(),
        strength: "confirm",
      };
    }
    const serverName = str(body, "ServerName");
    if (str(body, "Id").length > 0 && serverName.length > 0) {
      // The endpoint answered as a media server but did not name itself.
      return {
        app: "jellyfin",
        seen: `/System/Info/Public answered "${serverName}" without a product name`,
        strength: "hint",
      };
    }
    return null;
  },
};

const qbittorrent: AppDefinition = {
  id: "qbittorrent",
  label: "qBittorrent",
  kind: "download-client",
  ports: [8080, 8081],
  transport: "http",
  // Two independent hints, because neither is proof on its own: its API refuses
  // any non-public call without a session, and its login page names the product.
  // Two agreeing hints confirm; one alone stays `possible`.
  path: "/api/v2/app/webapiVersion",
  paths: ["/api/v2/app/webapiVersion", "/"],
  identify(observation) {
    // With authentication disabled the version is readable, and the path is
    // qBittorrent's own: a string such as `2.11.2` here is a confirming signal.
    const body = text(observation).trim();
    if (observation.status === 200 && /^\d+\.\d+/.test(body)) {
      return {
        app: "qbittorrent",
        seen: `/api/v2/app/webapiVersion answered ${body.slice(0, 32)}`,
        strength: "confirm",
      };
    }
    // A session is required for every non-public API call.
    if (observation.status === 403) {
      return {
        app: "qbittorrent",
        seen: "the API refused the call without a session",
        strength: "hint",
      };
    }
    // The word anywhere is not evidence: a catch-all page that echoes the
    // requested path contains it too. The login page's <title> is the product's
    // own (``qBittorrent WebUI`` on current builds, translated wrappers aside).
    if (/<title>[^<]*\bqBittorrent\b[^<]*<\/title>/i.test(body)) {
      return {
        app: "qbittorrent",
        seen: "the login page title names qBittorrent",
        strength: "confirm",
      };
    }
    return null;
  },
};

/**
 * Transmission is the most distinctive of the lot: an unauthenticated RPC call is
 * answered with **409** and an `X-Transmission-Session-Id` header, which nothing
 * else does.
 */
const transmission: AppDefinition = {
  id: "transmission",
  label: "Transmission",
  kind: "download-client",
  ports: [9091],
  transport: "http",
  path: "/transmission/rpc",
  identify(observation) {
    if (observation.status === 409 && header(observation, "x-transmission-session-id").length > 0) {
      return {
        app: "transmission",
        seen: "the RPC endpoint answered 409 with a session id",
        strength: "confirm",
      };
    }
    // The 409 only happens once the request is allowed. A default install
    // refuses a LAN address first (403) and a password-protected one answers 401
    // — and both still name the product, in `Server` and in the auth realm.
    if (/\btransmission\b/i.test(header(observation, "server"))) {
      return {
        app: "transmission",
        seen: "the Server header names Transmission",
        strength: "confirm",
      };
    }
    if (/realm="?transmission"?/i.test(header(observation, "www-authenticate"))) {
      return {
        app: "transmission",
        seen: "the auth realm names Transmission",
        strength: "confirm",
      };
    }
    return null;
  },
};

const sabnzbd: AppDefinition = {
  id: "sabnzbd",
  label: "SABnzbd",
  kind: "download-client",
  ports: [8080, 8081],
  transport: "http",
  path: "/api?mode=version&output=json",
  identify(observation) {
    const body = json(observation);
    if (body === null) return null;
    // 5.x answers `{"version": "5.1.3"}`; older builds wrapped it in an array.
    // Both are SABnzbd's own shape, and `mode=version` is one of the two calls
    // its key check exempts.
    const version: unknown = Array.isArray(body.version) ? body.version[0] : body.version;
    if (typeof version === "string" && /^\d+\./.test(version)) {
      return { app: "sabnzbd", seen: `/api answered version ${version}`, strength: "confirm" };
    }
    return null;
  },
};

/**
 * Deluge's web UI answers a JSON-RPC envelope whether or not there is a session:
 * an unauthenticated call comes back with `{"result": null, "error": {"message":
 * "Not authenticated", "code": 1}}`. That message is a hint — another JSON-RPC
 * server could say the same — and the page title is the second one.
 */
const DELUGE_AUTH_CALL = JSON.stringify({ method: "auth.check_session", params: [], id: 1 });

const deluge: AppDefinition = {
  id: "deluge",
  label: "Deluge",
  kind: "download-client",
  ports: [8112],
  transport: "http",
  path: "/json",
  verb: "POST",
  body: DELUGE_AUTH_CALL,
  // The API is a POST; the login page is a plain GET, so each request carries
  // its own verb rather than inheriting the probe's.
  paths: [{ path: "/json", verb: "POST", body: DELUGE_AUTH_CALL }, "/"],
  identify(observation) {
    const body = json(observation);
    if (body !== null) {
      const error = isRecord(body.error) ? body.error : null;
      const message = error === null ? "" : str(error, "message");
      if (/not authenticated/i.test(message)) {
        return {
          app: "deluge",
          seen: "the JSON API answered \"Not authenticated\"",
          strength: "hint",
        };
      }
      // `auth.check_session` answers `{"result": false, "error": null}` instead
      // of refusing; that is the same fact stated quietly.
      if (body.result === false && error === null) {
        return { app: "deluge", seen: "the JSON API reported no session", strength: "hint" };
      }
      return null;
    }
    // The title, not the word: a catch-all page echoes the path we asked for.
    if (/<title>[^<]*\bDeluge\b[^<]*<\/title>/i.test(text(observation))) {
      return { app: "deluge", seen: "the login page title names Deluge", strength: "confirm" };
    }
    return null;
  },
};

/**
 * aria2 has no web UI, only JSON-RPC. `system.listMethods` is the one call it
 * answers without the RPC token, even when `--rpc-secret` is set, so a default
 * install cannot hide behind its own secret. A GET with the method in the query
 * is the documented form for this call.
 */
const aria2: AppDefinition = {
  id: "aria2",
  label: "aria2",
  kind: "download-client",
  ports: [6800],
  transport: "http",
  path: "/jsonrpc?method=system.listMethods&id=freebootarr",
  identify(observation) {
    const body = json(observation);
    if (body === null) return null;
    const methods = Array.isArray(body.result) ? body.result : [];
    const aria = methods.find(
      (method): method is string => typeof method === "string" && method.startsWith("aria2."),
    );
    if (aria !== undefined) {
      return {
        app: "aria2",
        seen: `the JSON-RPC method list carries ${aria}`,
        strength: "confirm",
      };
    }
    return null;
  },
};

/**
 * Kodi's JSON-RPC ping. It answers `"pong"` and nothing else does at that shape,
 * but the web server ships **disabled**, so silence here means "Kodi is not
 * reachable this way", never "no Kodi".
 */
const KODI_PING_CALL = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "JSONRPC.Ping",
});

const kodi: AppDefinition = {
  id: "kodi",
  label: "Kodi",
  kind: "media-server",
  ports: [8080, 8081],
  transport: "http",
  path: "/jsonrpc",
  verb: "POST",
  body: KODI_PING_CALL,
  identify(observation) {
    const body = json(observation);
    if (body === null) return null;
    if (body.result === "pong" || body.result === "OK") {
      return { app: "kodi", seen: "JSONRPC.Ping answered pong", strength: "confirm" };
    }
    return null;
  },
};

/**
 * The \*arr managers share one response shape — `system/status` answers
 * `appName` — but not one API version. Lidarr, Readarr and Prowlarr answer
 * `/api/v1/`; Sonarr and Radarr answer `/api/v3/`; a stranger's build may be
 * either. So every manager probe tries both versions and `appName` alone decides
 * which product it is. The versions are named once, here, rather than copied
 * into five probes.
 */
const ARR_STATUS_PATHS = ["/api/v3/system/status", "/api/v1/system/status"] as const;

const arrManager = (id: string, label: string, ports: readonly number[]): AppDefinition => ({
  id,
  label,
  kind: "manager",
  ports,
  transport: "http",
  path: ARR_STATUS_PATHS[0],
  // The login page is the anonymous one: with authentication on, `/` redirects
  // and both API paths answer 401. Its title names the product on every build
  // ("Login - Lidarr"). `appName` is the confirming signal, and only answers
  // when the install has authentication disabled.
  paths: [...ARR_STATUS_PATHS, "/login"],
  identify(observation) {
    const body = json(observation);
    if (body !== null) {
      const name = str(body, "appName");
      if (name.toLowerCase() === id) {
        return { app: id, seen: `system/status named ${name}`, strength: "confirm" };
      }
    }
    const title = new RegExp(`<title>[^<]*\\b${label}\\b[^<]*</title>`, "i").test(
      text(observation),
    );
    if (title) {
      return { app: id, seen: `the login page title names ${label}`, strength: "confirm" };
    }
    return null;
  },
});

/** The version call, as the body of one SCGI exchange. */
const RTORRENT_VERSION_CALL =
  '<?xml version="1.0"?><methodCall><methodName>system.client_version</methodName><params></params></methodCall>';

/**
 * rTorrent has no HTTP at all: it speaks XML-RPC over SCGI, a raw socket.
 * `system.client_version` returns the dotted client version, and a successful
 * `<methodResponse>` carrying a value is the only proof — a fault, a CGI error
 * page and an open port are all "not necessarily this app".
 *
 * The port is a convention rather than a default (the sample `rtorrent.rc`
 * comments it out), so a silent 5000 stays `possible`; only the version reply
 * confirms.
 */
const rtorrent: AppDefinition = {
  id: "rtorrent",
  label: "rTorrent",
  kind: "download-client",
  ports: [5000],
  transport: "scgi",
  path: RTORRENT_VERSION_CALL,
  identify(observation) {
    const body = text(observation);
    // A fault is an answer to the call but not an identification: its struct
    // carries strings too, so it has to be excluded before looking for values.
    if (!/<methodResponse[\s>]/i.test(body) || /<fault[\s>]/i.test(body)) return null;
    const value = /<value>\s*<(string|int|i4|i8)>\s*([^<]{1,64})<\/\1>/i.exec(body);
    const version = (value?.[2] ?? "").trim();
    if (version.length === 0) return null;
    return {
      app: "rtorrent",
      seen: `system.client_version answered ${version} over SCGI`,
      strength: "confirm",
    };
  },
};

/**
 * Plex's identity document: unauthenticated, and the only two attributes we
 * require are `machineIdentifier` and `version`. Plex serves it as XML on a
 * plain request; the community OpenAPI documents the same fields as a JSON
 * `MediaContainer` object, and our HTTP probe asks for JSON first, so both
 * forms are read.
 */
const plex: AppDefinition = {
  id: "plex",
  label: "Plex",
  kind: "media-server",
  ports: [32400],
  transport: "http",
  path: "/identity",
  identify(observation) {
    const parsed = json(observation);
    if (parsed !== null) {
      const container = isRecord(parsed.MediaContainer) ? parsed.MediaContainer : parsed;
      const machine = str(container, "machineIdentifier");
      const version = str(container, "version");
      if (machine.length > 0 && version.length > 0) {
        return { app: "plex", seen: `/identity named Plex ${version}`, strength: "confirm" };
      }
      return null;
    }

    const document = /<MediaContainer\b([^>]*)>/i.exec(text(observation));
    if (document === null) return null;
    const attributes = document[1] ?? "";
    const machine = /\bmachineIdentifier\s*=\s*"([^"]+)"/i.exec(attributes)?.[1] ?? "";
    const version = /\bversion\s*=\s*"([^"]+)"/i.exec(attributes)?.[1] ?? "";
    if (machine.length === 0 || version.length === 0) return null;
    return { app: "plex", seen: `/identity named Plex ${version}`, strength: "confirm" };
  },
};

/**
 * Seerr, Jellyseerr and Overseerr are one codebase now, and `/api/v1/status`
 * names none of them: there is no `appName`. The evidence is therefore the field
 * combination — a `version` string beside a `commitTag` string, a field the
 * \*arr family does not have — and the probe reports the family rather than
 * guessing a product. A body that carries `appName` is somebody else.
 */
const seerr: AppDefinition = {
  id: "seerr",
  label: "Seerr / Jellyseerr / Overseerr",
  kind: "manager",
  ports: [5055],
  transport: "http",
  path: "/api/v1/status",
  identify(observation) {
    const body = json(observation);
    if (body === null) return null;
    if (str(body, "appName").length > 0) return null;
    const version = str(body, "version");
    const commitTag = str(body, "commitTag");
    if (version.length === 0 || commitTag.length === 0) return null;
    return {
      app: "seerr",
      seen: `/api/v1/status answered version ${version} with a commitTag and no appName`,
      strength: "confirm",
    };
  },
};

/**
 * Jackett's API requires a key, so the only anonymous body is the Login page.
 * It is served with a password configured and skipped without one, which means
 * this probe can only ever produce `possible` on a default install; the port
 * signal is still honest, and a protected install confirms.
 *
 * Both markers are required because each is cheap to find on its own: the title
 * alone could be any page, and the logo filename is Jackett's own (including its
 * misspelling), but together they are the page's identity.
 */
const jackett: AppDefinition = {
  id: "jackett",
  label: "Jackett",
  kind: "manager",
  ports: [9117],
  transport: "http",
  path: "/UI/Login?cookiesChecked=1",
  identify(observation) {
    const body = text(observation);
    if (!/<title>\s*Jackett\s*<\/title>/i.test(body) || !/jacket_medium\.png/i.test(body)) return null;
    return { app: "jackett", seen: "the Login page names Jackett", strength: "confirm" };
  },
};

export const APP_PROBES: readonly AppDefinition[] = [
  jellyfin,
  plex,
  transmission,
  sabnzbd,
  qbittorrent,
  deluge,
  aria2,
  kodi,
  arrManager("sonarr", "Sonarr", [8989]),
  arrManager("radarr", "Radarr", [7878]),
  arrManager("lidarr", "Lidarr", [8686]),
  arrManager("prowlarr", "Prowlarr", [9696]),
  arrManager("readarr", "Readarr", [8787]),
  seerr,
  jackett,
  rtorrent,
];

/**
 * Every port any probe would try, deduplicated and sorted.
 *
 * This is the sweep's port list: bounded by the catalogue rather than by a
 * setting, so adding an app cannot silently widen what a scan touches.
 */
export const PROBE_PORTS: readonly number[] = [
  ...new Set(APP_PROBES.flatMap((probe) => probe.ports)),
].sort((left, right) => left - right);

/** The probes that would try a given port, so a scan only sends what may answer. */
export function probesForPort(port: number): readonly AppDefinition[] {
  return APP_PROBES.filter((probe) => probe.ports.includes(port));
}

/** The display name for an app a probe named: a secondary app is spelled from its id. */
export function labelFor(probe: AppProbe, app: string): string {
  if (app === probe.id) return probe.label;
  return app.length === 0 ? app : `${app.charAt(0).toUpperCase()}${app.slice(1)}`;
}

/** The apps the manual fallback may offer, for a form that mirrors the catalogue. */
export function discoverableApps(): readonly {
  id: string;
  label: string;
  kind: AppProbe["kind"];
}[] {
  const apps: { id: string; label: string; kind: AppProbe["kind"] }[] = [];
  const seen = new Set<string>();
  for (const probe of APP_PROBES) {
    // One entry per app, not per probe. A probe that names two apps contributes
    // both with its own kind, so a picker cannot list an app the catalogue has
    // never heard of, nor miss one it can name.
    for (const id of [probe.id, ...(probe.identifies ?? [])]) {
      if (seen.has(id)) continue;
      seen.add(id);
      apps.push({ id, label: labelFor(probe, id), kind: probe.kind });
    }
  }
  return apps;
}
