import { test } from "node:test";
import assert from "node:assert/strict";

import {
  normaliseName,
  parseReleaseName,
  tokenise,
  type ParseContext,
  type ParseFailure,
  type ParseSuccess,
} from "../src/parser/index.js";

test("a bracket that never closes is text, not an infinite loop", () => {
  // A truncated release title (`… [FLAC`, `… (Deluxe`) took the tokeniser's
  // outer loop nowhere: the inner scan stopped on the opening character itself,
  // so no progress was made and the process spun at 100 % CPU until restarted.
  for (const name of [
    "Metallica - Master of Puppets [FLAC",
    "Metallica - Master of Puppets (Deluxe",
    "[",
    "(",
    "Artist - Album [FLAC 24bit (Remastered",
  ]) {
    const normalised = normaliseName(name);
    const tokens = tokenise(normalised.cleaned);
    assert.ok(tokens.length > 0, `${name} still produces tokens`);
    for (const token of tokens) {
      assert.ok(token.end > token.start, `${name} advances past every token`);
    }
  }
});

test("a name that is really a document is refused, not cut into a different name", () => {
  // Truncating changed identity: the prefix of an over-long title is a different
  // title, and that prefix became the fingerprint two indexers merged on.
  const huge = "Metallica - Master of Puppets [FLAC] ".repeat(40_000);
  const normalised = normaliseName(huge);

  assert.ok(normalised.cleaned.length <= 1_024, "the work is bounded");
  assert.ok(
    normalised.assumptions.some((assumption) => assumption.includes("refused")),
    "and the refusal is recorded, not silent",
  );
  assert.equal(normalised.raw, huge, "the raw input is still what the caller passed");

  const parsed = parseReleaseName(huge);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.ok === false ? parsed.reason : null, "too-long");
});

test("an unreadable folder is refused as too long rather than named from its prefix", () => {
  const huge = `Some Folder Name ${"x".repeat(2_000)}`;
  // A marker-only file name reaches the directory+file fallback, where the
  // folder would otherwise become the title.
  const parsed = parseReleaseName("1080p", { directory: `/tv/${huge}` });
  assert.equal(parsed.ok, false);
  assert.equal(parsed.ok === false ? parsed.reason : null, "too-long", "the folder is the long one");
  assert.match(parsed.ok === false ? parsed.detail : "", /folder name/);
});

test("an unreadable file name is not merged with the folder beside it", () => {
  // The other guard: the fragment path is never reached by a prefix.
  const parsed = parseReleaseName(`Show ${"x".repeat(2_000)} S01E02 1080p`, {
    directory: "/tv/Some Show",
  });
  assert.equal(parsed.ok, false);
  assert.equal(parsed.ok === false ? parsed.reason : null, "too-long");
});

test("a season is not read out of an unreadable folder name", () => {
  // `extractSeasonFromFolder` searches the folder for `S07`; over the cap it must
  // not, or junk decides which season an import is filed under.
  const parsed = parseReleaseName("Show E05 1080p", {
    directory: `/tv/garbage blob  S07  ${"z".repeat(1_200)}`,
  });
  assert.equal(parsed.ok, true);
  const release = parsed.ok === true ? parsed.release : null;
  assert.deepEqual(release?.seasons, [1], "the grammar's own assumption, not the junk folder's 7");
  assert.deepEqual(release?.episodes, [5]);
  assert.ok(
    !release?.parse.assumptions.some((line) => line.includes("season folder")),
    "and the folder was not read for it",
  );
});

test("a long-but-plausible title still parses, so the cap is not a length test on titles", () => {
  const long = `The Quiet Signal ${"of the Northern Lights ".repeat(20)}(2024) 1080p WEB-DL x264-GRP`;
  const parsed = parseReleaseName(long);
  assert.equal(parsed.ok, true, "a 500-character release name is unusual, not impossible");
});

function parseOk(name: string, context?: ParseContext): ParseSuccess {
  const result = parseReleaseName(name, context);
  assert.equal(
    result.ok,
    true,
    `expected "${name}" to parse, got refusal ${result.ok ? "" : result.reason}: ${result.ok ? "" : result.detail}`,
  );
  return result;
}

function parseFail(name: string, context?: ParseContext): ParseFailure {
  const result = parseReleaseName(name, context);
  assert.equal(
    result.ok,
    false,
    `expected "${name}" to be refused, got grammar ${result.ok ? result.release.parse.grammar : ""}`,
  );
  return result;
}

