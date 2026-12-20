/** Assembly of the spec table from its per-domain chunks, in declaration order. */

import { ACQUISITION_AUTO_SPECS } from "./acquisition-specs.js";
import { LIBRARY_IMPORT_SPECS } from "./library-specs.js";
import { LOOKUP_SPECS } from "./lookups-specs.js";
import { MEDIA_CONTROL_SPECS } from "./media-controls-specs.js";
import { MEDIA_MUSIC_SPECS } from "./media-music-specs.js";
import { MEDIA_POLICY_SPECS } from "./media-policy-specs.js";
import { MEDIA_SCREEN_METADATA_SPECS } from "./media-screen-specs.js";
import { NOTIFICATION_SPECS } from "./notifications-specs.js";
import { SCORING_SPECS } from "./scoring-specs.js";
import type { SettingSpecEntry } from "./spec-types.js";

/**
 * The one home for the metadata of the leaves `config/` does not declare.
 *
 * These keys used to be validated by literals inside this file, so a client
 * had to guess their shape from a runtime value. The table feeds both the
 * validator and `describeSettings()`: a bound typed here is the bound enforced
 * below it, and the config-owned leaves are never restated here.
 */
export const SETTING_SPECS: Readonly<Record<string, SettingSpecEntry>> = Object.freeze({
  ...MEDIA_MUSIC_SPECS,
  ...MEDIA_SCREEN_METADATA_SPECS,
  ...ACQUISITION_AUTO_SPECS,
  ...MEDIA_POLICY_SPECS,
  ...SCORING_SPECS,
  ...MEDIA_CONTROL_SPECS,
  ...LIBRARY_IMPORT_SPECS,
  ...LOOKUP_SPECS,
  ...NOTIFICATION_SPECS,
});
