/**
 * Folding raw radio plays into the rolling station -> artist -> day history.
 *
 * The history is keyed by source-qualified station refs now, not broadcaster
 * channel numbers, so adding a source cannot collide with another's ids.
 */

import { isRecord } from "../json.js";
import { foldKey } from "../text/index.js";
import type { RadioPlay } from "./types.js";

export type RadioDayCounts = Record<string, number>;
export type RadioStationHistory = Record<string, RadioDayCounts>;
export interface RadioHistory {
  readonly radio: Record<string, RadioStationHistory>;
}

/** Group one station's plays by the normalised artist name. */
export function countRadioPlays(
  plays: readonly RadioPlay[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const play of plays) {
    const key = foldKey(play.artist);
    if (key.length === 0) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Roll today's airplay into the multi-day tally.
 *
 * Only stations present in `byStation` survive: removing a station from the
 * settings must age its history out immediately, and a day when every station
 * failed keeps the existing history because the failed stations still appear
 * with empty maps. The input is never mutated; a normalised copy is returned.
 */
export function accumulateRadio(
  history: unknown,
  today: string,
  days: number,
  byStation: ReadonlyMap<string, ReadonlyMap<string, number>>,
): {
  combined: ReadonlyMap<string, number>;
  perStation: ReadonlyMap<string, ReadonlyMap<string, number>>;
  history: RadioHistory;
} {
  const cutoff = shiftIsoDate(today, -nonNegativeInteger(days));
  const next = readRadioHistory(history);
  for (const station of Object.keys(next.radio)) {
    if (!byStation.has(station)) delete next.radio[station];
  }

  const perStation = new Map<string, ReadonlyMap<string, number>>();
  const combined = new Map<string, number>();

  for (const [station, plays] of byStation) {
    const stationHistory = next.radio[station] ?? {};
    next.radio[station] = stationHistory;

    for (const [name, count] of plays) {
      const key = foldKey(name);
      if (key.length === 0) continue;
      const perDay = stationHistory[key] ?? {};
      perDay[today] = count;
      stationHistory[key] = perDay;
    }

    const totals = new Map<string, number>();
    for (const [name, perDay] of Object.entries(stationHistory)) {
      let total = 0;
      for (const day of Object.keys(perDay)) {
        if (day < cutoff) delete perDay[day];
      }
      for (const count of Object.values(perDay)) total += count;
      if (total !== 0) totals.set(name, total);
      else delete stationHistory[name];
    }

    perStation.set(station, totals);
    for (const [name, total] of totals) {
      combined.set(name, (combined.get(name) ?? 0) + total);
    }
  }

  return { combined, perStation, history: next };
}

function readRadioHistory(history: unknown): RadioHistory {
  const radio: Record<string, RadioStationHistory> = {};
  const raw = isRecord(history) && isRecord(history.radio) ? history.radio : {};
  for (const [station, artists] of Object.entries(raw)) {
    if (!isRecord(artists)) continue;
    const stationHistory: RadioStationHistory = {};
    for (const [name, days] of Object.entries(artists)) {
      if (!isRecord(days)) continue;
      const perDay: RadioDayCounts = {};
      for (const [day, count] of Object.entries(days)) {
        if (typeof count === "number" && Number.isFinite(count)) perDay[day] = count;
      }
      stationHistory[name] = perDay;
    }
    radio[station] = stationHistory;
  }
  return { radio };
}

function shiftIsoDate(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime())) {
    throw new TypeError(`today must be a YYYY-MM-DD date (got "${date}")`);
  }
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function nonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}
