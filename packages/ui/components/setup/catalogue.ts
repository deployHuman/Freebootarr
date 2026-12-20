import type {
  DiscoverableApp,
  MediaServerImplementation,
  ProviderImplementation,
} from "../../lib/types";
import { serviceName } from "../../lib/services";
import type { ArrImportKind } from "../../lib/types";
import { parseDiscoveredAddress, type DiscoveredTarget } from "./AddDiscovered";

/**
 * Which section of the picker a kind belongs in. The **apps** come from
 * `GET /api/setup/discoverable` — this list used to be typed here "mirroring the
 * server's catalogue", and it had already drifted: it could not offer Sonarr,
 * Radarr or Lidarr, and it offered `emby`, which is an outcome of the Jellyfin
 * probe rather than an entry of its own.
 */
export const PICKER_SECTIONS: readonly { kind: DiscoverableApp["kind"]; label: string }[] = [
  { kind: "media-server", label: "Media servers" },
  { kind: "download-client", label: "Download clients" },
  { kind: "manager", label: "Migration — import an *arr's settings" },
];

/** The *arr managers whose settings this build can import. */
export const ARR_IMPORT_KINDS = ["sonarr", "radarr", "lidarr", "prowlarr"] as const;

export function isArrImportKind(value: string): value is ArrImportKind {
  return (ARR_IMPORT_KINDS as readonly string[]).includes(value);
}

/** Why a known media-server implementation cannot be built. */
export function unavailableReasonText(reason: string | null): string {
  return reason === "transport-not-supported"
    ? "not supported in this build."
    : "no adapter in this build.";
}

/**
 * Why a catalogue entry cannot be picked. A disabled checkbox with no sentence
 * is indistinguishable from a broken one, so the reason is rendered next to it
 * and tied to the input with `aria-describedby`.
 */
export function unpickableReason(
  app: DiscoverableApp,
  implementation: MediaServerImplementation | null,
): string {
  const name = serviceName(app.id, app.label);
  if (app.kind === "manager") {
    return `${name} is recognised, but this build cannot import from it yet.`;
  }
  if (app.kind === "download-client") {
    return `${name} is recognised, but this build has no working adapter for it yet.`;
  }
  if (implementation === null) {
    return `${name} is recognised, but this build cannot store a connection to it yet.`;
  }
  return `${name} is recognised, but ${unavailableReasonText(implementation.unavailableReason)}`;
}

/** The same sentence for the hover title, which browsers do not show on a disabled input. */
export function unpickableTitle(
  app: DiscoverableApp,
  implementation: MediaServerImplementation | null,
): string {
  if (app.kind === "media-server" && implementation === null) {
    return `${serviceName(app.id, app.label)} is recognised, but this build has no adapter to store a connection to it yet.`;
  }
  return unpickableReason(app, implementation);
}

/** A typed address as a panel target, or null while it is not an address yet. */
export function manualTarget(
  app: DiscoverableApp,
  value: string,
): (DiscoveredTarget & { baseUrl: string }) | null {
  const parsed = parseDiscoveredAddress(value);
  if (parsed === null) return null;
  return {
    host: parsed.host,
    port: parsed.port,
    baseUrl: parsed.baseUrl,
    app: app.id,
    label: serviceName(app.id, app.label),
  };
}

/** What a picked app's panel needs to know about the build's adapters. */
export interface AppCatalogueState {
  readonly adapters: readonly ProviderImplementation[] | null;
  readonly adapterError: string | null;
  readonly mediaServers: readonly MediaServerImplementation[] | null;
  readonly mediaServerError: string | null;
}

/**
 * Why a picked app cannot open its panel yet, or null when it can.
 *
 * One function instead of the same nested conditions inside the picker's map:
 * the order matters (a catalogue that failed to load is not the same as one that
 * has no adapter), and it is the only reason a picked row stays disabled.
 */
export function addBlocker(
  app: DiscoverableApp,
  target: DiscoveredTarget | null,
  state: AppCatalogueState,
): string | null {
  const name = serviceName(app.id, app.label);
  if (app.kind === "download-client") {
    if (state.adapterError !== null) {
      return `This build's client adapters could not be read: ${state.adapterError}`;
    }
    if (state.adapters === null) return "Checking this build's adapters…";
    const implementation = state.adapters.find((entry) => entry.id === app.id) ?? null;
    if (implementation === null) return `This build has no adapter for ${name} yet.`;
    if (!implementation.available) {
      return `${name} is listed but this build cannot configure it yet${
        implementation.unavailableReason === null
          ? "."
          : `: ${implementation.unavailableReason}`
      }`;
    }
  } else if (app.kind === "media-server") {
    if (state.mediaServerError !== null) {
      return `This build's media-server adapters could not be read: ${state.mediaServerError}`;
    }
    if (state.mediaServers === null) return "Checking this build's media-server adapters…";
    const mediaServer = state.mediaServers.find((entry) => entry.id === app.id) ?? null;
    if (mediaServer === null) return `This build has no adapter for ${name} yet.`;
    if (!mediaServer.available) {
      return `${name} is recognised, but ${unavailableReasonText(mediaServer.unavailableReason)}`;
    }
  } else {
    return null;
  }
  return target === null ? "Enter the address or local name this server can reach." : null;
}