test("episode and season parse with quality and hyphen group", () => {
  const { release, confidence } = parseOk("Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-NTb");

  assert.equal(release.title, "Show");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, [2]);
  assert.equal(release.year, undefined);
  assert.equal(release.parse.grammar, "episode-season");
  assert.equal(release.parse.match, "S01E02");
  assert.ok(release.parse.consumed.includes("S01E02"));
  assert.equal(release.quality.resolution?.value, "1080p");
  assert.equal(release.quality.source?.value, "web");
  assert.equal(release.quality.source?.provenance.evidence, "WEB-DL");
  assert.equal(release.group?.name, "NTb");
  assert.equal(release.group?.source, "hyphen");
  assert.equal(release.group?.confidence, "low");
  assert.match(release.technicalTail, /1080p/);
  assert.equal(confidence, 0.95);
});

test("multi-episode list keeps every stated episode", () => {
  const { release } = parseOk("Show.S01E01E02");
  assert.equal(release.parse.grammar, "multi-part");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, [1, 2]);
});

test("episode ranges expand inclusively", () => {
  const { release } = parseOk("Show.S01E01-E03");
  assert.equal(release.parse.grammar, "multi-part");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, [1, 2, 3]);
});

test("separated and x-shaped episode repeats stay multi-part", () => {
  const separated = parseOk("Show.S01E01 E02.1080p").release;
  assert.equal(separated.parse.grammar, "multi-part");
  assert.deepEqual(separated.episodes, [1, 2]);

  const dashed = parseOk("Show.S01E01 - E03.1080p").release;
  assert.deepEqual(dashed.episodes, [1, 2, 3]);

  const xForm = parseOk("Show.1x01x02").release;
  assert.equal(xForm.parse.grammar, "multi-part");
  assert.deepEqual(xForm.episodes, [1, 2]);
});

test("descending ranges are refused rather than reversed", () => {
  assert.equal(parseFail("Show.S01E03-E01").reason, "descending-range");
  assert.equal(parseFail("Show.S03-S01.1080p").reason, "descending-range");
});

test("a season gap too wide to expand is refused, never thrown", () => {
  // The range was spread behind a non-null assertion, so this name threw a
  // `TypeError` out of `parseReleaseName` instead of refusing. A download name
  // is untrusted input; every unusable one is a recorded outcome.
  assert.equal(parseFail("Show.S01-S999.1080p").reason, "descending-range");
  // The boundary still expands: the refusal is the ceiling, not the gap.
  assert.deepEqual(parseOk("Show.S01-S04.1080p").release.seasons, [1, 2, 3, 4]);
});

test("1x01 form is season plus episode", () => {
  const { release } = parseOk("Show.1x01");
  assert.equal(release.parse.grammar, "episode-season");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, [1]);

  const dotted = parseOk("Show.1.02.1080p").release;
  assert.equal(dotted.parse.grammar, "episode-season");
  assert.deepEqual(dotted.seasons, [1]);
  assert.deepEqual(dotted.episodes, [2]);
});

test("anime subgroup plus absolute number", () => {
  const { release } = parseOk("[Subs] Anime 12 [1080p]");
  assert.equal(release.parse.grammar, "anime-absolute");
  assert.equal(release.title, "Anime");
  assert.equal(release.absolute, 12);
  assert.deepEqual(release.seasons, []);
  assert.deepEqual(release.episodes, []);
  assert.equal(release.group?.name, "Subs");
  assert.equal(release.group?.source, "bracket");
  assert.equal(release.group?.confidence, "high");
  assert.equal(release.quality.resolution?.value, "1080p");
  assert.equal(release.technicalTail, "[1080p]");
  assert.ok(release.parse.consumed.includes("[Subs]"));
  assert.ok(release.parse.consumed.includes("12"));
});

test("anime absolute range is a batch, not a season", () => {
  const { release } = parseOk("[Group] Anime 01-12 [1080p]");
  assert.deepEqual(release.absoluteRange, [1, 12]);
  assert.equal(release.absolute, undefined);
  assert.deepEqual(release.seasons, []);
  assert.deepEqual(release.episodes, []);
});

test("UHD remux movie: remux wins over BluRay and the group survives", () => {
  const { release } = parseOk(
    "Movie.2024.2160p.UHD.BluRay.REMUX.DV.HDR.HEVC-TERMiNAL",
  );
  assert.equal(release.title, "Movie");
  assert.equal(release.year, 2024);
  assert.deepEqual(release.seasons, []);
  assert.deepEqual(release.episodes, []);
  assert.equal(release.quality.resolution?.value, "2160p");
  assert.equal(release.quality.source?.value, "remux");
  assert.equal(release.group?.name, "TERMiNAL");
});

