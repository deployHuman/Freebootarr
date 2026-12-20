/**
 * What a service is called, where its project lives, and which icon this app
 * ships for it.
 *
 * Two different questions, two different owners. The core catalogue
 * (`packages/core/src/discovery/catalogue.ts`) decides which ids a sweep can
 * report and what a probe answers to; this table is how the UI *presents* those
 * ids. A label that arrives from the server is a fallback for an id this table
 * has not learned yet — never a second name for one it already knows.
 *
 * So renaming a product, fixing its capitalisation or moving its homepage is one
 * edit here, and the icon is named by the same id, so an icon cannot drift from
 * the name it belongs to.
 */

export interface ServiceInfo {
  /** The catalogue id the scan, the providers and the integrations use. */
  readonly id: string;
  /** The product's own name, in its own capitalisation. */
  readonly name: string;
  /** The project's official home — not the address of this deployment. */
  readonly homepage: string;
  /** The product's web-UI route for creating a credential, when it has one. */
  readonly keyPagePath?: string;
  /** Other names the same product is published under. */
  readonly alsoKnownAs?: readonly string[];
  /** A file in `public/icons/services`, or null when no compatible bundled icon is used. */
  readonly icon: string | null;
}

export const SERVICES: readonly ServiceInfo[] = [
  {
    id: "jellyfin",
    name: "Jellyfin",
    homepage: "https://jellyfin.org",
    keyPagePath: "/web/#/dashboard/keys",
    icon: null,
  },
  {
    id: "emby",
    name: "Emby",
    homepage: "https://emby.media",
    icon: null,
  },
  {
    id: "plex",
    name: "Plex",
    homepage: "https://www.plex.tv",
    icon: null,
  },
  {
    id: "kodi",
    name: "Kodi",
    homepage: "https://kodi.tv",
    icon: null,
  },
  {
    id: "qbittorrent",
    name: "qBittorrent",
    homepage: "https://www.qbittorrent.org",
    icon: "qbittorrent.svg",
  },
  {
    id: "transmission",
    name: "Transmission",
    homepage: "https://transmissionbt.com",
    icon: "transmission.svg",
  },
  {
    id: "sabnzbd",
    name: "SABnzbd",
    homepage: "https://sabnzbd.org",
    icon: "sabnzbd.svg",
  },
  {
    id: "deluge",
    name: "Deluge",
    homepage: "https://deluge-torrent.org",
    icon: null,
  },
  {
    id: "aria2",
    name: "aria2",
    homepage: "https://aria2.github.io",
    icon: null,
  },
  {
    id: "rtorrent",
    name: "rTorrent",
    homepage: "https://rakshasa.github.io/rtorrent/",
    icon: null,
  },
  {
    id: "sonarr",
    name: "Sonarr",
    homepage: "https://sonarr.tv",
    icon: "sonarr.svg",
  },
  {
    id: "radarr",
    name: "Radarr",
    homepage: "https://radarr.video",
    icon: "radarr.svg",
  },
  {
    id: "lidarr",
    name: "Lidarr",
    homepage: "https://lidarr.audio",
    icon: "lidarr.svg",
  },
  {
    id: "prowlarr",
    name: "Prowlarr",
    homepage: "https://prowlarr.com",
    icon: "prowlarr.svg",
  },
  {
    id: "readarr",
    name: "Readarr",
    homepage: "https://readarr.com",
    icon: "readarr.svg",
  },
  {
    id: "seerr",
    name: "Seerr",
    homepage: "https://github.com/seerr-team/seerr",
    alsoKnownAs: ["Jellyseerr", "Overseerr"],
    icon: "seerr.svg",
  },
  {
    id: "jackett",
    name: "Jackett",
    homepage: "https://github.com/Jackett/Jackett",
    icon: null,
  },
];

const BY_ID = new Map(SERVICES.map((service) => [service.id, service]));

export function serviceInfo(id: string): ServiceInfo | null {
  return BY_ID.get(id) ?? null;
}

/** The product's name, or the caller's label while this table has not learned the id. */
export function serviceName(id: string, fallback: string = id): string {
  return BY_ID.get(id)?.name ?? fallback;
}

/** A path under `public/icons/services`, or null when no bundled icon is used. */
export function serviceIconSrc(id: string): string | null {
  const icon = BY_ID.get(id)?.icon ?? null;
  return icon === null ? null : `/icons/services/${icon}`;
}

export function serviceHomepage(id: string): string | null {
  return BY_ID.get(id)?.homepage ?? null;
}

/** The origin a discovered service answers on: `http://host:port`, no slash yet. */
export function serviceOrigin(host: string, port: number): string {
  return `http://${host}:${port}`;
}

/**
 * The product's own page for creating the credential a form asks for, built
 * from the base URL the form holds — so a scanned host keeps its port and a
 * reverse-proxied scheme, host or subpath stays what the person typed. A
 * product with no known route yields null rather than a guessed path.
 */
export function serviceKeyPageUrl(id: string, baseUrl: string): string | null {
  const path = BY_ID.get(id)?.keyPagePath;
  if (path === undefined) return null;
  const trimmed = baseUrl.trim();
  if (trimmed.length === 0) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const basePath = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${basePath}${path}`;
}
