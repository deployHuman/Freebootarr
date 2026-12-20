import assert from "node:assert/strict";
import test from "node:test";

import {
  applyPolicyUpdate,
  policyAllowsAutoAdd,
  policyPursuesFuture,
  policyPursuesMissing,
  trackingAllowedForMedia,
  validatePolicyUpdate,
  PolicyRequestError,
  type SubjectPolicyRecord,
} from "../src/library/policy.js";

const at = "2026-12-11T12:00:00.000Z";
const identity = {
  catalogKey: "movie:movie:tmdb:603",
  mediaType: "movie" as const,
  subjectKind: "movie",
  subjectId: "tmdb:603",
};

test("a policy update validates its vocabulary", () => {
  assert.deepEqual(validatePolicyUpdate({ tracking: "never", favourite: true, priority: 3 }), {
    tracking: "never",
    favourite: true,
    priority: 3,
  });
  assert.throws(() => validatePolicyUpdate({ tracking: "sometimes" }), PolicyRequestError);
  assert.throws(() => validatePolicyUpdate({ favourite: "yes" }), PolicyRequestError);
  assert.throws(() => validatePolicyUpdate({ priority: 1.5 }), PolicyRequestError);
  assert.throws(() => validatePolicyUpdate({ priority: 1001 }), PolicyRequestError);
  assert.throws(() => validatePolicyUpdate(null), PolicyRequestError);
});

test("forward tracking is a series verb", () => {
  assert.equal(trackingAllowedForMedia("tv", "future"), true);
  assert.equal(trackingAllowedForMedia("movie", "future"), false);
  assert.equal(trackingAllowedForMedia("music", "future"), false);
  for (const tracking of ["never", "owned", "all"] as const) {
    assert.equal(trackingAllowedForMedia("movie", tracking), true);
    assert.equal(trackingAllowedForMedia("music", tracking), true);
    assert.equal(trackingAllowedForMedia("tv", tracking), true);
  }
});

test("an update creates a default row and preserves untouched fields", () => {
  const created = applyPolicyUpdate(
    null,
    identity,
    { tracking: "all", favourite: true, priority: 5 },
    "ui:local",
    at,
  );
  assert.deepEqual(created, {
    ...identity,
    tracking: "all",
    favourite: true,
    priority: 5,
    origin: "manual",
    reason: null,
    createdAt: at,
    updatedAt: at,
    updatedBy: "ui:local",
  });

  const updated: SubjectPolicyRecord = {
    ...created,
    reason: "because",
    updatedAt: "2026-12-10T00:00:00.000Z",
  };
  const next = applyPolicyUpdate(updated, identity, { tracking: "never" }, "cli", at);
  assert.equal(next.tracking, "never");
  assert.equal(next.favourite, true);
  assert.equal(next.priority, 5);
  assert.equal(next.reason, "because");
  assert.equal(next.updatedBy, "cli");
});

test("the policy predicates answer the three verbs", () => {
  const base = applyPolicyUpdate(null, identity, {}, "test", at);
  assert.equal(policyAllowsAutoAdd({ ...base, tracking: "never" }), false);
  assert.equal(policyAllowsAutoAdd({ ...base, tracking: "owned" }), true);
  assert.equal(policyPursuesMissing({ ...base, tracking: "all" }), true);
  assert.equal(policyPursuesMissing({ ...base, tracking: "future" }), false);
  assert.equal(policyPursuesFuture({ ...base, tracking: "future" }), true);
  assert.equal(policyPursuesFuture({ ...base, tracking: "all" }), true);
  assert.equal(policyPursuesFuture({ ...base, tracking: "owned" }), false);
  assert.equal(policyPursuesFuture(null), false);
});
