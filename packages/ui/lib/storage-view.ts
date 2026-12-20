/**
 * How a discovered file server is *presented* — the vendor's name, the mark this
 * app ships for it, and the one-line summary of what it offers.
 *
 * Presentation only: no probe, no plan, nothing that decides whether a device is
 * mountable. The server owns those facts, and `lib/types.ts` owns their shape.
 * Two screens show a device (the Folders step's Network storage tab and
 * `/storage`), so the labels and the "7 SMB · 1 NFS" sentence live here rather
 * than in either of them — the second copy is where "Synology · Synology DSM"
 * came from.
 */

import type {
  StorageDeviceView,
  StorageProtocol,
  StoragePurpose,
  StorageShareView,
  VisibleStorageMount,
} from "./types";
import { initialsOf } from "../components/scan/ServiceIcon";

export interface StorageVendor {
  /** What the row prints when the scan named the vendor. */
  readonly label: string;
  /** A file under `public/icons/storage`, or null to draw a monogram instead. */
  readonly icon: string | null;
}

/**
 * The vendor ids the catalogue can produce. `generic` is a real answer — a host
 * that answered SMB and named nothing — not a fallback for an unknown id.
 */
export const STORAGE_VENDORS: Readonly<Record<string, StorageVendor>> = {
  truenas: { label: "TrueNAS", icon: "truenas.svg" },
  // No licensed mark exists to bundle; see public/icons/storage/NOTICE.md.
  synology: { label: "Synology", icon: null },
  generic: { label: "File server", icon: "file-server.svg" },
};

export function vendorLabelOf(vendor: string | undefined): string | null {
  if (vendor === undefined || vendor.trim() === "") return null;
  return STORAGE_VENDORS[vendor]?.label ?? vendor;
}

/** The bundled mark, or null when the UI must draw its own chip. */
export function vendorIconSrcOf(vendor: string | undefined): string | null {
  const icon = vendor === undefined ? null : STORAGE_VENDORS[vendor]?.icon ?? null;
  return icon === null ? null : `/icons/storage/${icon}`;
}

/** What a chip prints when no mark is bundled: `Synology` → `SY`. */
export function vendorChipOf(vendor: string | undefined): string {
  return initialsOf(vendorLabelOf(vendor) ?? "NAS");
}

/**
 * The brand and the product on one line, said once: `Synology DSM` rather than
 * `Synology · Synology DSM`, and `TrueNAS · SCALE` where the product adds
 * something the brand does not.
 */
export function vendorLineOf(device: {
  vendor?: string | undefined;
  product?: string | undefined;
}): string | null {
  const brand = vendorLabelOf(device.vendor);
  const product = device.product?.trim();
  if (brand === null) return product === undefined || product === "" ? null : product;
  if (product === undefined || product === "") return brand;
  if (product.toLowerCase().startsWith(brand.toLowerCase())) return product;
  return `${brand} · ${product}`;
}

/** `smb` → `SMB`; the row always says the protocol in the protocol's own case. */
export function protocolLabel(protocol: StorageProtocol): string {
  return protocol.toUpperCase();
}

export interface ShareCount {
  readonly protocol: StorageProtocol;
  readonly count: number;
}

/**
 * How a device's shares split by protocol, biggest first and then in the order a
 * home network meets them — SMB, NFS, WebDAV. A row says what it is looking at
 * without opening anything: `7 SMB · 1 NFS`.
 */
const PROTOCOL_RANK: Readonly<Record<StorageProtocol, number>> = { smb: 0, nfs: 1, webdav: 2 };

export function shareCountsByProtocol(shares: readonly StorageShareView[]): readonly ShareCount[] {
  const counts = new Map<StorageProtocol, number>();
  for (const share of shares) counts.set(share.protocol, (counts.get(share.protocol) ?? 0) + 1);
  return [...counts.entries()]
    .map(([protocol, count]) => ({ protocol, count }))
    .sort(
      (left, right) =>
        right.count - left.count || PROTOCOL_RANK[left.protocol] - PROTOCOL_RANK[right.protocol],
    );
}

/** `7 SMB · 1 NFS`, or null when the device listed nothing. */
export function shareSummary(shares: readonly StorageShareView[]): string | null {
  const counts = shareCountsByProtocol(shares);
  if (counts.length === 0) return null;
  return counts.map((entry) => `${entry.count} ${protocolLabel(entry.protocol)}`).join(" · ");
}

/** How a share admits a reader, in the words the rest of the panel uses. */
export function shareAccessLabel(share: StorageShareView): string {
  if (share.access === "anonymous") return "Listed without sign-in";
  if (share.access === "restricted") return "Sign-in used or required to list";
  return "Listing access unknown";
}

export const STORAGE_MOUNTS_ROUTE = "/api/storage/mounts/visible";
export const STORAGE_MOUNT_CHECK_ROUTE = "/api/storage/mounts/check";

export function mountsForShare(
  mounts: readonly VisibleStorageMount[],
  device: StorageDeviceView,
  share: StorageShareView,
): VisibleStorageMount[] {
  return mounts.filter((mount) => mount.matches.some((match) =>
    match.deviceId === device.id && match.protocol === share.protocol && match.name === share.name));
}

export function visibleShareCount(device: StorageDeviceView, mounts: readonly VisibleStorageMount[]): number {
  return device.shares.filter((share) => mountsForShare(mounts, device, share).length > 0).length;
}

export function mountModeLabel(mode: VisibleStorageMount["mode"]): string {
  if (mode === "ro") return "Read-only";
  if (mode === "rw") return "Read/write";
  return "Mode unknown";
}

/** The setting one suggested purpose writes. Shared by Storage and the path fields. */
export function storagePurposeSettingKey(purpose: StoragePurpose): string {
  return purpose === "download" ? "import.download_root" : `media.${purpose}.library_root`;
}

export function storagePurposeOfSetting(key: string): StoragePurpose | undefined {
  if (key === "import.download_root") return "download";
  if (key === "import.library_root") return undefined;
  if (key === "media.music.library_root") return "music";
  if (key === "media.movie.library_root") return "movie";
  if (key === "media.tv.library_root") return "tv";
  return undefined;
}

/** Deep link straight to the row that holds one purpose's folder. */
export function storagePurposeSettingsHref(purpose: StoragePurpose): string {
  return purpose === "download"
    ? "/settings?scope=shared&category=import#setting-import.download_root"
    : `/settings?scope=${purpose}&category=media#setting-${storagePurposeSettingKey(purpose)}`;
}
