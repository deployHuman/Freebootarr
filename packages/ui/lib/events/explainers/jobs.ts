import { jobLabel, scheduledTasksHref } from "../actions";
import { ACTION_LABEL, EVENT_TYPE, FACT_LABEL, JOB_STATUS } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asText, formatDurationMs } from "../format";
import type { EventExplainer } from "../types";

interface JobNarrative {
  readonly title: string;
  readonly explanation: string;
  readonly outcomeName: string;
}

export const explainJob: EventExplainer = (event, payload, eventClass) => {
  const jobId = event.subjectId ?? asText(payload.jobId);
  const label = jobLabel(jobId);
  const status =
    asText(payload.status) ??
    (event.type === EVENT_TYPE.jobFailed
      ? JOB_STATUS.failed
      : event.type === EVENT_TYPE.jobStarted
        ? JOB_STATUS.started
        : JOB_STATUS.finished);
  const error = asText(payload.error) ?? asText(payload.reason);
  const interrupted =
    payload.interrupted === true || (error !== null && /interrupted/i.test(error));
  const durationMs = asNumber(payload.durationMs);
  const narrative = jobNarrative(event.type, label, status, interrupted);

  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.jobId, jobId, true)
    .add(FACT_LABEL.status, status)
    .add(FACT_LABEL.error, error)
    .add(
      FACT_LABEL.duration,
      durationMs === null ? null : formatDurationMs(durationMs),
      true,
    )
    .add(FACT_LABEL.run, event.runId, true);

  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: `Job attempt · ${narrative.outcomeName}`,
    title: narrative.title,
    explanation: narrative.explanation,
    facts: facts.toArray(),
    actions: [{ href: scheduledTasksHref(jobId), label: ACTION_LABEL.scheduledTasks }],
    decision: null,
  };
};

function jobNarrative(
  type: string,
  label: string,
  status: string,
  interrupted: boolean,
): JobNarrative {
  if (type === EVENT_TYPE.jobStarted) {
    return {
      title: `“${label}” started`,
      explanation:
        "This row came from an older build that recorded every job start. Current builds record only abnormal attempts; successful runs stay in the job run history.",
      outcomeName: "started (older build)",
    };
  }
  if (interrupted) {
    return {
      title: `“${label}” was interrupted`,
      explanation:
        "The server stopped while this attempt was running. It was closed as failed so it is not silently forgotten; the next run still follows the schedule.",
      outcomeName: "interrupted",
    };
  }
  if (status === JOB_STATUS.failed) {
    return {
      title: `“${label}” failed`,
      explanation:
        "The scheduled attempt failed. The error below is what the job reported; the next attempt still happens on schedule.",
      outcomeName: "failed",
    };
  }
  if (status === JOB_STATUS.skipped) {
    return {
      title: `“${label}” was skipped`,
      explanation:
        "The previous attempt was still running when the next tick arrived, so this attempt did not start.",
      outcomeName: "skipped",
    };
  }
  if (status === JOB_STATUS.timedOut) {
    return {
      title: `“${label}” timed out`,
      explanation: "The attempt exceeded its time limit and was stopped before it finished.",
      outcomeName: "timed out",
    };
  }
  return {
    title: `“${label}” finished: ${status}`,
    explanation: `The job attempt closed with status ${status}.`,
    outcomeName: status,
  };
}
