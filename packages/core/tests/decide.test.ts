import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assessAll,
  COMPARATOR_STEPS,
  compareAssessments,
  decideUpgrade,
  explainWin,
  weightedScore,
  type CandidateAssessment,
  type DecidableRelease,
  type ExistingFile,
  type RankOptions,
  type UpgradeDecision,
  type UpgradeOptions,
} from "../src/decide/index.js";
import type { Gate } from "../src/domain.js";
import type { PolicyReason, Rating, Validation } from "../src/engine/types.js";
import { at } from "./support-at.js";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const WEIGHTS = { cf: 1 } as const;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function ageAgo(milliseconds: number): string {
  return new Date(NOW.getTime() - milliseconds).toISOString();
}

function rated(rank: number, components: Readonly<Record<string, number>> = {}): Rating {
  return { raterId: "tv.quality", raterVersion: 1, rank, label: `rank ${rank}`, components };
}

function approved(): Validation {
  return { outcome: "approved", gate: null, reasons: [] };
}

function blocked(outcome: "deferred" | "rejected", code: Gate, message: string): Validation {
  const reason: PolicyReason = {
    code,
    severity: outcome === "rejected" ? "reject" : "defer",
    message,
    source: "test.validator",
  };
  return { outcome, gate: code, reasons: [reason] };
}

interface CandidateSpec {
  id: string;
  rank: number;
  components?: Readonly<Record<string, number>>;
  revision?: DecidableRelease["revision"];
  protocol?: "torrent" | "usenet";
  sizeBytes?: number | null;
  publishedAt?: string | null;
  seeders?: number | null;
  preferredProtocol?: boolean;
  validation?: Validation;
}

function candidate(spec: CandidateSpec): CandidateAssessment {
  return {
    candidateId: spec.id,
    release: {
      indexerId: "indexer-a",
      protocol: spec.protocol ?? "torrent",
      sizeBytes: spec.sizeBytes === undefined ? 1_000 : spec.sizeBytes,
      publishedAt: spec.publishedAt === undefined ? null : spec.publishedAt,
      seeders: spec.seeders === undefined ? 100 : spec.seeders,
      qualityRank: spec.rank,
      revision: spec.revision === undefined ? null : spec.revision,
      ...(spec.preferredProtocol === undefined
        ? {}
        : { preferredProtocol: spec.preferredProtocol }),
    },
    rating: rated(spec.rank, spec.components ?? {}),
    validation: spec.validation ?? approved(),
  };
}

function options(overrides: Partial<RankOptions> = {}): RankOptions {
  return { weights: WEIGHTS, now: NOW, ...overrides };
}

function upgradeOptions(overrides: Partial<UpgradeOptions> = {}): UpgradeOptions {
  return { weights: WEIGHTS, now: NOW, ...overrides };
}

function ids(assessments: readonly CandidateAssessment[]): string[] {
  return assessments.map((assessment) => assessment.candidateId);
}

function gateOf(decision: UpgradeDecision): Gate | null {
  return decision.upgrade ? null : decision.gate;
}

test("the comparator order is exported and fixed", () => {
  assert.deepEqual(COMPARATOR_STEPS, [
    "quality",
    "revision",
    "score",
    "protocol",
    "seeders",
    "age",
    "size",
    "id",
  ]);
});

test("a better quality rank always beats a wildly higher format score", () => {
  const web = candidate({ id: "web-1080p", rank: 7, components: { cf: 1 } });
  const bluray = candidate({ id: "bluray-1080p", rank: 8, components: { cf: 0.1 } });
  const weights = { cf: 10 };

  assert.equal(weightedScore(web.rating.components, weights), 10);
  assert.equal(weightedScore(bluray.rating.components, weights), 1);

  const { ranked } = assessAll([web, bluray], options({ weights }));
  assert.deepEqual(ids(ranked), ["bluray-1080p", "web-1080p"]);
  assert.equal(explainWin(ranked, options({ weights })).beats[0]?.reason, "quality");
});

