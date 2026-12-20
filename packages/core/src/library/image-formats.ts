/**
 * The image formats artwork sidecars may use, named once.
 *
 * Local scanning, NFO headshot naming and metadata writes all decide whether a
 * file is one of these formats; a fourth copy is how one path accepts `webp`
 * while another silently falls back to `.jpg`.
 */

import path from "node:path";

export const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp"] as const;
export type ImageExtension = (typeof IMAGE_EXTENSIONS)[number];

const IMAGE_EXTENSION_SET: ReadonlySet<string> = new Set(IMAGE_EXTENSIONS);

export function isImageExtension(value: string): value is ImageExtension {
  return IMAGE_EXTENSION_SET.has(value.toLowerCase());
}

/** The extension written for a provider's image MIME type, or null when unsupported. */
export function imageExtensionForMime(mime: string): ImageExtension | null {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return null;
}

/** The extension of a remote image path, falling back to `.jpg`. */
export function imageExtensionFromPath(value: string, fallback: ImageExtension = "jpg"): ImageExtension {
  const extension = path.extname(value).slice(1).toLowerCase();
  return isImageExtension(extension) ? extension : fallback;
}
