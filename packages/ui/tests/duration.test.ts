import { test } from "node:test";
import assert from "node:assert/strict";
import {
  availableDurationUnits,
  convertDuration,
  defaultDurationUnit,
  durationDraftProblem,
  durationPresets,
  formatDuration,
  formatDurationWithBase,
  parseDurationAmount,
} from "../lib/duration";

test("a duration reads in the largest clean unit and keeps the stored value exact", () => {
  assert.equal(formatDuration(900, "seconds"), "15 minutes");
  assert.equal(formatDuration(86_400, "seconds"), "1 day");
  assert.equal(formatDuration(259_200, "seconds"), "3 days");
  assert.equal(formatDuration(14, "days"), "2 weeks");
  assert.equal(formatDurationWithBase(900, "seconds"), "15 minutes (900 seconds)");
  assert.equal(formatDurationWithBase(14, "days"), "2 weeks (14 days)");
});

test("a unit selector only offers units that can fit under the maximum", () => {
  assert.deepEqual(availableDurationUnits("seconds", 86_400), [
    "seconds",
    "minutes",
    "hours",
    "days",
  ]);
  assert.deepEqual(availableDurationUnits("days", 3_650), ["days", "weeks"]);
  assert.equal(defaultDurationUnit(60, "minutes", 1_440), "hours");
});

test("a duration draft converts into the stored unit and refuses a fraction there", () => {
  assert.deepEqual(parseDurationAmount("3", "days", "seconds", false), {
    ok: true,
    value: 259_200,
  });
  assert.deepEqual(parseDurationAmount("1.5", "hours", "minutes", false), {
    ok: true,
    value: 90,
  });
  assert.deepEqual(parseDurationAmount("0.5", "seconds", "milliseconds", false), {
    ok: true,
    value: 500,
  });
  assert.deepEqual(parseDurationAmount("1.5", "weeks", "days", true), {
    ok: false,
    reason: "fractional-base",
  });
  assert.equal(convertDuration(14, "days", "weeks"), 2);
});

test("duration validation names the human bound and the presets include days and a week", () => {
  assert.equal(
    durationDraftProblem("999", "days", "hours", { min: 1, max: 168 }),
    "Must be at most 1 week (168 hours).",
  );
  const labels = durationPresets("days", 0, 3_650).map((preset) => preset.label);
  assert.ok(labels.includes("3 days"));
  assert.ok(labels.includes("1 week"));
  const week = durationPresets("days", 0, 3_650).find((preset) => preset.label === "1 week");
  assert.deepEqual(
    week === undefined ? null : { value: week.value, amount: week.amount, unit: week.unit },
    { value: 7, amount: 1, unit: "weeks" },
  );
});
