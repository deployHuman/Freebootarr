import { jobLabel, LIBRARY_ACTION, scheduledTasksHref } from "../actions";
import { ACTION_LABEL, EVENT_TYPE, FACT_LABEL, JOB_ID } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asRecord, asText } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

const MUSIC_ENRICH_STATUS = {
  preview: "preview",
  done: "done",
  review: "review",
  skipped: "skipped",
  failed: "failed",
} as const;

interface AlbumNarrative {
  readonly title: string;
  readonly explanation: string;
  readonly outcomeName: string;
}

export const explainMusicEnrich: EventExplainer = (event, payload, eventClass) => {
  if (event.type !== EVENT_TYPE.musicEnrichSettled) {
    return explainFallback(event, payload, eventClass);
  }

  const jobId = event.subjectId ?? asText(payload.jobId) ?? JOB_ID.musicEnrich;
  const status = asText(payload.status) ?? "unknown";
  const catalogKey = asText(payload.catalogKey);
  const releaseMbid = asText(payload.releaseMbid);
  const reason = asText(payload.reason);
  const retryAt = asText(payload.retryAt);
  const counts = asRecord(payload.counts);
  const count = (key: string): number | null => asNumber(counts?.[key]);
  const tagsWritten = count("tagsWritten");
  const artifactsWritten = count("artifactsWritten");
  const narrative = albumNarrative(status, retryAt !== null, tagsWritten, artifactsWritten);

  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.status, status)
    .add(FACT_LABEL.jobId, jobId, true)
    .add(FACT_LABEL.catalogKey, catalogKey, true)
    .add(FACT_LABEL.releaseMbid, releaseMbid, true)
    .add(FACT_LABEL.retryAt, retryAt, true)
    .add(FACT_LABEL.reason, reason);
  if (counts !== null) {
    facts
      .addNumber(FACT_LABEL.files, count("files"))
      .addNumber(FACT_LABEL.matched, count("matched"))
      .addNumber(FACT_LABEL.tagsPlanned, count("tagsPlanned"))
      .addNumber(FACT_LABEL.tagsWritten, tagsWritten)
      .addNumber(FACT_LABEL.tagsSkipped, count("tagsSkipped"))
      .addNumber(FACT_LABEL.tagsRefused, count("tagsRefused"))
      .addNumber(FACT_LABEL.tagsFailed, count("tagsFailed"))
      .addNumber(FACT_LABEL.artifactsPlanned, count("artifactsPlanned"))
      .addNumber(FACT_LABEL.artifactsWritten, artifactsWritten)
      .addNumber(FACT_LABEL.artifactsSkipped, count("artifactsSkipped"))
      .addNumber(FACT_LABEL.artifactsRefused, count("artifactsRefused"))
      .addNumber(FACT_LABEL.artifactsFailed, count("artifactsFailed"));
  }

  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: `Music enrichment · ${narrative.outcomeName}`,
    title: narrative.title,
    explanation: narrative.explanation,
    facts: facts.toArray(),
    actions: [
      LIBRARY_ACTION,
      { href: scheduledTasksHref(jobId), label: ACTION_LABEL.scheduledTasks },
    ],
    decision: null,
  };
};

function albumNarrative(
  status: string,
  retrying: boolean,
  tagsWritten: number | null,
  artifactsWritten: number | null,
): AlbumNarrative {
  const jobNote = `This row records one album settling inside the “${jobLabel(JOB_ID.musicEnrich)}” job, not the job attempt itself.`;

  if (status === MUSIC_ENRICH_STATUS.done) {
    const written =
      tagsWritten !== null && artifactsWritten !== null
        ? `: ${tagsWritten} ${tagsWritten === 1 ? "tag" : "tags"}, ${artifactsWritten} ${artifactsWritten === 1 ? "artifact" : "artifacts"} written`
        : "";
    return {
      title: `Album music enrichment done${written}`,
      explanation: `The job matched this album and wrote its metadata for the counts below. ${jobNote}`,
      outcomeName: "done",
    };
  }
  if (status === MUSIC_ENRICH_STATUS.review) {
    return {
      title: "Album music enrichment needs review",
      explanation: `The lookup found more than one plausible release, so nothing was written and the album was queued for a review decision. ${jobNote}`,
      outcomeName: "needs review",
    };
  }
  if (status === MUSIC_ENRICH_STATUS.skipped) {
    return {
      title: "Album music enrichment skipped",
      explanation: `Enrichment skipped this album without writing metadata; the reason below says why. ${jobNote}`,
      outcomeName: "skipped",
    };
  }
  if (status === MUSIC_ENRICH_STATUS.preview) {
    return {
      title: "Album music enrichment previewed",
      explanation: `Enrichment planned the changes for this album without writing files. ${jobNote}`,
      outcomeName: "previewed",
    };
  }
  if (status === MUSIC_ENRICH_STATUS.failed) {
    if (retrying) {
      return {
        title: "Album music enrichment failed; retry scheduled",
        explanation: `Enrichment failed for this album and the queue scheduled another attempt at the retry time below. ${jobNote}`,
        outcomeName: "failed, retry scheduled",
      };
    }
    return {
      title: "Album music enrichment failed",
      explanation: `Enrichment failed for this album and will not be retried automatically; the reason below is what the provider or writer reported. ${jobNote}`,
      outcomeName: "failed",
    };
  }
  return {
    title: `Album music enrichment settled: ${status}`,
    explanation: `Enrichment recorded this album with status ${status}. ${jobNote}`,
    outcomeName: status,
  };
}
