import {
  DECISIONS_ACTION,
  RSS_ACTION,
  SCORING_ACTION,
  wantedAction,
} from "../actions";
import {
  DECISION_ACTION,
  DECISION_GATE,
  DECISION_OUTCOME,
  EVENT_TYPE,
  FACT_LABEL,
} from "../constants";
import { EventFacts } from "../facts";
import {
  asNumber,
  asRecord,
  asText,
  capitalise,
  decisionHint,
  formatScore,
  humanise,
  reasonMessages,
} from "../format";
import type { EventExplainer } from "../types";

const DECISION_STAGE_DISCOVERY = "Discovery search";

export const explainDecision: EventExplainer = (event, payload, eventClass) => {
  const subject = asText(payload.subjectName) ?? event.subjectId ?? "this item";
  const action = asText(payload.action) ?? "decision";
  const outcome = asText(payload.outcome) ?? "recorded";
  const gate = asText(payload.gate);
  const score = asNumber(payload.score);
  const quality = asRecord(payload.quality);
  const qualityLabel = asText(quality?.label);
  const qualityRank = asNumber(quality?.rank);
  const raterId = asText(quality?.raterId);
  const raterVersion = asNumber(quality?.raterVersion);
  const release = asRecord(payload.release);
  const releaseIdentity = asText(release?.identity);
  const messages = reasonMessages(payload.reasons);
  const gateText = gate === null ? "" : ` (${humanise(gate)})`;
  const isDiscovery = action === DECISION_ACTION.search;

  const narrative = decisionNarrative({
    subject,
    outcome,
    action,
    gate,
    gateText,
    isDiscovery,
  });

  const facts = new EventFacts();
  if (score !== null) facts.add(FACT_LABEL.score, formatScore(score), true);
  if (isDiscovery) facts.add(FACT_LABEL.stage, DECISION_STAGE_DISCOVERY);
  if (qualityLabel !== null) {
    facts.add(
      FACT_LABEL.quality,
      qualityWithProvenance(qualityLabel, qualityRank, raterId, raterVersion),
    );
  }
  if (gate !== null) facts.add(FACT_LABEL.gate, humanise(gate), true);
  if (messages.length > 0) facts.add(FACT_LABEL.reasons, messages.join("; "));
  if (releaseIdentity !== null) facts.add(FACT_LABEL.releaseKey, releaseIdentity, true);
  if (event.runId !== null) facts.add(FACT_LABEL.run, event.runId, true);
  if (event.subjectId !== null) facts.add(FACT_LABEL.itemId, event.subjectId, true);

  const hint = decisionHint(payload);
  const scoreText = score === null ? "" : ` · score ${formatScore(score)}`;
  const stage = isDiscovery ? "Discovery decision" : `${capitalise(action)} decision`;
  const subclass = `${stage} · ${narrative.outcomeName}${gateText}${scoreText}`;
  const actions = [
    ...(hint === null ? [] : [DECISIONS_ACTION]),
    wantedAction(event.mediaType),
    SCORING_ACTION,
    ...(isDiscovery ? [RSS_ACTION] : []),
  ];

  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass,
    title: narrative.title,
    explanation: narrative.explanation,
    facts: facts.toArray(),
    actions,
    decision: hint,
  };
};

interface DecisionNarrativeInput {
  readonly subject: string;
  readonly outcome: string;
  readonly action: string;
  readonly gate: string | null;
  readonly gateText: string;
  readonly isDiscovery: boolean;
}

interface DecisionNarrative {
  readonly title: string;
  readonly explanation: string;
  readonly outcomeName: string;
}

function decisionNarrative(input: DecisionNarrativeInput): DecisionNarrative {
  const { subject, outcome, action, gate, gateText, isDiscovery } = input;
  switch (outcome) {
    case DECISION_OUTCOME.published:
      return {
        title: `Published “${subject}”`,
        explanation: isDiscovery
          ? `Discovery scored this release at or above the minimum score and passed it forward. When the pass came from RSS sync, the ${EVENT_TYPE.wantedAdded} event beside it is where the release lands on the wanted list.`
          : "The release was published for acquisition.",
        outcomeName: "published",
      };
    case DECISION_OUTCOME.belowFloor:
      return {
        title: `Below floor: “${subject}”`,
        explanation:
          "Discovery scored this release below the minimum score, so it was recorded but not published. Adjust the minimum score under Settings → Media → Scoring if this cut is wrong.",
        outcomeName: "below floor",
      };
    case DECISION_OUTCOME.rejected:
      return {
        title: `Rejected “${subject}”${gateText}`,
        explanation:
          "A rule rejected this release before it could be published. The gate and reasons below name the rule that stopped it.",
        outcomeName: "rejected",
      };
    case DECISION_OUTCOME.deferred:
      return {
        title: `Deferred “${subject}”${gateText}`,
        explanation:
          gate === DECISION_GATE.superseded
            ? "Another candidate for the same subject scored higher in this pass, so this one was held back for now — it was not rejected."
            : gate === DECISION_GATE.sourceCap
              ? "The per-source limit was reached in this pass, so this candidate was held back for now — it was not rejected."
              : "This candidate was held back for this pass; it was not rejected.",
        outcomeName: "deferred",
      };
    case DECISION_OUTCOME.approved:
      return {
        title: `Approved “${subject}”`,
        explanation: "The decision engine approved this candidate.",
        outcomeName: "approved",
      };
    default:
      return {
        title: `${capitalise(humanise(outcome))}: “${subject}”`,
        explanation: `The decision engine recorded this ${action} action with outcome ${outcome}.`,
        outcomeName: humanise(outcome),
      };
  }
}

function qualityWithProvenance(
  qualityLabel: string,
  qualityRank: number | null,
  raterId: string | null,
  raterVersion: number | null,
): string {
  return [
    qualityLabel,
    qualityRank === null ? null : `rank ${qualityRank}`,
    raterId === null ? null : `${raterId}${raterVersion === null ? "" : ` v${raterVersion}`}`,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}
