import { DOWNLOADS_ACTION, LIBRARY_ACTION } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asText, decisionHint, formatScore } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

export const explainSubtitles: EventExplainer = (event, payload, eventClass) => {
  if (
    event.type !== EVENT_TYPE.subtitleWritten &&
    event.type !== EVENT_TYPE.subtitleRefused
  ) {
    return explainFallback(event, payload, eventClass);
  }

  const written = event.type === EVENT_TYPE.subtitleWritten;
  const language = asText(payload.language);
  const languages = asText(payload.languages);
  const provider = asText(payload.provider) ?? asText(payload.source);
  const targetPath =
    asText(payload.targetPath) ?? asText(payload.path) ?? asText(payload.file);
  const mediaPath = asText(payload.mediaPath);
  const score = asNumber(payload.score);
  const code = asText(payload.code);
  const reason = asText(payload.reason);
  const backupPath = asText(payload.backupPath);
  const bytes = asNumber(payload.bytes);
  const subjectId = event.subjectId;
  const subject =
    subjectId === null
      ? null
      : event.subjectKind === null
        ? subjectId
        : `${event.subjectKind} · ${subjectId}`;

  const facts = new EventFacts();
  facts.prepend(FACT_LABEL.subject, subject, true);
  facts
    .add(FACT_LABEL.language, language)
    .add(FACT_LABEL.languages, languages)
    .add(FACT_LABEL.provider, provider)
    .add(FACT_LABEL.path, targetPath, true)
    .add(FACT_LABEL.media, mediaPath, true)
    .add(FACT_LABEL.score, score === null ? null : formatScore(score), true)
    .add(FACT_LABEL.backupPath, backupPath, true)
    .addNumber(FACT_LABEL.bytes, bytes)
    .add(FACT_LABEL.code, code, true)
    .add(FACT_LABEL.reason, reason);

  const suffix = language === null ? "" : ` (${language})`;
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: written ? "Subtitle · written" : "Subtitle · refused",
    title: written
      ? `Subtitle sidecar written${suffix}`
      : `Subtitle refused${suffix}`,
    explanation: written
      ? "A subtitle provider's file was validated and saved as a sidecar next to the media file, so the media server can pick it up. The media file itself was not changed; when a backup path is shown, that was the sidecar it replaced."
      : "No subtitle sidecar was written for this target. The fetch or apply step refused the candidate, and the code and reason below say which check stopped it; the media file and its existing sidecars were left alone.",
    facts: facts.toArray(),
    actions: written ? [LIBRARY_ACTION] : [LIBRARY_ACTION, DOWNLOADS_ACTION],
    decision: decisionHint(payload),
  };
};
