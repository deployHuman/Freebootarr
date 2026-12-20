import { TASTE_ACTION } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asText } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

/** The Taste page names the seed list "Saved artists"; events and docs call it seed. */
function artistList(role: string | null): string {
  if (role === "blocked") return "blocked list";
  if (role === "seed") return "seed list";
  return "artist list";
}

function artistLabel(name: string | null, mbid: string | null): string {
  return name ?? mbid ?? "an artist";
}

function candidateOrigin(source: string | null, instanceId: string | null): string | null {
  if (source === null) return instanceId;
  if (instanceId === null) return source;
  return `${source} · ${instanceId}`;
}

export const explainTaste: EventExplainer = (event, payload, eventClass) => {
  if (event.type === EVENT_TYPE.tasteArtistAdded) {
    const role = asText(payload.role);
    const name = asText(payload.name);
    const disambiguation = asText(payload.disambiguation);
    const mbid = event.subjectId;
    const label = artistLabel(name, mbid);
    const list = artistList(role);
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.artist, name)
      .add(FACT_LABEL.artistMbid, mbid, true)
      .add(FACT_LABEL.kind, role)
      .add(FACT_LABEL.note, disambiguation);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: `Taste artist · added to the ${list}`,
      title:
        role === "blocked"
          ? `Blocked artist “${label}”`
          : `Saved artist “${label}”`,
      explanation:
        role === "blocked"
          ? "The artist is on the blocked list. A release by this artist is rejected when the artist is identified."
          : "The artist is on the seed list (Saved artists on the Taste page). It records your taste; current discovery sources do not search these saved artists.",
      facts: facts.toArray(),
      actions: [TASTE_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.tasteArtistUpdated) {
    const role = asText(payload.role);
    const name = asText(payload.name);
    const disambiguation = asText(payload.disambiguation);
    const mbid = event.subjectId;
    const label = artistLabel(name, mbid);
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.artist, name)
      .add(FACT_LABEL.artistMbid, mbid, true)
      .add(FACT_LABEL.kind, role)
      .add(FACT_LABEL.note, disambiguation);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Taste artist · updated",
      title: `Updated artist “${label}”`,
      explanation:
        "The saved display name or disambiguation was refreshed. The MusicBrainz id is the identity; the name is display only, so the artist stays on the same list.",
      facts: facts.toArray(),
      actions: [TASTE_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.tasteArtistRemoved) {
    const role = asText(payload.role);
    const mbid = event.subjectId;
    const label = mbid ?? "an artist";
    const list = artistList(role);
    const facts = new EventFacts();
    facts.add(FACT_LABEL.artistMbid, mbid, true).add(FACT_LABEL.kind, role);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: `Taste artist · removed from the ${list}`,
      title: `Removed artist “${label}” from the ${list}`,
      explanation:
        role === "blocked"
          ? "The artist is no longer on the blocked list, so the block no longer rejects its releases. The event stays as an audit trail."
          : "The artist is no longer on the seed list. The event stays as an audit trail; removing it does not change genre weights.",
      facts: facts.toArray(),
      actions: [TASTE_ACTION],
      decision: null,
    };
  }

  if (
    event.type === EVENT_TYPE.tasteCandidateAccepted ||
    event.type === EVENT_TYPE.tasteCandidateRejected
  ) {
    const accepted = event.type === EVENT_TYPE.tasteCandidateAccepted;
    const candidateId = asNumber(payload.candidateId);
    const candidateText = candidateId === null ? null : `#${candidateId}`;
    const subjectKind = event.subjectKind ?? asText(payload.subjectKind) ?? "candidate";
    const subjectId = event.subjectId ?? asText(payload.subjectId);
    const artistCandidate = subjectKind === "artist";
    const alreadySeed = payload.alreadySeed === true;
    const provider = asText(payload.provider);
    const origin = candidateOrigin(asText(payload.source), asText(payload.instanceId));
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.candidateId, candidateText, true)
      .add(FACT_LABEL.kind, subjectKind)
      .add(artistCandidate ? FACT_LABEL.artistMbid : FACT_LABEL.subject, subjectId, true)
      .add(FACT_LABEL.provider, provider)
      .add(FACT_LABEL.origin, origin, true);
    const subject = `${subjectKind} ${subjectId ?? "(unknown id)"}`;

    if (accepted) {
      const outcome = artistCandidate
        ? alreadySeed
          ? "artist already seeded"
          : "artist seeded"
        : "like recorded";
      facts.add(FACT_LABEL.outcome, outcome);
      const title = artistCandidate
        ? alreadySeed
          ? `Accepted candidate: artist “${subjectId ?? "(unknown id)"}” was already seeded`
          : `Accepted candidate: seeded artist “${subjectId ?? "(unknown id)"}”`
        : `Accepted candidate: recorded like for ${subject}`;
      return {
        classId: eventClass.id,
        classLabel: eventClass.label,
        subclass:
          artistCandidate && alreadySeed
            ? "Taste candidate · accepted (already seeded)"
            : artistCandidate
              ? "Taste candidate · accepted (artist seeded)"
              : "Taste candidate · accepted (like recorded)",
        title,
        explanation:
          artistCandidate && alreadySeed
            ? "The favourite candidate was accepted. The artist was already on the seed list, so the artist write was skipped and no new artist was saved; the candidate is marked accepted."
            : artistCandidate
              ? "The favourite candidate was accepted and the artist was added to the seed list through the same write as seeding. The candidate is marked accepted and its evidence stays in the inbox."
              : "The favourite candidate was accepted and the like is recorded on the candidate. No media-specific taste target consumes this yet.",
        facts: facts.toArray(),
        actions: [TASTE_ACTION],
        decision: null,
      };
    }

    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Taste candidate · rejected",
      title: `Rejected candidate: ${subject}`,
      explanation:
        "The favourite candidate was rejected. The taste and artist lists were not changed, and a later favourites sync keeps the rejection.",
      facts: facts.toArray(),
      actions: [TASTE_ACTION],
      decision: null,
    };
  }

  return explainFallback(event, payload, eventClass);
};