test("edition words stay in the technical tail, not in the title", () => {
  const { release } = parseOk("Movie.2019.Directors.Cut.1080p.BluRay.x264-GRP");
  assert.equal(release.title, "Movie");
  assert.equal(release.year, 2019);
  assert.equal(release.quality.source?.value, "bluray");
  assert.equal(release.quality.resolution?.value, "1080p");
  assert.equal(release.group?.name, "GRP");
  assert.match(release.technicalTail, /^Directors Cut/);
});

test("season-only name is a season pack", () => {
  const { release } = parseOk("Show.S01.1080p.WEB-DL");
  assert.equal(release.parse.grammar, "season-pack");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, []);
  assert.equal(release.flags.seasonPack, true);
  assert.equal(release.quality.source?.value, "web");
  assert.equal(release.group, undefined);
});

test("episode count with a total is a season pack, not a twelve-episode file", () => {
  const { release } = parseOk("Show.S01E01-E12 of 12");
  assert.equal(release.parse.grammar, "season-pack");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, []);
  assert.equal(release.flags.seasonPack, true);
});

test("word season with a part is a partial season, not an episode", () => {
  const { release } = parseOk("Show.Season 1 Part 2 1080p");
  assert.equal(release.title, "Show");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, []);
  assert.equal(release.part, 2);
  assert.equal(release.flags.partialSeason, true);
  assert.equal(release.flags.seasonPack, true);
  assert.equal(release.technicalTail, "1080p");
});

test("title year and release year stay apart", () => {
  const { release } = parseOk("Show.1917.2019.1080p.BluRay");
  assert.equal(release.title, "Show 1917");
  assert.equal(release.year, 2019);
  assert.equal(release.quality.source?.value, "bluray");
});

test("daily air date is a date, not a season and episode", () => {
  const { release } = parseOk("Show.2019.12.05.720p.HDTV");
  assert.equal(release.parse.grammar, "air-date");
  assert.deepEqual(release.airDate, { year: 2019, month: 12, day: 5 });
  assert.deepEqual(release.seasons, []);
  assert.deepEqual(release.episodes, []);
  assert.equal(release.quality.source?.value, "hdtv");
  assert.equal(release.quality.resolution?.value, "720p");
});

test("future-date guard reads only the injected reference date", () => {
  const ahead = parseFail("Show.2019.12.05.720p.HDTV", {
    now: new Date(Date.UTC(2019, 0, 1)),
  });
  assert.equal(ahead.reason, "invalid-date");

  const past = parseOk("Show.2019.12.05.720p.HDTV", {
    now: new Date(Date.UTC(2020, 0, 1)),
  });
  assert.equal(past.release.airDate?.day, 5);
});

test("ambiguous month/day order is reported, not silently guessed", () => {
  const { release } = parseOk("Show.05.12.2019.720p.HDTV");
  assert.ok(release.ambiguous !== undefined);
  const ambiguity = release.ambiguous.find((entry) => entry.field === "airDate");
  assert.ok(ambiguity !== undefined);
  assert.equal(ambiguity.readings.length, 2);
  assert.ok(release.parse.assumptions.some((entry) => entry.includes("day-first")));
});

test("obfuscated hash name is refused", () => {
  const failure = parseFail("a3f9c2e1b7d84f60a1c2e3d4f5a6b7c8.mkv");
  assert.equal(failure.reason, "obfuscated");
});

test("resolution dimensions never become an episode number", () => {
  const { release } = parseOk("Show.1920x1080");
  assert.equal(release.title, "Show");
  const episodes: readonly number[] = release.episodes;
  assert.equal(episodes.includes(1080), false);
  assert.deepEqual(episodes, []);
  assert.equal(release.absolute, undefined);
  assert.equal(release.quality.resolution?.value, "1080p");
  assert.equal(release.quality.resolution?.provenance.evidence, "1920x1080");
});

test("repack implies revision 2 and stays the same episode", () => {
  const { release } = parseOk("Show.S01E05.REPACK.720p");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, [5]);
  assert.equal(release.quality.revision?.value.version, 2);
  assert.deepEqual(release.quality.revision?.value.kinds, ["repack"]);
  assert.equal(release.quality.resolution?.value, "720p");
});

