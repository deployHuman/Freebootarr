import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isValidTimeZone,
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  shiftDayKey,
  zonedDayKey,
  zonedDayStartForKey,
} from "../src/time.js";

test("the duration units are one arithmetic chain", () => {
  assert.equal(MS_PER_SECOND, 1_000);
  assert.equal(MS_PER_MINUTE, 60 * MS_PER_SECOND);
  assert.equal(MS_PER_HOUR, 60 * MS_PER_MINUTE);
  assert.equal(MS_PER_DAY, 24 * MS_PER_HOUR);
  assert.equal(MS_PER_DAY, 86_400_000);
});

test("a zone name is accepted only if the runtime can format in it", () => {
  assert.equal(isValidTimeZone("Europe/Stockholm"), true);
  assert.equal(isValidTimeZone("UTC"), true);
  // A plausible-looking name that no tz database holds: the point of asking
  // `Intl` rather than keeping a list of our own.
  assert.equal(isValidTimeZone("Europe/Stockholm2"), false);
  assert.equal(isValidTimeZone("CET+1"), false);
  assert.equal(isValidTimeZone("  "), false);
});

test("a day key uses the configured zone, not UTC", () => {
  assert.equal(
    zonedDayKey(Date.parse("2026-12-16T23:30:00Z"), "Europe/Stockholm"),
    "2026-12-17",
  );
  assert.equal(zonedDayKey(Date.parse("2026-12-16T23:30:00Z"), "UTC"), "2026-12-16");
});

test("a day's start follows the zone's offset and its DST changes", () => {
  assert.equal(
    zonedDayStartForKey("2026-12-17", "Europe/Stockholm").toISOString(),
    "2026-12-16T23:00:00.000Z",
  );
  assert.equal(
    zonedDayStartForKey("2026-03-29", "Europe/Stockholm").toISOString(),
    "2026-03-28T23:00:00.000Z",
  );
  assert.equal(
    zonedDayStartForKey("2026-03-30", "Europe/Stockholm").toISOString(),
    "2026-03-29T22:00:00.000Z",
  );
  // Chile moves its clocks at midnight; the first instant of the day is 01:00.
  assert.equal(
    zonedDayStartForKey("2026-09-06", "America/Santiago").toISOString(),
    "2026-09-06T04:00:00.000Z",
  );
});

test("day keys shift across month and year boundaries", () => {
  assert.equal(shiftDayKey("2026-01-01", -1), "2025-12-31");
  assert.equal(shiftDayKey("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDayKey("2026-03-01", -1), "2026-02-28");
});
