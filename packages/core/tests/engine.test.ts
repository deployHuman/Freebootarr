import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createPolicies,
  createQualityRater,
  episodeIdentityValidator,
  minSeeders,
  MediaPolicy,
  placeTv,
  qualityKnownValidator,
  TV_QUALITY_LADDER,
  preferredEditionScorer,
  preferredGroupScorer,
  sizeForRuntime,
  type MovieCandidate,
  type MusicCandidate,
  type TvCandidate,
} from "../src/engine/index.js";

function show(overrides: Partial<TvCandidate> = {}): TvCandidate {
  return { title: "Show", ...overrides };
}

function film(overrides: Partial<MovieCandidate> = {}): MovieCandidate {
  return { title: "Film", ...overrides };
}

function release(overrides: Partial<MusicCandidate> = {}): MusicCandidate {
  return { title: "Release", ...overrides };
}

test("the TV ladder is ordinal: remux beats blu-ray beats web beats SDTV", () => {
  const { tv } = createPolicies();
  const rank = (candidate: TvCandidate) => tv.rate(candidate).rank;

  assert.ok(
    rank(show({ source: "remux", resolution: "2160p" })) >
      rank(show({ source: "bluray", resolution: "2160p" })),
  );
  assert.ok(
    rank(show({ source: "bluray", resolution: "2160p" })) >
      rank(show({ source: "web", resolution: "2160p" })),
  );
  assert.ok(
    rank(show({ source: "web", resolution: "1080p" })) >
      rank(show({ source: "web", resolution: "720p" })),
  );
  assert.ok(
    rank(show({ source: "web", resolution: "720p" })) >
      rank(show({ source: "sdtv" })),
  );
  assert.equal(tv.rate(show()).rank, -1);
});

test("TV validation separates unknown quality from an unidentifiable episode", () => {
  const { tv } = createPolicies();

  assert.equal(
    tv.validate(show({ source: "web", resolution: "1080p", season: 1, episodes: [1, 2] }))
      .outcome,
    "approved",
  );
  // Season without an episode list is a pack, not a parse failure.
  assert.equal(
    tv.validate(show({ source: "web", resolution: "1080p", season: 2 })).outcome,
    "approved",
  );
  assert.equal(
    tv.validate(show({ source: "web", resolution: "1080p", absolute: 12 })).outcome,
    "approved",
  );

  const noSeason = tv.validate(show({ source: "web", resolution: "1080p", episodes: [1] }));
  assert.equal(noSeason.outcome, "rejected");
  assert.equal(noSeason.gate, "identity");

  const unknown = tv.validate(show({ season: 1, episodes: [1] }));
  assert.equal(unknown.outcome, "rejected");
  assert.equal(unknown.gate, "quality_unknown");
});

test("every reason from the failing tier is kept and the first reject becomes the gate", () => {
  const policy = new MediaPolicy<TvCandidate>("tv")
    .registerRater(
      createQualityRater({ id: "tv.quality", ladder: TV_QUALITY_LADDER, place: placeTv }),
    )
    .registerValidator(
      qualityKnownValidator({ id: "tv.quality-known", priority: 30, place: placeTv }),
    )
    .registerValidator(episodeIdentityValidator({ id: "tv.episode-identity", priority: 20 }))
    .registerValidator(
      sizeForRuntime({ id: "tv.size", priority: 10, minBytesPerMinute: 1_000_000 }),
    );

  const result = policy.validate(show({ sizeBytes: 1, runtimeMinutes: 45 }));

  assert.equal(result.outcome, "rejected");
  assert.deepEqual(
    result.reasons.map((reason) => reason.code),
    ["quality_unknown", "identity", "size_below_min"],
  );
  assert.equal(result.gate, "quality_unknown");
  assert.equal(result.reasons[1]?.source, "tv.episode-identity");
  assert.equal(result.reasons[2]?.source, "tv.size");
});

test("a deferrable reason alone produces a deferred outcome, never a rejection", () => {
  const policy = new MediaPolicy<TvCandidate>("tv").registerValidator({
    id: "tv.delay",
    version: 1,
    validate: () => [
      { code: "delay_not_elapsed", severity: "defer", message: "delay profile has not elapsed" },
    ],
  });

  const result = policy.validate(show());
  assert.equal(result.outcome, "deferred");
  assert.equal(result.gate, "delay_not_elapsed");
  assert.equal(result.reasons.length, 1);
});

test("a higher-priority rater replaces the default and ties break by id", () => {
  const policy = new MediaPolicy<TvCandidate>("tv")
    .registerRater({ id: "base.quality", version: 1, rate: () => ({ rank: 0, label: "base" }) })
    .registerRater({
      id: "plugin.quality",
      version: 2,
      priority: 10,
      rate: () => ({ rank: 5, label: "plugin" }),
    });

  assert.equal(policy.activeRater()?.id, "plugin.quality");
  assert.deepEqual(policy.raters().map((rater) => rater.id), ["plugin.quality", "base.quality"]);
  assert.equal(policy.rate(show()).rank, 5);
  assert.equal(policy.rate(show()).raterVersion, 2);

  const tie = new MediaPolicy<TvCandidate>("tv")
    .registerRater({ id: "zzz", version: 1, rate: () => ({ rank: 0, label: "z" }) })
    .registerRater({ id: "aaa", version: 1, rate: () => ({ rank: 0, label: "a" }) });
  assert.equal(tie.activeRater()?.id, "aaa");

  assert.throws(
    () =>
      policy.registerRater({ id: "base.quality", version: 1, rate: () => ({ rank: 0, label: "x" }) }),
    /already registered/,
  );
});