test("proper without a version also implies 2, and does not change identity", () => {
  const base = parseOk("Show.S01E02.1080p.WEB-DL-NTb").release;
  const proper = parseOk("Show.S01E02.PROPER.1080p.WEB-DL-NTb").release;

  assert.equal(proper.quality.revision?.value.version, 2);
  assert.deepEqual(proper.quality.revision?.value.kinds, ["proper"]);

  assert.equal(proper.title, base.title);
  assert.deepEqual(proper.seasons, base.seasons);
  assert.deepEqual(proper.episodes, base.episodes);
});

test("REAL is counted rather than treated as a boolean", () => {
  const { release } = parseOk("Show.S01E02.1080p.REAL.REAL");
  assert.equal(release.quality.revision?.value.realCount, 2);
  assert.deepEqual(release.quality.revision?.value.kinds, ["real"]);
});

test("two listed seasons with a gap are expanded but flagged ambiguous", () => {
  const { release } = parseOk("Show.S01-S03.1080p.WEB-DL");
  assert.equal(release.parse.grammar, "season-pack");
  assert.deepEqual(release.seasons, [1, 2, 3]);
  assert.equal(release.flags.multiSeason, true);
  assert.equal(release.flags.seasonPack, true);
  assert.ok(release.ambiguous !== undefined);
  const ambiguity = release.ambiguous.find((entry) => entry.field === "seasons");
  assert.ok(ambiguity !== undefined);
  assert.equal(ambiguity.readings.length, 2);
});

test("contiguous two-season pack is not ambiguous", () => {
  const { release } = parseOk("Show.S01-S02.1080p.WEB-DL");
  assert.deepEqual(release.seasons, [1, 2]);
  assert.equal(release.flags.multiSeason, true);
  assert.equal(release.ambiguous, undefined);
});

test("name with no quality leaves quality fields undefined instead of guessing", () => {
  const { release } = parseOk("Show.S01E02");
  assert.equal(release.quality.source, undefined);
  assert.equal(release.quality.resolution, undefined);
  assert.equal(release.quality.revision, undefined);
});

test("languages come from the tail only", () => {
  const inTitle = parseOk("English.Show.S01E02.1080p").release;
  assert.equal(inTitle.title, "English Show");
  assert.deepEqual(inTitle.languages, []);

  const inTail = parseOk("Show.S01E02.GERMAN.DL.1080p").release;
  assert.deepEqual(
    inTail.languages.map((language) => language.code),
    ["de"],
  );
});

test("season folder context supplies a missing season", () => {
  const { release } = parseOk("Show.E02.1080p.WEB-DL.mkv", { seasonFolder: 2 });
  assert.equal(release.title, "Show");
  assert.deepEqual(release.seasons, [2]);
  assert.deepEqual(release.episodes, [2]);
  assert.equal(release.flags.miniSeries, false);
  assert.equal(release.parse.level, "seasonFolder");
});

test("directory context supplies the title for a marker-only file name", () => {
  const { release } = parseOk("E02.1080p.WEB-DL.mkv", {
    directory: "Show.S03.1080p.WEB-DL-GRP",
  });
  assert.equal(release.title, "Show");
  assert.deepEqual(release.seasons, [3]);
  assert.deepEqual(release.episodes, [2]);
  assert.equal(release.quality.source?.value, "web");
  assert.equal(release.parse.level, "directory+file");
});

test("directory alone is used when the file carries no identity", () => {
  const { release } = parseOk("video.mkv", {
    directory: "Show.S01.1080p.WEB-DL-GRP",
  });
  assert.equal(release.title, "Show");
  assert.deepEqual(release.seasons, [1]);
  assert.equal(release.flags.seasonPack, true);
  assert.equal(release.parse.level, "directory");
});

test("numeric and eight-hex hyphen groups are rejected", () => {
  const numeric = parseOk("Show.S01E02.1080p.BluRay.x264-264").release;
  assert.equal(numeric.group, undefined);

  const hashed = parseOk("Show.S01E02.1080p.BluRay.x264-deadbeef").release;
  assert.equal(hashed.group, undefined);
});

test("split episode letter marks one episode as split", () => {
  const { release } = parseOk("Show.S01E05a.1080p");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, [5]);
  assert.equal(release.flags.split, true);
});

test("S00 is a special", () => {
  const { release } = parseOk("Show.S00E01.1080p.WEB-DL");
  assert.deepEqual(release.seasons, [0]);
  assert.equal(release.flags.special, true);
});

test("a decimal absolute is a special", () => {
  const { release } = parseOk("[Subs] Anime 12.5 [1080p]");
  assert.equal(release.absolute, 12.5);
  assert.equal(release.flags.special, true);
});

