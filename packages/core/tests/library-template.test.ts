/**
 * The naming template: one renderer, precise refusals, safe components.
 *
 * A path is the operation, so an absent token is an error rather than an empty
 * directory, and a title's slash cannot become one.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { renderTemplate, sanitiseTemplateValue, templateFor } from "../src/library/template.js";
import type { Settings } from "../src/settings/specs.js";

function settings(): Settings {
  return {
    media: {
      music: {
        naming: {
          template: "[{disc:02}-]{track:02} {title}.{ext}",
          folder_template: "{albumartist}/{release}/[Disc {disc}]",
        },
      },
      movie: {
        naming: {
          template: "{title} ({year}) - {quality}.{ext}",
          folder_template: "{title} ({year})",
        },
      },
      tv: {
        naming: {
          template: "{series} - S{season:02}E{episode:02}[ - {quality}].{ext}",
          folder_template: "{series}[ ({year})]/Season {season:02}",
        },
      },
    },
  } as unknown as Settings;
}

test("the music template renders a relative path with padded numbers", () => {
  const result = renderTemplate("{albumartist}/{release}/{disc:02}-{track:02} {title}.{ext}", {
    albumartist: "The Band",
    release: "First Album",
    disc: 1,
    track: 3,
    title: "A Song",
    ext: "flac",
  });
  assert.deepEqual(result, {
    ok: true,
    relativePath: "The Band/First Album/01-03 A Song.flac",
  });
});

test("the default music template renders a track the scan knows nothing about beyond its name", () => {
  // A real library scanned by folder shape has no disc number, and the default
  // template used to demand one: 10 328 of 12 614 confirmed files were refused
  // as `template-invalid` on the first organise preview of a real collection.
  // What is not known must not be in the default.
  const values = { albumartist: "The Band", release: "First Album", track: 3, title: "A Song", ext: "flac" };
  const chosen = templateFor(settings(), "music", values);
  assert.equal(chosen, "{albumartist}/{release}/[Disc {disc}]/[{disc:02}-]{track:02} {title}.{ext}");
  assert.deepEqual(renderTemplate(chosen, values), {
    ok: true,
    relativePath: "The Band/First Album/03 A Song.flac",
  });
});

test("the multi-disc template still says which disc, because that release has one", () => {
  const values = {
    albumartist: "The Band",
    release: "Double",
    multiDisc: true,
    disc: 2,
    track: 3,
    title: "A Song",
    ext: "flac",
  };
  const chosen = templateFor(settings(), "music", values);
  assert.deepEqual(renderTemplate(chosen, values), {
    ok: true,
    relativePath: "The Band/Double/Disc 2/02-03 A Song.flac",
  });
});

test("the movie template uses the quality label and refuses a missing year", () => {
  assert.deepEqual(
    renderTemplate("{title} ({year})/{title} ({year}) - {quality}.{ext}", {
      title: "A Film",
      year: 2026,
      quality: "Blu-ray 1080p",
      ext: "mkv",
    }),
    { ok: true, relativePath: "A Film (2026)/A Film (2026) - Blu-ray 1080p.mkv" },
  );
  const missing = renderTemplate("{title} ({year})/{title}.{ext}", {
    title: "A Film",
    ext: "mkv",
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error.code, "missing-value");
});

test("a slash or colon in a value becomes a safe component", () => {
  assert.equal(sanitiseTemplateValue("AC/DC"), "AC-DC");
  assert.equal(sanitiseTemplateValue("Part: One"), "Part- One");
  assert.equal(sanitiseTemplateValue("Trailing dot."), "Trailing dot");
  assert.equal(sanitiseTemplateValue("CON"), "_CON");
  const result = renderTemplate("{albumartist}/{title}.{ext}", {
    albumartist: "AC/DC",
    title: "Live",
    ext: "flac",
  });
  assert.deepEqual(result, { ok: true, relativePath: "AC-DC/Live.flac" });
});

test("unknown tokens and empty values are refused", () => {
  const unknown = renderTemplate("{artist}/{title}", { title: "One" });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.error.code, "unknown-token");

  const empty = renderTemplate("{albumartist}/{title}", {
    albumartist: "",
    title: "One",
  });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.error.code, "missing-value");
});

test("the effective template composes each media type's folder and file template, and an override wins", () => {
  const configured = settings();
  assert.equal(
    templateFor(configured, "music", { disc: 2, multiDisc: true }),
    "{albumartist}/{release}/[Disc {disc}]/[{disc:02}-]{track:02} {title}.{ext}",
  );
  assert.equal(
    templateFor(configured, "movie", {}),
    "{title} ({year})/{title} ({year}) - {quality}.{ext}",
  );
  assert.equal(
    templateFor(configured, "tv", {}),
    "{series}[ ({year})]/Season {season:02}/{series} - S{season:02}E{episode:02}[ - {quality}].{ext}",
  );
  assert.equal(
    templateFor(configured, "movie", {}, "{title}.{ext}"),
    "{title}.{ext}",
  );
});

test("optional bracketed parts disappear only when their values are absent", () => {
  const tv = templateFor(settings(), "tv", {});
  const plain = renderTemplate(tv, {
    series: "The Show",
    season: 1,
    episode: 2,
    quality: "WEB 1080p",
    ext: "mkv",
  });
  assert.deepEqual(plain, {
    ok: true,
    relativePath: "The Show/Season 01/The Show - S01E02 - WEB 1080p.mkv",
  });
  const dated = renderTemplate(tv, {
    series: "The Show",
    year: 2024,
    season: 1,
    episode: 2,
    ext: "mkv",
  });
  assert.deepEqual(dated, {
    ok: true,
    relativePath: "The Show (2024)/Season 01/The Show - S01E02.mkv",
  });
  const required = renderTemplate("{series}[ ({year})]/Season {season:02}", { series: "The Show" });
  assert.equal(required.ok, false);
  if (!required.ok) assert.equal(required.error.code, "missing-value");
});

test("compilation values fall back to Various Artists in the albumartist token", () => {
  const values = {
    albumartist: "Various Artists",
    release: "Hits",
    track: 1,
    title: "One",
    ext: "flac",
  };
  assert.deepEqual(
    renderTemplate(templateFor(settings(), "music", values), values),
    { ok: true, relativePath: "Various Artists/Hits/01 One.flac" },
  );
});

test("tv name facts take the series year out of the release name and a season from its folder", async () => {
  const { tvNameFacts } = await import("../src/library/name-facts.js");
  const dated = tvNameFacts("/download/The.Show.2024.S01E02.1080p.WEB-DL.mkv", "Fallback");
  assert.equal(dated.seriesTitle, "The Show");
  assert.equal(dated.year, 2024);
  assert.equal(dated.season, 1);
  assert.equal(dated.episode, 2);

  const folded = tvNameFacts("/download/The Show/Season 01/The Show - E02.mkv", "Fallback");
  assert.equal(folded.seriesTitle, "The Show");
  assert.equal(folded.season, 1);
  assert.equal(folded.episode, 2);
});