test("an unknown quality rank sorts last, never first", () => {
  const unknown = candidate({ id: "a-unknown", rank: -1, components: { cf: 1 } });
  const lowest = candidate({ id: "z-lowest", rank: 0, components: { cf: 0 } });

  const { ranked } = assessAll([unknown, lowest], options());
  assert.deepEqual(ids(ranked), ["z-lowest", "a-unknown"]);
  assert.equal(explainWin(ranked, options()).beats[0]?.reason, "quality");
});

test("revision decides before the weighted score", () => {
  const scored = candidate({
    id: "z-scored",
    rank: 5,
    components: { cf: 1 },
    revision: { version: 0, proper: false, repack: false },
  });
  const revised = candidate({
    id: "a-revised",
    rank: 5,
    components: { cf: 0 },
    revision: { version: 9, proper: true, repack: false },
  });

  // A proper of the same quality is the better artefact; a format score is a
  // preference. Reversing these would let a preferred tag beat a correction.
  const { ranked } = assessAll([scored, revised], options());
  assert.deepEqual(ids(ranked), ["a-revised", "z-scored"]);
  assert.equal(explainWin(ranked, options()).beats[0]?.reason, "revision");

  // With equal revisions the score decides, so the higher one wins.
  const sameRevision = candidate({
    id: "z-better-score",
    rank: 5,
    components: { cf: 1 },
    revision: { version: 9, proper: true, repack: false },
  });
  const equal = assessAll([sameRevision, revised], options());
  assert.deepEqual(ids(equal.ranked), ["z-better-score", "a-revised"]);
  assert.equal(explainWin(equal.ranked, options()).beats[0]?.reason, "score");
});

test("proper beats a plain release, and repack is not a ranking gain", () => {
  const proper = candidate({
    id: "z-proper-v0",
    rank: 5,
    revision: { version: 0, proper: true, repack: false },
  });
  const repack = candidate({
    id: "z-repack-v0",
    rank: 5,
    revision: { version: 0, proper: false, repack: true },
  });
  const plain = candidate({
    id: "a-plain-v5",
    rank: 5,
    revision: { version: 5, proper: false, repack: false },
  });

  // A proper outranks everything; a repack and a plain release of the same
  // version tie, so the id breaks it. A repack is a redistribution, not a
  // better encode, and `decideUpgrade` ignores it for the same reason.
  const { ranked } = assessAll([plain, repack, proper], options());
  assert.deepEqual(ids(ranked), ["z-proper-v0", "a-plain-v5", "z-repack-v0"]);
  assert.deepEqual(
    assessAll([repack, plain], options()).ranked.map((entry) => entry.rating.rank),
    [5, 5],
  );

  const v1 = candidate({ id: "v1", rank: 5, revision: { version: 1, proper: false, repack: false } });
  const v2 = candidate({ id: "v2", rank: 5, revision: { version: 2, proper: false, repack: false } });
  assert.deepEqual(ids(assessAll([v1, v2], options()).ranked), ["v2", "v1"]);
});

test("seeders compare in log bands so one outlier cannot dominate", () => {
  const one = candidate({ id: "a-one", rank: 5, seeders: 1 });
  const two = candidate({ id: "b-two", rank: 5, seeders: 2 });
  const sameBand = assessAll([one, two], options()).ranked;
  assert.deepEqual(ids(sameBand), ["a-one", "b-two"]);
  assert.equal(explainWin(sameBand, options()).beats[0]?.reason, "id");

  const ten = candidate({ id: "a-ten", rank: 5, seeders: 10 });
  const eleven = candidate({ id: "z-eleven", rank: 5, seeders: 11 });
  const nextBand = assessAll([ten, eleven], options()).ranked;
  assert.deepEqual(ids(nextBand), ["z-eleven", "a-ten"]);
  assert.equal(explainWin(nextBand, options()).beats[0]?.reason, "seeders");

  const zero = candidate({ id: "a-zero", rank: 5, seeders: 0 });
  const oneSeeder = candidate({ id: "z-one", rank: 5, seeders: 1 });
  assert.deepEqual(ids(assessAll([zero, oneSeeder], options()).ranked), ["z-one", "a-zero"]);

  const fifty = candidate({ id: "a-fifty", rank: 5, seeders: 50 });
  const fiftyOne = candidate({ id: "z-fifty-one", rank: 5, seeders: 51 });
  assert.deepEqual(ids(assessAll([fifty, fiftyOne], options()).ranked), ["z-fifty-one", "a-fifty"]);
});

