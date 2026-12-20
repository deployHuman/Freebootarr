/**
 * Sidecar naming for the media servers that read a subtitle next to its video.
 *
 * Both Plex and Jellyfin look for `<video stem>.<language>.<flags>.srt` with
 * the language first. `.sdh` is preferred over Jellyfin's `.hi`, which alone
 * reads as Hindi. A provider's own filename is never used as a path.
 */

import path from "node:path";

import { baseLanguage, normalizeLanguageTag } from "./types.js";

export const SUBTITLE_EXTENSIONS = ["srt", "ass", "ssa", "vtt", "sub", "idx"] as const;

export interface SidecarFlags {
  readonly forced?: boolean;
  readonly hearingImpaired?: boolean;
}

export function sidecarFlags(flags: SidecarFlags): string {
  const parts: string[] = [];
  if (flags.forced === true) parts.push("forced");
  if (flags.hearingImpaired === true) parts.push("sdh");
  return parts.join(".");
}

export function sidecarPathFor(
  videoPath: string,
  languageTag: string,
  flags: SidecarFlags = {},
): string {
  const language = baseLanguage(languageTag);
  if (language.length === 0) throw new TypeError("a subtitle language is required");
  const extension = path.extname(videoPath);
  const stem = path.basename(videoPath, extension);
  const flagPart = sidecarFlags(flags);
  const suffix = flagPart.length > 0 ? `.${language}.${flagPart}` : `.${language}`;
  return path.join(path.dirname(videoPath), `${stem}${suffix}.srt`);
}

export function isExistingSubtitleFor(
  directory: readonly string[],
  videoPath: string,
  languageTag: string,
  flags: SidecarFlags = {},
): string | null {
  const language = baseLanguage(languageTag);
  if (language.length === 0) return null;
  const videoStem = path.basename(videoPath, path.extname(videoPath));
  const wantedFlags = sidecarFlags(flags);
  const lowerLanguage = normalizeLanguageTag(language);
  for (const name of directory) {
    const lower = name.toLowerCase();
    const prefix = `${videoStem.toLowerCase()}.`;
    if (!lower.startsWith(prefix)) continue;
    const rest = lower.slice(prefix.length);
    const dot = rest.indexOf(".");
    const code = dot === -1 ? rest : rest.slice(0, dot);
    if (code !== lowerLanguage) continue;
    const extension = path.extname(lower).slice(1);
    if (!(SUBTITLE_EXTENSIONS as readonly string[]).includes(extension)) continue;
    const between = rest.slice(code.length + 1, rest.length - extension.length - 1);
    const flagsSeen = between.length <= 0 ? "" : between.replace(/^\.|\.$/g, "");
    if (wantedFlags === "" && flagsSeen !== "") continue;
    if (wantedFlags !== "" && flagsSeen.includes(wantedFlags)) {
      return path.join(path.dirname(videoPath), name);
    }
    if (wantedFlags === "" && flagsSeen === "") return path.join(path.dirname(videoPath), name);
  }
  return null;
}