test("a scorer adds a component without changing the quality rank", () => {
  const { movie } = createPolicies();
  movie.registerScorer(
    preferredEditionScorer({ id: "movie.edition", values: ["Directors Cut"] }),
  );

  const theatrical = movie.rate(film({ source: "bluray", resolution: "1080p", edition: "Theatrical" }));
  const directors = movie.rate(film({ source: "bluray", resolution: "1080p", edition: "directors cut" }));

  assert.equal(directors.rank, theatrical.rank);
  assert.equal(directors.components.preferred_edition, 1);
  assert.equal(theatrical.components.preferred_edition, 0);
});

test("two scorers cannot own one component and an out-of-range score is an error", () => {
  const { tv } = createPolicies();
  tv.registerScorer(preferredGroupScorer({ id: "tv.group", values: ["NTb"] }));
  assert.throws(
    () => tv.registerScorer(preferredGroupScorer({ id: "tv.group2", values: ["OTHER"] })),
    /already produced/,
  );

  const policy = new MediaPolicy<TvCandidate>("tv")
    .registerRater({ id: "tv.quality", version: 1, rate: () => ({ rank: 0, label: "x" }) })
    .registerScorer({ id: "bad.score", version: 1, component: "bad", score: () => 1.5 });

  assert.throws(() => policy.rate(show()), /expected a finite number in 0\.\.1/);
});

test("music ranks lossless above lossy and rejects an unknown quality", () => {
  const { music } = createPolicies();
  const rank = (candidate: MusicCandidate) => music.rate(candidate).rank;

  assert.ok(
    rank(release({ lossless: true, bitDepth: 24 })) >
      rank(release({ lossless: true, bitDepth: 16 })),
  );
  assert.ok(rank(release({ lossless: true })) > rank(release({ bitrateKbps: 320 })));
  assert.ok(rank(release({ bitrateKbps: 320 })) > rank(release({ bitrateKbps: 128 })));
  assert.equal(rank(release({})), -1);

  const unknown = music.validate(release({}));
  assert.equal(unknown.outcome, "rejected");
  assert.equal(unknown.gate, "quality_unknown");
});

test("music treats edition as a preference, not a rung, and rejects an impossible bitrate", () => {
  const { music } = createPolicies();
  music.registerScorer(
    preferredEditionScorer({ id: "music.edition", values: ["Deluxe"], component: "preferred_edition" }),
  );

  const plain = music.rate(release({ lossless: true }));
  const deluxe = music.rate(release({ lossless: true, edition: "deluxe" }));
  assert.equal(deluxe.rank, plain.rank);
  assert.equal(deluxe.components.preferred_edition, 1);

  const implausible = music.validate(release({ bitrateKbps: 99_999 }));
  assert.equal(implausible.outcome, "rejected");
  assert.ok(
    implausible.reasons.some(
      (reason) => reason.code === "quality_unknown" && reason.source === "music.bitrate-validity",
    ),
  );
});

test("size is judged against runtime, and both unknowns skip the check", () => {
  const policy = new MediaPolicy<{ title: string; sizeBytes?: number; runtimeMinutes?: number }>(
    "movie",
  ).registerValidator(sizeForRuntime({ minBytesPerMinute: 1_000, maxBytesPerMinute: 2_000 }));

  const tooSmall = policy.validate({ title: "x", sizeBytes: 500 * 10, runtimeMinutes: 10 });
  assert.equal(tooSmall.gate, "size_below_min");

  const tooLarge = policy.validate({ title: "x", sizeBytes: 5_000 * 10, runtimeMinutes: 10 });
  assert.equal(tooLarge.gate, "size_above_max");

  assert.equal(
    policy.validate({ title: "x", sizeBytes: 1_500 * 10, runtimeMinutes: 10 }).outcome,
    "approved",
  );
  assert.equal(policy.validate({ title: "x", sizeBytes: 1 }).outcome, "approved");
  assert.equal(policy.validate({ title: "x", runtimeMinutes: 10 }).outcome, "approved");

  assert.throws(() => sizeForRuntime({}), /minBytesPerMinute or maxBytesPerMinute/);
});

test("seeders are checked only when the count is known", () => {
  const policy = new MediaPolicy<{ title: string; seeders?: number }>("tv").registerValidator(
    minSeeders({ minimum: 5 }),
  );

  assert.equal(policy.validate({ title: "x", seeders: 4 }).gate, "seeders_below_min");
  assert.equal(policy.validate({ title: "x", seeders: 5 }).outcome, "approved");
  assert.equal(policy.validate({ title: "x" }).outcome, "approved");
});

test("validator attribution is the registered id, not a self-reported one", () => {
  const policy = new MediaPolicy<TvCandidate>("tv").registerValidator({
    id: "tv.spoof",
    version: 1,
    validate: () => [
      { code: "identity", severity: "reject", message: "x", source: "someone.else" } as never,
    ],
  });

  assert.equal(policy.validate(show()).reasons[0]?.source, "tv.spoof");
});

test("a malformed plugin reason fails loudly instead of entering the record", () => {
  const policy = new MediaPolicy<TvCandidate>("tv").registerValidator({
    id: "bad.gate",
    version: 1,
    validate: () => [{ code: "not_a_gate" as never, severity: "reject", message: "x" }],
  });

  assert.throws(() => policy.validate(show()), /unknown gate/);
});

test("a ladder cannot repeat a step id", () => {
  assert.throws(
    () =>
      createQualityRater({
        id: "dup",
        ladder: [
          { id: "a", label: "A" },
          { id: "a", label: "A again" },
        ],
        place: () => "a",
      }),
    /repeats step/,
  );
});