test("usenet is not penalised by the seeder step", () => {
  const torrent = candidate({ id: "a-torrent", rank: 5, protocol: "torrent", seeders: 500 });
  const usenet = candidate({ id: "z-usenet", rank: 5, protocol: "usenet", seeders: null });

  const ranked = assessAll([torrent, usenet], options()).ranked;
  assert.deepEqual(ids(ranked), ["a-torrent", "z-usenet"]);
  assert.equal(explainWin(ranked, options()).beats[0]?.reason, "id");
});

test("a declared preferred protocol decides before seeders, and a release flag wins", () => {
  const torrent = candidate({ id: "a-torrent", rank: 5, protocol: "torrent", seeders: 500 });
  const usenet = candidate({ id: "z-usenet", rank: 5, protocol: "usenet" });
  const preferUsenet = options({ preferredProtocol: "usenet" });

  const ranked = assessAll([torrent, usenet], preferUsenet).ranked;
  assert.deepEqual(ids(ranked), ["z-usenet", "a-torrent"]);
  assert.equal(explainWin(ranked, preferUsenet).beats[0]?.reason, "protocol");

  const flagged = candidate({
    id: "z-usenet",
    rank: 5,
    protocol: "usenet",
    preferredProtocol: true,
  });
  const declared = candidate({
    id: "a-torrent",
    rank: 5,
    protocol: "torrent",
    preferredProtocol: false,
    seeders: 500,
  });
  assert.deepEqual(
    ids(assessAll([declared, flagged], options({ preferredProtocol: "torrent" })).ranked),
    ["z-usenet", "a-torrent"],
  );
});

test("age separates two usenet candidates, youngest first, and ignores torrents", () => {
  const usenet = { protocol: "usenet" as const };

  const older = candidate({ id: "z-older", rank: 5, publishedAt: ageAgo(2 * HOUR_MS), ...usenet });
  const newer = candidate({ id: "a-newer", rank: 5, publishedAt: ageAgo(30 * MINUTE_MS), ...usenet });
  const ranked = assessAll([older, newer], options()).ranked;
  assert.deepEqual(ids(ranked), ["a-newer", "z-older"]);
  assert.equal(explainWin(ranked, options()).beats[0]?.reason, "age");

  // Within one band, age says nothing and the id decides.
  const tenMinutes = candidate({ id: "a-ten", rank: 5, publishedAt: ageAgo(10 * MINUTE_MS), ...usenet });
  const thirtyMinutes = candidate({ id: "z-thirty", rank: 5, publishedAt: ageAgo(30 * MINUTE_MS), ...usenet });
  const sameBand = assessAll([thirtyMinutes, tenMinutes], options()).ranked;
  assert.deepEqual(ids(sameBand), ["a-ten", "z-thirty"]);
  assert.equal(explainWin(sameBand, options()).beats[0]?.reason, "id");

  // A torrent's age is not a quality signal at all.
  const oldTorrent = candidate({ id: "a-old-torrent", rank: 5, publishedAt: ageAgo(30 * DAY_MS) });
  const newTorrent = candidate({ id: "z-new-torrent", rank: 5, publishedAt: ageAgo(10 * MINUTE_MS) });
  const torrents = assessAll([oldTorrent, newTorrent], options()).ranked;
  assert.deepEqual(ids(torrents), ["a-old-torrent", "z-new-torrent"]);
  assert.equal(explainWin(torrents, options()).beats[0]?.reason, "id");
});