test("episode-only name is flagged as a mini-series shape with season 1 assumed", () => {
  const { release } = parseOk("Show - 05");
  assert.equal(release.title, "Show");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, [5]);
  assert.equal(release.flags.miniSeries, true);
  assert.ok(release.parse.assumptions.some((entry) => entry.includes("season 1")));
});

test("bare season folders and yEnc junk are refused", () => {
  assert.equal(parseFail("Season 2").reason, "season-folder");
  assert.equal(parseFail("S04").reason, "season-folder");
  assert.equal(
    parseFail("=ybegin part=1 total=2 line=128 name=Show.S01E02.mkv").reason,
    "yenc",
  );
});

test("a marker with no title is refused", () => {
  assert.equal(parseFail("S01E02").reason, "no-title");
  assert.equal(parseFail("E02").reason, "no-title");
});

test("site tags are stripped and a media extension never leaks into fields", () => {
  const prefixed = parseOk("[www.site.com] Show.S01E02.1080p.WEB-DL.mkv").release;
  assert.equal(prefixed.title, "Show");
  assert.equal(prefixed.quality.source?.value, "web");
  assert.ok(prefixed.parse.assumptions.some((entry) => entry.includes("leading site tag")));

  const suffixed = parseOk("Show.S01E02.1080p.WEB-DL-GRP-yts.mx").release;
  assert.equal(suffixed.group?.name, "GRP");
  assert.ok(suffixed.parse.assumptions.some((entry) => entry.includes("trailing site suffix")));
});

test("a lone title with no evidence is refused", () => {
  const failure = parseFail("Show");
  assert.equal(failure.reason, "no-grammar");
});

test("a hyphen-attached release group does not hide the source", () => {
  const cases: [string, string][] = [
    ["Show.S01E01.1080p.WEB-DL-GRP", "web"],
    ["Show.S01E01.1080p.WEBRip-GRP", "web"],
    ["Show.S01E01.1080p.BluRay-GRP", "bluray"],
    ["Show.S01E01.720p.HDTV-GRP", "hdtv"],
    ["Show.S01E01.2160p.Remux-GRP", "remux"],
    ["Show.S01E01.576p.DVDRip-GRP", "dvd"],
  ];

  for (const [name, expected] of cases) {
    const result = parseReleaseName(name);
    assert.equal(result.ok, true, `${name} must parse`);
    if (!result.ok) continue;
    assert.equal(
      result.release.quality.source?.value,
      expected,
      `${name} must report source ${expected}`,
    );
    assert.equal(result.release.group?.name, "GRP", `${name} must still see the group`);
  }
});

test("a compound token is not over-split into a false source", () => {
  // "Old-Town" must not become a source, and a title word must stay a title.
  const result = parseReleaseName("Old-Town.S01E01.720p.HDTV-GRP");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.release.quality.source?.value, "hdtv");
  assert.match(result.release.title, /Old.Town/i);
});

test("a release year after an episode marker is not a decimal", () => {
  // This exact shape (`Show.S01E01.2024.2160p…`) is common in library imports
  // and used to be tokenised as one `S01E01.2024` token, which the grammar
  // could not read as a coordinate at all.
  const { release } = parseOk(
    "3.Body.Problem.S01E01.2024.2160p.NF.WEB-DL.DDP5.1.Atmos.HDR.H.265-HHWEB",
  );
  assert.equal(release.title, "3 Body Problem");
  assert.deepEqual(release.seasons, [1]);
  assert.deepEqual(release.episodes, [1]);
  assert.equal(release.quality.resolution?.value, "2160p");

  // The decimal a name really carries is still one token.
  const atmos = parseOk("DDP5.1.Atmos.Show.S01E01.2024.1080p");
  assert.equal(atmos.release.title, "Show");
  assert.deepEqual(atmos.release.episodes, [1]);
});

test("an episode coordinate outranks the air date beside it", () => {
  // A library file carries both: the date it aired and which episode it is.
  const { release } = parseOk("Archer (2009) - S03E02 - El Contador [Unknown] [2012-01-26]");
  assert.deepEqual(release.seasons, [3]);
  assert.deepEqual(release.episodes, [2]);
  assert.equal(release.title, "Archer (2009)");

  // A daily show has no coordinate, so the date is still its identity.
  const daily = parseOk("Show.2024.01.02.1080p");
  assert.deepEqual(daily.release.seasons, []);
  assert.equal(daily.release.airDate?.year, 2024);
});
