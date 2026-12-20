import { test } from "node:test";
import assert from "node:assert/strict";

import { explainEvent, EVENT_TYPE } from "../lib/events";
import type { EventExplanation } from "../lib/events";
import type { EventRecord, MediaType } from "../lib/types";
import { explainTaste } from "../lib/events/explainers/taste";

const MBID = "87edfd78-f124-4050-b5c5-d7634c47d360";

function event(
  input: Pick<EventRecord, "type" | "payload"> &
    Partial<{
      subjectKind: string | null;
      subjectId: string | null;
      mediaType: MediaType | null;
    }>,
): EventRecord {
  return {
    id: 1,
    at: "2026-12-18T12:00:00.000Z",
    actor: "admin",
    mediaType: "music",
    subjectKind: "artist",
    subjectId: MBID,
    runId: null,
    ...input,
  };
}

function fact(result: EventExplanation, label: string): string | undefined {
  return result.facts.find((entry) => entry.label === label)?.value;
}

function labels(result: EventExplanation): string[] {
  return result.facts.map((entry) => entry.label);
}

function assertTailored(result: EventExplanation): void {
  assert.doesNotMatch(`${result.title} ${result.explanation}`, /tailored explanation yet/);
}

test("taste.artist_added explains whether the artist is saved or blocked", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.tasteArtistAdded,
      payload: {
        role: "seed",
        name: "Nightwish",
        disambiguation: "Finnish symphonic metal band",
      },
    }),
  );

  assert.equal(result.classId, "taste");
  assert.equal(result.classLabel, "Taste");
  assert.equal(result.subclass, "Taste artist · added to the seed list");
  assert.equal(result.title, "Saved artist “Nightwish”");
  assertTailored(result);
  assert.match(result.explanation, /seed list/);
  assert.deepEqual(labels(result), ["Artist", "Artist MBID", "Kind", "Note"]);
  assert.equal(fact(result, "Artist"), "Nightwish");
  assert.equal(fact(result, "Artist MBID"), MBID);
  assert.equal(fact(result, "Kind"), "seed");
  assert.equal(fact(result, "Note"), "Finnish symphonic metal band");
  assert.deepEqual(result.actions, [{ href: "/taste", label: "Taste" }]);
  assert.equal(result.decision, null);
});

test("taste.artist_updated explains that the identity is the MBID and the name is display", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.tasteArtistUpdated,
      payload: {
        role: "blocked",
        name: "Bathory",
        disambiguation: "Swedish metal band",
      },
    }),
  );

  assert.equal(result.subclass, "Taste artist · updated");
  assert.equal(result.title, "Updated artist “Bathory”");
  assertTailored(result);
  assert.match(result.explanation, /display name or disambiguation/);
  assert.equal(fact(result, "Artist"), "Bathory");
  assert.equal(fact(result, "Artist MBID"), MBID);
  assert.equal(fact(result, "Kind"), "blocked");
  assert.equal(fact(result, "Note"), "Swedish metal band");
});

test("taste.artist_removed names the list the artist left even without a stored name", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.tasteArtistRemoved,
      payload: { role: "blocked" },
    }),
  );

  assert.equal(result.subclass, "Taste artist · removed from the blocked list");
  assert.match(result.title, new RegExp(MBID));
  assertTailored(result);
  assert.match(result.explanation, /no longer on the blocked list/);
  assert.deepEqual(labels(result), ["Artist MBID", "Kind"]);
  assert.equal(fact(result, "Kind"), "blocked");
});

test("taste.candidate_accepted explains a newly seeded artist candidate", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.tasteCandidateAccepted,
      payload: {
        candidateId: 7,
        source: "jellyfin",
        instanceId: "jellyfin-main",
        provider: "musicbrainz",
        alreadySeed: false,
      },
    }),
  );

  assert.equal(result.classId, "taste");
  assert.equal(result.subclass, "Taste candidate · accepted (artist seeded)");
  assert.equal(result.title, `Accepted candidate: seeded artist “${MBID}”`);
  assertTailored(result);
  assert.match(result.explanation, /added to the seed list/);
  assert.equal(fact(result, "Candidate id"), "#7");
  assert.equal(fact(result, "Kind"), "artist");
  assert.equal(fact(result, "Artist MBID"), MBID);
  assert.equal(fact(result, "Provider"), "musicbrainz");
  assert.equal(fact(result, "Origin"), "jellyfin · jellyfin-main");
  assert.equal(fact(result, "Outcome"), "artist seeded");
});

test("taste.candidate_accepted explains an accepted movie like without claiming a seed", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.tasteCandidateAccepted,
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "603",
      payload: {
        candidateId: 8,
        source: "plex",
        instanceId: "plex-home",
        provider: "tmdb",
        acceptedLike: true,
      },
    }),
  );

  assert.equal(result.subclass, "Taste candidate · accepted (like recorded)");
  assert.equal(result.title, "Accepted candidate: recorded like for movie 603");
  assertTailored(result);
  assert.match(result.explanation, /like is recorded/);
  assert.equal(fact(result, "Subject"), "603");
  assert.equal(fact(result, "Artist MBID"), undefined);
  assert.equal(fact(result, "Provider"), "tmdb");
  assert.equal(fact(result, "Outcome"), "like recorded");
});

test("taste.candidate_rejected explains that the taste is untouched", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.tasteCandidateRejected,
      payload: {
        candidateId: 9,
        source: "plex",
        instanceId: "plex-1",
        provider: "musicbrainz",
      },
    }),
  );

  assert.equal(result.subclass, "Taste candidate · rejected");
  assert.equal(result.title, `Rejected candidate: artist ${MBID}`);
  assertTailored(result);
  assert.match(result.explanation, /taste and artist lists were not changed/);
  assert.equal(fact(result, "Candidate id"), "#9");
  assert.equal(fact(result, "Kind"), "artist");
  assert.equal(fact(result, "Artist MBID"), MBID);
  assert.equal(fact(result, "Origin"), "plex · plex-1");
  assert.equal(fact(result, "Outcome"), undefined);
});

test("an unrelated event still falls back when handed to the taste explainer", () => {
  const unrelated = event({
    type: EVENT_TYPE.wantedAdded,
    payload: { item: { id: "wanted-1", subjectName: "Something" } },
  });
  const result = explainTaste(unrelated, unrelated.payload, {
    id: "taste",
    label: "Taste",
    description: "Preferred genres and artists.",
  });
  assert.match(result.explanation, /tailored explanation yet/);
});
