/**
 * The shared error-formatting helpers must never throw, because they run on
 * failure paths where a second failure would hide the first.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { describeError, messageOf, toError } from "../src/errors.js";

const hostile = {
  toString(): string {
    throw new Error("toString exploded");
  },
};

test("messageOf reads an Error's message", () => {
  assert.equal(messageOf(new Error("boom")), "boom");
  assert.equal(messageOf(new TypeError("bad type")), "bad type");
});

test("messageOf stringifies non-Error values", () => {
  assert.equal(messageOf("plain failure"), "plain failure");
  assert.equal(messageOf(42), "42");
  assert.equal(messageOf(null), "null");
});

test("messageOf falls back when a value cannot be printed", () => {
  assert.equal(messageOf(hostile), "unknown error");
  assert.equal(messageOf(hostile, "unprintable failure"), "unprintable failure");
});

test("toError returns an Error unchanged", () => {
  const error = new TypeError("bad type");
  assert.equal(toError(error), error);
});

test("toError wraps a non-Error with its printable message", () => {
  const wrapped = toError("plain failure");
  assert.ok(wrapped instanceof Error);
  assert.equal(wrapped.message, "plain failure");
  assert.equal(toError(42).message, "42");
});

test("toError falls back for a hostile toString", () => {
  const wrapped = toError(hostile);
  assert.ok(wrapped instanceof Error);
  assert.equal(wrapped.message, "unknown error");
});

test("describeError prefixes an Error with its name", () => {
  assert.equal(describeError(new TypeError("bad type")), "TypeError: bad type");
  assert.equal(describeError(new Error("boom")), "Error: boom");
});

test("describeError returns safe text for a hostile non-Error", () => {
  assert.equal(describeError(hostile), "unknown error");
  assert.equal(describeError("plain failure"), "plain failure");
});
