/**
 * Read-only lookup across configured subtitle providers.
 */

import { effectiveSettings } from "../../settings.js";
import {
  buildRequest,
  enrichRequestFile,
  orderedProviders,
  searchAllProviders,
  selectedLanguages,
} from "./providers.js";
import { collectSubtitleTargets } from "./targets.js";
import type { SubtitleLookupReport, SubtitleServiceOptions } from "./types.js";

export async function lookupSubtitles(
  input: {
    readonly catalogKey?: string;
    readonly mediaPath?: string;
    readonly language?: string;
  },
  options: SubtitleServiceOptions,
): Promise<SubtitleLookupReport> {
  const settings = (options.readSettings ?? effectiveSettings)();
  const targets = collectSubtitleTargets(
    {
      ...(input.catalogKey === undefined ? {} : { catalogKeys: [input.catalogKey] }),
      ...(input.mediaPath === undefined ? {} : { mediaPaths: [input.mediaPath] }),
      limit: 1,
    },
    settings,
  );
  const language = input.language?.trim() || selectedLanguages({ actor: "lookup" }, settings)[0] || "en";
  const target = targets[0];
  if (target === undefined) {
    return {
      candidates: [],
      providers: orderedProviders(options, settings).map((provider) => provider.id),
      unavailable: options.unavailable ?? [],
      language,
      mediaPath: input.mediaPath ?? "",
      catalogKey: input.catalogKey ?? "",
    };
  }
  const providers = orderedProviders(options, settings);
  const request = await enrichRequestFile(buildRequest(target, language, settings), target.mediaPath);
  const found = await searchAllProviders(providers, request);
  return {
    candidates: found.candidates,
    providers: providers.map((provider) => provider.id),
    unavailable: options.unavailable ?? [],
    language,
    mediaPath: target.mediaPath,
    catalogKey: target.catalogKey,
  };
}
