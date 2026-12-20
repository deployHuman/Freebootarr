/**
 * The gate a person's request holds while a scan is sweeping.
 *
 * What is proven here is the pair of properties the scan depends on: a hold is
 * cleared by releasing it, and a waiting sweep resumes as soon as the last hold
 * goes. The safety bound (a hold that is never released still lets the scan
 * through) is a constant rather than a test, because proving it means waiting
 * out the bound in every run.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  foregroundBusy,
  holdForeground,
  pauseWhileForeground,
} from "../src/foreground.js";

test("a hold is visible until it is released, and releasing twice is harmless", () => {
  assert.equal(foregroundBusy(), false, "nothing is holding the gate to begin with");
  const release = holdForeground();
  assert.equal(foregroundBusy(), true);
  release();
  assert.equal(foregroundBusy(), false);
  release();
  assert.equal(foregroundBusy(), false, "a second release does not go negative");
});

test("overlapping holds keep the gate until the last one is released", () => {
  const first = holdForeground();
  const second = holdForeground();
  first();
  assert.equal(foregroundBusy(), true, "the page that is still working keeps it");
  second();
  assert.equal(foregroundBusy(), false);
});

test("a pause costs nothing when no page is waiting", async () => {
  const started = Date.now();
  await pauseWhileForeground();
  assert.ok(Date.now() - started < 100, "the scan does not sleep when nobody is waiting");
});

test("a pause waits for the page and returns as soon as it is done", async () => {
  const release = holdForeground();
  let resumed = false;
  const waiting = pauseWhileForeground().then(() => {
    resumed = true;
  });

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(resumed, false, "the scan is waiting while the page works");

  release();
  await waiting;
  assert.equal(resumed, true, "and it carries on once the page is finished");
});
