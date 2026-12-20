import { num } from "./spec.js";

/** Bounds for the radio station directory routes. */
export const radio = Object.freeze({
  stationLimit: num(
    null,
    25,
    1,
    100,
    "Default number of stations one radio directory query returns.",
    "count",
  ),
  stationLimitMax: num(
    null,
    100,
    1,
    200,
    "Hard ceiling on one radio directory station query.",
    "count",
  ),
});
