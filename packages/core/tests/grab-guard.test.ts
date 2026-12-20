/**
 * The grab guard: the pure rule that stands between an automated caller and a
 * download nobody reviewed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { checkGrabApproval } from "../src/downloads/guard.js";
import type { Decision } from "../src/decisions.js";

const FACTS = { releaseId: "rel-1", sizeBytes: 1_000, infoHash: "a".repeat(40) };

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    id: 7,
    at: "2026-12-05T00:00:00.000Z",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "rel-1",
    subjectName: "Album",
    action: "grab",
    outcome: "approved",
    gate: null,
    reasons: null,
    quality: null,
    components: null,
    score: null,
    reason: null,
    runId: null,
    release: {
      indexerId: "torznab-a",
      guid: "guid-1",
      infoHash: "a".repeat(40),
      sizeBytes: 1_000,
      identityTier: "info-hash",
      identity: "hash:aa",
    },
    ...overrides,
  };
}

test("no decision: refused when approval is required, allowed and marked unapproved otherwise", () => {
  const refused = checkGrabApproval(null, FACTS, { requireApproval: true });
  assert.deepEqual(
    [refused.ok, refused.code, refused.unapproved],
    [false, "approval-required", false],
  );

  const forced = checkGrabApproval(null, FACTS, { requireApproval: false });
  assert.deepEqual([forced.ok, forced.code, forced.unapproved], [true, null, true]);
});

test("a rejected or deferred decision is never an approval", () => {
  for (const outcome of ["rejected", "deferred"] as const) {
    const verdict = checkGrabApproval(decision({ outcome }), FACTS, { requireApproval: true });
    assert.equal(verdict.ok, false, outcome);
    assert.equal(verdict.code, "decision-not-approved");
  }
});

test("an approved decision with no release cannot authorise a send", () => {
  const verdict = checkGrabApproval(decision({ release: null }), FACTS, { requireApproval: true });
  assert.deepEqual([verdict.ok, verdict.code], [false, "decision-has-no-release"]);
});

test("the request must be the release the decision judged", () => {
  const hashMismatch = checkGrabApproval(
    decision(),
    { ...FACTS, infoHash: "b".repeat(40) },
    { requireApproval: true },
  );
  assert.deepEqual([hashMismatch.ok, hashMismatch.code], [false, "release-mismatch"]);

  const sizeMismatch = checkGrabApproval(
    decision(),
    { ...FACTS, sizeBytes: 2_000 },
    { requireApproval: true },
  );
  assert.deepEqual([sizeMismatch.ok, sizeMismatch.code], [false, "release-mismatch"]);
});

test("size alone does not prove the identity when approval is required", () => {
  const noHash = checkGrabApproval(decision(), { ...FACTS, infoHash: null }, { requireApproval: true });
  assert.deepEqual([noHash.ok, noHash.code], [false, "release-identity-unverified"]);

  const noSize = checkGrabApproval(decision(), { ...FACTS, sizeBytes: null }, { requireApproval: true });
  assert.equal(noSize.ok, true);

  const decisionWithoutSize = checkGrabApproval(
    decision({
      release: {
        indexerId: "torznab-a",
        guid: "guid-1",
        infoHash: "a".repeat(40),
        sizeBytes: null,
        identityTier: "info-hash",
        identity: "hash:aa",
      },
    }),
    FACTS,
    { requireApproval: true },
  );
  assert.equal(decisionWithoutSize.ok, true);
});

test("a trusted indexer source can match an older GUID or its opaque search reference", () => {
  const source = { indexerId: "torznab-a", guid: "guid-1", reference: "release-v1-approved" };
  const candidate = { ...FACTS, infoHash: null, source };
  const release = decision().release;
  assert.ok(release);
  for (const guid of [source.guid, source.reference]) {
    const approved = decision({
      release: {
        ...release,
        guid,
        infoHash: null,
      },
    });
    assert.equal(checkGrabApproval(approved, candidate, { requireApproval: true }).ok, true);
    const otherSource = { ...candidate, source: { ...source, indexerId: "torznab-b" } };
    assert.equal(checkGrabApproval(approved, otherSource, { requireApproval: true }).ok, false);
  }
});

test("an approved matching release passes and keeps its decision link", () => {
  const verdict = checkGrabApproval(decision(), FACTS, { requireApproval: true });
  assert.deepEqual(
    [verdict.ok, verdict.code, verdict.decisionId, verdict.unapproved],
    [true, null, 7, false],
  );
});
