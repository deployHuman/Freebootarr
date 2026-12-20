/**
 * Release-date facts kept on a wanted movie so an unreleased title is not
 * searched by the scheduled pass and is reported as "not released yet"
 * instead of "no results".
 *
 * The value is the provider's canonical partial ISO date ("YYYY", "YYYY-MM" or
 * "YYYY-MM-DD"); only the known parts are compared, and a missing or malformed
 * value never pauses a search.
 */

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export function wantedReleaseIsFuture(
  releaseDate: string | null | undefined,
  nowIso: string,
): boolean {
  if (releaseDate === null || releaseDate === undefined) return false;
  const date = releaseDate.trim();
  const today = nowIso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date > today;
  if (/^\d{4}-\d{2}$/.test(date)) return date > today.slice(0, 7);
  if (/^\d{4}$/.test(date)) return date > today.slice(0, 4);
  return false;
}

/** A short human date for status text: "2027-03-12" becomes "12 Mar 2027". */
export function wantedReleaseLabel(releaseDate: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(releaseDate.trim());
  if (day !== null) {
    const month = MONTHS[Number(day[2]) - 1];
    return month === undefined ? releaseDate : `${Number(day[3])} ${month} ${day[1]}`;
  }
  const month = /^(\d{4})-(\d{2})$/.exec(releaseDate.trim());
  if (month !== null) {
    const name = MONTHS[Number(month[2]) - 1];
    return name === undefined ? releaseDate : `${name} ${month[1]}`;
  }
  return releaseDate;
}
