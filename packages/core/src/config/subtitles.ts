import { num, bool, en, hiddenFromSettings } from "./spec.js";

/**
 * Subtitle lookup and sidecar writing.
 *
 * Provider-specific adapters share one port; these are the behaviour knobs
 * every provider obeys. The feature is on by default, but a provider still
 * needs its own credential: with none configured every lookup reports
 * unavailable and an import still completes normally.
 */
export const subtitles = Object.freeze({
  enabled: bool(
    "subtitles.enabled",
    true,
    "Allow subtitle lookup and writing. Off leaves the provider configured but unused.",
  ),
  autoFetch: bool(
    "subtitles.auto_fetch",
    true,
    "After a film or TV file is imported, look up and write its configured subtitle languages automatically.",
  ),
  write: bool(
    "subtitles.write",
    true,
    "Write subtitle sidecars beside imported media. Manual fetch routes still require an explicit apply.",
  ),
  hearingImpaired: en(
    "subtitles.hearing_impaired",
    "avoid",
    ["avoid", "allow", "prefer"],
    "How hearing-impaired (SDH) subtitles are weighted when selecting one.",
  ),
  forced: en(
    "subtitles.forced",
    "avoid",
    ["avoid", "allow", "prefer"],
    "How forced/foreign-parts-only subtitles are weighted when selecting one.",
  ),
  includeMachineTranslated: bool(
    "subtitles.include_machine_translated",
    false,
    "Include machine-translated subtitles in searches.",
  ),
  includeAiTranslated: bool(
    "subtitles.include_ai_translated",
    false,
    "Include AI-translated subtitles in searches.",
  ),
  requestIntervalMs: hiddenFromSettings(
    num(
      "subtitles.request_interval_ms",
      1_000,
      0,
      60_000,
      "Serial spacing for subtitle provider requests. OpenSubtitles permits one request per second.",
      "milliseconds",
    ),
  ),
  maxBytes: hiddenFromSettings(
    num(
      "subtitles.max_bytes",
      2 * 1024 * 1024,
      1_024,
      16 * 1024 * 1024,
      "Largest subtitle file accepted from a provider.",
    ),
  ),
  maxPerRun: hiddenFromSettings(
    num(
      "subtitles.max_per_run",
      20,
      1,
      1_000,
      "Most subtitle downloads one run may make before stopping.",
      "count",
    ),
  ),
  searchLimit: hiddenFromSettings(
    num(
      "subtitles.search_limit",
      10,
      1,
      100,
      "Candidates requested per media file and provider.",
      "count",
    ),
  ),
  listLimitDefault: num(
    null,
    50,
    1,
    10_000,
    "Default number of subtitle runs one list request returns.",
    "count",
  ),
  listLimitMax: num(
    null,
    500,
    1,
    10_000,
    "Hard ceiling on one subtitle run list request; a larger request is refused.",
    "count",
  ),
  minScore: hiddenFromSettings(
    num(
      "subtitles.min_score",
      0.2,
      0,
      1,
      "Lowest candidate score accepted automatically; lower scores are reported as below-threshold refusals.",
      "ratio",
    ),
  ),
});
