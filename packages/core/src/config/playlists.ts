import { num, bool, textOf } from "./spec.js";

/**
 * Media-server playlists kept in step with Freebootarr's own imports.
 *
 * The feature is on by default so connected servers stay in step without an
 * extra opt-in, but it can be switched off because it is the one write this
 * product makes inside a media server. Names are immutable once created (the
 * server's update route needs a user session this integration does not hold),
 * so a changed name recreates the playlist; retention prunes only playlists
 * Freebootarr made.
 */
export const playlists = Object.freeze({
  enabled: bool(
    "playlists.enabled",
    true,
    "Keep playlists in connected media servers in step with music Freebootarr imported. On by default; off leaves every playlist untouched while previews still work.",
  ),
  newThisMonthEnabled: bool(
    "playlists.new_this_month_enabled",
    true,
    "Maintain one rolling 'New this month' playlist of every music track Freebootarr imported during the current calendar month.",
  ),
  newThisMonthName: textOf(
    "playlists.new_this_month_name",
    "New this month",
    "Name of the rolling playlist. A name change recreates the playlist under the new name.",
  ),
  discoveryEnabled: bool(
    "playlists.discovery_enabled",
    true,
    "Maintain a monthly playlist of the releases automatic discovery found, imported and enriched for that month.",
  ),
  discoveryNameTemplate: textOf(
    "playlists.discovery_name_template",
    "Discovery — {month} {year}",
    "Name template for a monthly discovery playlist. Tokens: {month} (English month name), {month_number} (01–12), {year}.",
  ),
  retentionMonths: num(
    "playlists.retention_months",
    12,
    0,
    120,
    "How many monthly discovery playlists are kept, including the current month. Older playlists Freebootarr created are deleted from the server; 0 keeps all. The rolling 'New this month' playlist is never pruned.",
    "count",
    true,
  ),
});
