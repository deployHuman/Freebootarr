/**
 * Provider payload selection, validation and content hashing.
 */

import { createHash } from "node:crypto";

import type { SubtitleDownload } from "../types.js";

export function validateSubtitleBytes(
  bytes: Uint8Array,
  fileName: string,
  maxBytes: number,
): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string } {
  if (bytes.byteLength === 0) return { ok: false, reason: "subtitle file is empty" };
  if (bytes.byteLength > maxBytes) return { ok: false, reason: "subtitle file exceeds the byte cap" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reason: "subtitle file is not valid UTF-8" };
  }
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (normalized.trim().length === 0) return { ok: false, reason: "subtitle file is blank" };
  const lowerName = fileName.toLowerCase();
  if (lowerName.endsWith(".srt") || lowerName.endsWith(".vtt")) {
    const timestamp =
      /\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(normalized) ||
      /^WEBVTT\b/m.test(normalized);
    if (!timestamp) return { ok: false, reason: "subtitle file has no timed cues" };
  }
  return { ok: true, text: normalized };
}

export function pickSubtitleFile(download: SubtitleDownload): SubtitleDownload["files"][number] | null {
  const files = [...download.files];
  const direct = files.find((file) => file.format === "srt" || file.name.toLowerCase().endsWith(".srt"));
  if (direct !== undefined) return direct;
  return files.length === 1 ? files[0] ?? null : null;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return createHash("sha256").update(bytes).digest("hex");
}