test("size prefers the closest to preferred, larger when unset, and null is last", () => {
  const small = candidate({ id: "small", rank: 5, sizeBytes: 4_000 });
  const large = candidate({ id: "large", rank: 5, sizeBytes: 10_000 });

  assert.deepEqual(ids(assessAll([large, small], options({ preferredSizeBytes: 5_000 })).ranked), [
    "small",
    "large",
  ]);
  assert.deepEqual(ids(assessAll([small, large], options()).ranked), ["large", "small"]);

  const unknown = candidate({ id: "a-unknown", rank: 5, sizeBytes: null });
  assert.deepEqual(ids(assessAll([unknown, large], options()).ranked), ["large", "a-unknown"]);
  assert.deepEqual(
    ids(assessAll([unknown, small], options({ preferredSizeBytes: 4_000 })).ranked),
    ["small", "a-unknown"],
  );
});

test("candidates identical on every step tie-break on id, deterministically", () => {
  const specs = ["e", "c", "a", "d", "b"].map((id) => candidate({ id, rank: 5 }));

  const forward = ids(assessAll(specs, options()).ranked);
  assert.deepEqual(forward, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(ids(assessAll([...specs].reverse(), options()).ranked), forward);

  const outcome = compareAssessments(at(specs, 0), at(specs, 1), options());
  assert.deepEqual(outcome, { order: 1, step: "id" });
});

test("deferred and rejected candidates are partitioned with their reasons intact", () => {
  const deferred = blocked("deferred", "delay_not_elapsed", "waiting for the delay profile");
  const rejected = blocked("rejected", "size_above_max", "120 GiB exceeds the profile limit");

  const approvedCandidate = candidate({ id: "approved-one", rank: 7 });
  const deferredCandidate = candidate({ id: "deferred-one", rank: 8, validation: deferred });
  const rejectedCandidate = candidate({ id: "rejected-one", rank: 9, validation: rejected });

  const result = assessAll([rejectedCandidate, approvedCandidate, deferredCandidate], options());

  assert.deepEqual(ids(result.ranked), ["approved-one"]);
  assert.deepEqual(result.excluded, [
    {
      candidateId: "deferred-one",
      outcome: "deferred",
      gate: "delay_not_elapsed",
      reasons: deferred.reasons,
    },
    {
      candidateId: "rejected-one",
      outcome: "rejected",
      gate: "size_above_max",
      reasons: rejected.reasons,
    },
  ]);
  assert.equal(result.excluded[0]?.reasons, deferred.reasons);
});

test("a missing weight is an error, never a zero", () => {
  const scored = candidate({ id: "scored", rank: 5, components: { cf: 1 } });

  assert.throws(() => assessAll([scored], options({ weights: {} })), /no finite weight for component cf/);
  assert.throws(
    () => assessAll([scored], options({ weights: { cf: Number.NaN } })),
    /weight for cf must be a finite number/,
  );
  assert.throws(() => weightedScore({ cf: 1 }, {}), TypeError);
});

test("explainWin names the deciding step behind every pairwise loss", () => {
  const a = candidate({ id: "a", rank: 8, components: { cf: 1 } });
  const b = candidate({ id: "b", rank: 8, components: { cf: 0.5 } });
  const c = candidate({ id: "c", rank: 7, components: { cf: 1 } });

  const { ranked } = assessAll([c, b, a], options());
  assert.deepEqual(ids(ranked), ["a", "b", "c"]);
  assert.deepEqual(explainWin(ranked, options()), {
    winner: "a",
    beats: [
      { candidateId: "b", reason: "score" },
      { candidateId: "c", reason: "quality" },
    ],
  });
});

test("explainWin refuses an empty or unordered list instead of inventing a reason", () => {
  assert.throws(() => explainWin([], options()), RangeError);

  const low = candidate({ id: "low", rank: 4 });
  const high = candidate({ id: "high", rank: 9 });
  assert.throws(() => explainWin([low, high], options()), /not in comparator order/);
});

test("a better quality rank upgrades the file", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: null,
    components: { cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const better = candidate({ id: "better", rank: 8, components: { cf: 0 } });

  assert.deepEqual(decideUpgrade({ candidate: better, existing, options: upgradeOptions() }), {
    upgrade: true,
    because: "quality",
  });
});

test("a lower quality rank is refused even when the edition is better, by default", () => {
  // The default is the interesting half: an edition is an attribute, so a better
  // one does not license losing bitrate unless the operator said it may.
  const existing: ExistingFile = {
    qualityRank: 8,
    revision: null,
    components: { preferred_edition: 0, cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const remaster = candidate({
    id: "remaster",
    rank: 7,
    components: { preferred_edition: 2, cf: 0 },
  });

  const decision = decideUpgrade({ candidate: remaster, existing, options: upgradeOptions() });
  assert.equal(decision.upgrade, false);
  assert.equal(gateOf(decision), "upgrade_denied");
});

test("with the lever on, a strictly better edition replaces a better encode", () => {
  const existing: ExistingFile = {
    qualityRank: 8,
    revision: null,
    components: { preferred_edition: 0, cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const remaster = candidate({
    id: "remaster",
    rank: 7,
    components: { preferred_edition: 2, cf: 0 },
  });

  assert.deepEqual(
    decideUpgrade({
      candidate: remaster,
      existing,
      options: upgradeOptions({ editionOutranksBitrate: true }),
    }),
    { upgrade: true, because: "edition" },
  );
});

test("the lever does not fire on a gain in some other component", () => {
  const existing: ExistingFile = {
    qualityRank: 8,
    revision: null,
    components: { preferred_edition: 0, preferred_group: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  // A preferred release group and a big custom-format score, same edition: none
  // of that is a reason to lose bitrate.
  const flashy = candidate({
    id: "flashy",
    rank: 7,
    components: { preferred_edition: 0, preferred_group: 3, cf: 5 },
  });

  const decision = decideUpgrade({
    candidate: flashy,
    existing,
    options: upgradeOptions({ editionOutranksBitrate: true, weights: { cf: 10, preferred_group: 10 } }),
  });
  assert.equal(decision.upgrade, false);
  assert.match(String(gateOf(decision)), /upgrade_denied/);
});

test("the lever cannot prove an edition against a pre-format import", () => {
  // `existing.components: null` is scored as zero elsewhere, but an edition gain
  // needs something to compare against — an absent record is no gain.
  const existing: ExistingFile = {
    qualityRank: 8,
    revision: null,
    components: null,
    importedAt: ageAgo(DAY_MS),
  };
  const remaster = candidate({
    id: "remaster",
    rank: 7,
    components: { preferred_edition: 2 },
  });

  const decision = decideUpgrade({
    candidate: remaster,
    existing,
    options: upgradeOptions({ editionOutranksBitrate: true }),
  });
  assert.equal(decision.upgrade, false);
});

test("the lever still respects the format cutoff", () => {
  const existing: ExistingFile = {
    qualityRank: 8,
    revision: null,
    components: { preferred_edition: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const remaster = candidate({
    id: "remaster",
    rank: 7,
    components: { preferred_edition: 2 },
  });

  const decision = decideUpgrade({
    candidate: remaster,
    existing,
    options: upgradeOptions({ editionOutranksBitrate: true, formatCutoffRank: 8 }),
  });
  assert.equal(decision.upgrade, false);
  assert.match(String(decision.upgrade === false ? decision.reason : ""), /format cutoff/);
});

test("a lower quality rank never wins on a higher format score", () => {
  const existing: ExistingFile = {
    qualityRank: 8,
    revision: null,
    components: { cf: 0.1 },
    importedAt: ageAgo(DAY_MS),
  };
  const flashy = candidate({ id: "flashy", rank: 7, components: { cf: 1 } });

  const decision = decideUpgrade({
    candidate: flashy,
    existing,
    options: upgradeOptions({ weights: { cf: 10 } }),
  });
  assert.equal(decision.upgrade, false);
  assert.equal(gateOf(decision), "upgrade_denied");
});

test("an equal quality with a worse revision is refused with revision_not_better", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: { version: 2, proper: false },
    components: { cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const worse = candidate({
    id: "worse",
    rank: 7,
    revision: { version: 1, proper: false, repack: false },
  });

  const decision = decideUpgrade({ candidate: worse, existing, options: upgradeOptions() });
  assert.equal(decision.upgrade, false);
  assert.equal(gateOf(decision), "revision_not_better");
});

test("an equal revision upgrades only above the minimum score increment", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: null,
    components: { cf: 0.25 },
    importedAt: ageAgo(DAY_MS),
  };
  const betterByHalf = candidate({ id: "half", rank: 7, components: { cf: 0.75 } });

  const refused = decideUpgrade({
    candidate: betterByHalf,
    existing,
    options: upgradeOptions({ minimumScoreIncrement: 1 }),
  });
  assert.equal(refused.upgrade, false);
  assert.equal(gateOf(refused), "format_score_improvement_too_small");

  const accepted = decideUpgrade({
    candidate: betterByHalf,
    existing,
    options: upgradeOptions({ minimumScoreIncrement: 0.5 }),
  });
  assert.deepEqual(accepted, { upgrade: true, because: "score" });
});

test("a proper upgrades a file imported within the week", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: null,
    components: { cf: 0 },
    importedAt: ageAgo(2 * DAY_MS),
  };
  const proper = candidate({
    id: "proper",
    rank: 7,
    revision: { version: 0, proper: true, repack: false },
  });

  assert.deepEqual(decideUpgrade({ candidate: proper, existing, options: upgradeOptions() }), {
    upgrade: true,
    because: "revision",
  });
});

test("a proper for a file imported over a week ago is refused", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: null,
    components: { cf: 0 },
    importedAt: ageAgo(8 * DAY_MS),
  };
  const proper = candidate({
    id: "proper",
    rank: 7,
    revision: { version: 0, proper: true, repack: false },
  });

  const decision = decideUpgrade({ candidate: proper, existing, options: upgradeOptions() });
  assert.equal(decision.upgrade, false);
  assert.equal(gateOf(decision), "upgrade_denied");
});

test("a repack alone does not re-grab a file whose record cannot store it", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: { version: 1, proper: false },
    components: { cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const repack = candidate({
    id: "repack",
    rank: 7,
    revision: { version: 1, proper: false, repack: true },
    components: { cf: 0 },
  });

  const decision = decideUpgrade({ candidate: repack, existing, options: upgradeOptions() });
  assert.equal(decision.upgrade, false);
  assert.equal(gateOf(decision), "already_imported");
});

test("nothing to improve is already_imported, a worse score is upgrade_denied", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: null,
    components: { cf: 0.5 },
    importedAt: ageAgo(DAY_MS),
  };

  const same = candidate({ id: "same", rank: 7, components: { cf: 0.5 } });
  assert.equal(gateOf(decideUpgrade({ candidate: same, existing, options: upgradeOptions() })), "already_imported");

  const worse = candidate({ id: "worse", rank: 7, components: { cf: 0.25 } });
  assert.equal(
    gateOf(decideUpgrade({ candidate: worse, existing, options: upgradeOptions() })),
    "upgrade_denied",
  );
});

test("the quality cutoff stops further quality upgrades once the file reaches it", () => {
  const existing: ExistingFile = {
    qualityRank: 8,
    revision: null,
    components: { cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const better = candidate({ id: "better", rank: 9 });

  const stopped = decideUpgrade({
    candidate: better,
    existing,
    options: upgradeOptions({ qualityCutoffRank: 8 }),
  });
  assert.equal(stopped.upgrade, false);
  assert.equal(gateOf(stopped), "cutoff_met");

  const below = decideUpgrade({
    candidate: candidate({ id: "same", rank: 8, components: { cf: 0.5 } }),
    existing: { ...existing, components: { cf: 0 } },
    options: upgradeOptions({ qualityCutoffRank: 8 }),
  });
  assert.deepEqual(below, { upgrade: true, because: "score" }, "a format gain still upgrades at cutoff");

  assert.throws(
    () =>
      decideUpgrade({
        candidate: better,
        existing,
        options: upgradeOptions({ qualityCutoffRank: -1 }),
      }),
    /qualityCutoffRank/,
  );
});

test("upgrades disabled refuses even a better quality", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: null,
    components: { cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const better = candidate({ id: "better", rank: 8 });

  const decision = decideUpgrade({
    candidate: better,
    existing,
    options: upgradeOptions({ upgradesAllowed: false }),
  });
  assert.equal(decision.upgrade, false);
  assert.equal(gateOf(decision), "upgrade_denied");
});

test("the format cutoff stops score upgrades but not revision upgrades", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: null,
    components: { cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const cutoff = { formatCutoffRank: 7 };

  const scored = candidate({ id: "scored", rank: 7, components: { cf: 1 } });
  const scoreDecision = decideUpgrade({ candidate: scored, existing, options: upgradeOptions(cutoff) });
  assert.equal(scoreDecision.upgrade, false);
  assert.equal(gateOf(scoreDecision), "upgrade_denied");

  const revised = candidate({
    id: "revised",
    rank: 7,
    revision: { version: 3, proper: false, repack: false },
    components: { cf: 0 },
  });
  assert.deepEqual(decideUpgrade({ candidate: revised, existing, options: upgradeOptions(cutoff) }), {
    upgrade: true,
    because: "revision",
  });
});

test("an imported file with unknown quality is not a baseline", () => {
  const existing: ExistingFile = {
    qualityRank: -1,
    revision: null,
    components: { cf: 0 },
    importedAt: ageAgo(DAY_MS),
  };
  const better = candidate({ id: "better", rank: 9 });

  const decision = decideUpgrade({ candidate: better, existing, options: upgradeOptions() });
  assert.equal(decision.upgrade, false);
  assert.equal(gateOf(decision), "upgrade_denied");
});

test("a file with no component record can still be beaten once", () => {
  const existing: ExistingFile = {
    qualityRank: 7,
    revision: null,
    components: null,
    importedAt: ageAgo(DAY_MS),
  };
  const scored = candidate({ id: "scored", rank: 7, components: { cf: 0.5 } });

  assert.deepEqual(decideUpgrade({ candidate: scored, existing, options: upgradeOptions() }), {
    upgrade: true,
    because: "score",
  });
});

test("a stored rank is only compared against the ladder that produced it", () => {
  const assessment = candidate({ id: "c1", rank: 6, components: { cf: 0 } });
  const base = {
    qualityRank: 6,
    revision: { version: 0, proper: false },
    importedAt: "2026-12-01T00:00:00Z",
  };

  // Same rater: the comparison is meaningful and the file is already as good.
  assert.deepEqual(
    decideUpgrade({
      candidate: assessment,
      existing: { ...base, raterId: "tv.quality", raterVersion: 1 },
      options: options(),
    }),
    { upgrade: false, gate: "already_imported", reason: "the imported file already scores 0" },
  );

  // A newer ladder shifts ranks; comparing across them would be a guess.
  const shifted = decideUpgrade({
    candidate: assessment,
    existing: { ...base, raterId: "tv.quality", raterVersion: 2 },
    options: options(),
  });
  assert.equal(shifted.upgrade, false);
  if (shifted.upgrade) return;
  assert.equal(shifted.gate, "upgrade_denied");
  assert.match(shifted.reason, /Re-rank the existing file/);
});
