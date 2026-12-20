/**
 * Local metadata is a read-only evidence layer: an NFO and a sidecar image are
 * facts a catalog may display, and a damaged sidecar is a warning, never a
 * failed scan. These proofs use real directories because the safety rules are
 * about `lstat`, `realpath` and file names — none of which a mock can prove.
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac } from "./support-media.js";
import {
  LOCAL_NFO_MAX_BYTES,
  parseNfo,
  readEpisodeLocalMetadata,
  readMovieLocalMetadata,
  readMusicLocalMetadata,
  readSeriesLocalMetadata,
} from "../src/library/local-metadata.js";

const MOVIE_NFO = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<movie>
  <title>The Quiet Signal</title>
  <originaltitle>Det tysta larmet</originaltitle>
  <year>2024</year>
  <plot>An engineer hears what the network cannot say &amp; says it anyway.</plot>
  <runtime>97 min</runtime>
  <genre>Drama</genre>
  <genre>Thriller</genre>
  <tmdbid>913427</tmdbid>
  <uniqueid type="imdb" default="true">tt1234567</uniqueid>
  <uniqueid type="tvdb">441122</uniqueid>
</movie>`;

const TVSHOW_NFO = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<tvshow>
  <title>Signal Lost</title>
  <year>2022</year>
  <plot><![CDATA[Two engineers, one dead channel.]]></plot>
  <genre>Drama</genre>
  <uniqueid type="tvdb" default="true">371581</uniqueid>
  <uniqueid type="tmdb">106719</uniqueid>
</tvshow>`;

const EPISODE_NFO = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<episodedetails>
  <title>Pilot</title>
  <showtitle>Signal Lost</showtitle>
  <season>1</season>
  <episode>1</episode>
  <aired>2022-03-01</aired>
</episodedetails>`;

async function temporaryDirectory(t: TestContext, label: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), `freebootarr-local-metadata-${label}-`));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

async function writeText(file: string, text: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

async function symlink(target: string, link: string): Promise<boolean> {
  try {
    await fs.symlink(target, link);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES" || code === "ENOSYS") return false;
    throw error;
  }
}

test("a movie NFO and its sidecar art become local metadata", async (t) => {
  const root = await temporaryDirectory(t, "movie");
  const directory = path.join(root, "movies", "The Quiet Signal (2024)");
  const file = path.join(directory, "The Quiet Signal (2024) 1080p.mkv");
  await writeText(file, "video");
  await writeText(path.join(directory, "The Quiet Signal (2024) 1080p.nfo"), MOVIE_NFO);
  await writeText(path.join(directory, "poster.jpg"), "jpeg");
  await writeText(path.join(directory, "fanart.png"), "png");

  const result = await readMovieLocalMetadata(file);
  const { metadata, warnings } = result;

  assert.deepEqual(warnings, []);
  assert.equal(metadata.kind, "movie");
  assert.equal(metadata.title, "The Quiet Signal");
  assert.equal(metadata.originalTitle, "Det tysta larmet");
  assert.equal(metadata.year, 2024);
  assert.equal(metadata.overview, "An engineer hears what the network cannot say & says it anyway.");
  assert.equal(metadata.runtimeMinutes, 97);
  assert.deepEqual(metadata.genres, ["Drama", "Thriller"]);
  assert.deepEqual(metadata.providerIds, { tmdb: "913427", imdb: "tt1234567", tvdb: "441122" });
  assert.equal(metadata.season, null);
  assert.equal(metadata.episode, null);
  assert.equal(metadata.seriesTitle, null);
  assert.equal(metadata.nfoPath, path.join(directory, "The Quiet Signal (2024) 1080p.nfo"));
  assert.deepEqual(metadata.sources, ["nfo", "sidecar"]);

  assert.deepEqual(
    metadata.artwork.map((art) => art.kind),
    ["poster", "backdrop"],
  );
  assert.equal(metadata.artwork[0]?.path, path.join(directory, "poster.jpg"));
  assert.equal(metadata.artwork[1]?.path, path.join(directory, "fanart.png"));
  assert.equal(metadata.artwork[0]?.source, "sidecar");
});

test("<stem>.nfo wins over movie.nfo, and a missing NFO is nulls without a throw", async (t) => {
  const root = await temporaryDirectory(t, "nfo-choice");
  const directory = path.join(root, "Choice");
  const file = path.join(directory, "Choice.mkv");
  await writeText(file, "video");
  await writeText(
    path.join(directory, "Choice.nfo"),
    "<movie><title>Stem Wins</title><year>2001</year></movie>",
  );
  await writeText(
    path.join(directory, "movie.nfo"),
    "<movie><title>Generic Folder NFO</title><year>1999</year></movie>",
  );

  const chosen = await readMovieLocalMetadata(file);
  assert.equal(chosen.metadata.title, "Stem Wins");
  assert.equal(chosen.metadata.year, 2001);
  assert.equal(chosen.metadata.nfoPath, path.join(directory, "Choice.nfo"));

  const bare = path.join(root, "Bare", "Bare.mkv");
  await writeText(bare, "video");
  await assert.doesNotReject(readMovieLocalMetadata(bare));
  const missing = await readMovieLocalMetadata(bare);
  assert.deepEqual(missing.warnings, []);
  assert.equal(missing.metadata.title, null);
  assert.equal(missing.metadata.originalTitle, null);
  assert.equal(missing.metadata.year, null);
  assert.equal(missing.metadata.overview, null);
  assert.equal(missing.metadata.runtimeMinutes, null);
  assert.deepEqual(missing.metadata.genres, []);
  assert.deepEqual(missing.metadata.providerIds, {});
  assert.equal(missing.metadata.nfoPath, null);
  assert.deepEqual(missing.metadata.artwork, []);
  assert.deepEqual(missing.metadata.sources, []);
});

test("movie folder, generic art and stem-named art keep their kinds", async (t) => {
  const root = await temporaryDirectory(t, "movie-art");
  const directory = path.join(root, "Art Film (2015)");
  const file = path.join(directory, "Art Film (2015).mkv");
  await writeText(file, "video");
  await writeText(path.join(directory, "folder.jpg"), "jpeg");
  await writeText(path.join(directory, "backdrop.webp"), "webp");
  await writeText(path.join(directory, "banner.png"), "png");
  await writeText(path.join(directory, "Art Film (2015)-poster.jpg"), "jpeg");
  await writeText(path.join(directory, "Art Film (2015)-fanart.jpg"), "jpeg");
  await writeText(path.join(directory, "Art Film (2015)-thumb.jpg"), "jpeg");

  const result = await readMovieLocalMetadata(file);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(
    result.metadata.artwork.map((art) => art.kind),
    ["poster", "backdrop", "banner", "poster", "backdrop", "thumb"],
  );
  assert.deepEqual(result.metadata.sources, ["sidecar"]);
});

test("a series, its season poster and an episode thumb are read from the right places", async (t) => {
  const root = await temporaryDirectory(t, "tv");
  const seriesDir = path.join(root, "tv", "Signal Lost");
  const episodeDir = path.join(seriesDir, "Season 01");
  const episodeFile = path.join(episodeDir, "Signal Lost - S01E01.mkv");

  await writeText(path.join(seriesDir, "tvshow.nfo"), TVSHOW_NFO);
  await writeText(path.join(seriesDir, "poster.jpg"), "jpeg");
  await writeText(path.join(seriesDir, "fanart.jpg"), "jpeg");
  await writeText(path.join(seriesDir, "season01-poster.jpg"), "jpeg");
  await writeText(path.join(seriesDir, "season-specials-poster.png"), "png");
  await writeText(path.join(seriesDir, "season01-banner.webp"), "webp");
  await writeText(episodeFile, "video");
  await writeText(path.join(episodeDir, "Signal Lost - S01E01.nfo"), EPISODE_NFO);
  await writeText(path.join(episodeDir, "Signal Lost - S01E01-thumb.jpg"), "jpeg");
  // A season poster beside the episode is not an episode image.
  await writeText(path.join(episodeDir, "season01-poster.jpg"), "jpeg");

  const series = await readSeriesLocalMetadata(seriesDir);
  assert.deepEqual(series.warnings, []);
  assert.equal(series.metadata.kind, "series");
  assert.equal(series.metadata.title, "Signal Lost");
  assert.equal(series.metadata.year, 2022);
  assert.equal(series.metadata.overview, "Two engineers, one dead channel.");
  assert.deepEqual(series.metadata.providerIds, { tvdb: "371581", tmdb: "106719" });
  assert.equal(series.metadata.nfoPath, path.join(seriesDir, "tvshow.nfo"));
  assert.deepEqual(series.metadata.sources, ["nfo", "sidecar"]);
  assert.deepEqual(
    series.metadata.artwork.map((art) => art.kind).sort(),
    ["backdrop", "banner", "poster", "season-poster", "season-poster"],
  );

  const episode = await readEpisodeLocalMetadata(episodeFile);
  assert.deepEqual(episode.warnings, []);
  assert.equal(episode.metadata.kind, "episode");
  assert.equal(episode.metadata.title, "Pilot");
  assert.equal(episode.metadata.seriesTitle, "Signal Lost");
  assert.equal(episode.metadata.season, 1);
  assert.equal(episode.metadata.episode, 1);
  assert.equal(episode.metadata.aired, "2022-03-01");
  assert.deepEqual(episode.metadata.sources, ["nfo", "sidecar"]);
  assert.deepEqual(
    episode.metadata.artwork.map((art) => art.kind),
    ["thumb"],
  );
  assert.equal(episode.metadata.artwork[0]?.path, path.join(episodeDir, "Signal Lost - S01E01-thumb.jpg"));

  const withoutEpisodeNfo = path.join(episodeDir, "Signal Lost - S01E02.mkv");
  await writeText(withoutEpisodeNfo, "video");
  const bare = await readEpisodeLocalMetadata(withoutEpisodeNfo);
  assert.equal(bare.metadata.title, null);
  assert.deepEqual(bare.metadata.artwork, []);
  assert.deepEqual(bare.metadata.sources, []);
});

test("a music album reads its own tags, which is what lets it be local rather than partial", async (t) => {
  // Without a title and a year the state can only be `partial`, so every album
  // was re-read on every refresh and none was ever finished.
  const root = await temporaryDirectory(t, "music-tags");
  const albumDir = path.join(root, "music", "Quiet Artist", "Quiet Album");
  await writeText(path.join(albumDir, "Cover.jpg"), "jpeg");
  await writeText(
    path.join(albumDir, "01 - Quiet Song.flac"),
    flac({
      ALBUM: "Quiet Album",
      ALBUMARTIST: "Quiet Artist",
      DATE: "2024-03-01",
    }),
  );

  const result = await readMusicLocalMetadata(albumDir);
  assert.equal(result.metadata.album, "Quiet Album");
  assert.equal(result.metadata.albumArtist, "Quiet Artist");
  assert.equal(result.metadata.year, 2024, "the year comes out of the release date");
  assert.deepEqual(result.metadata.sources, ["sidecar", "embedded"]);
});

test("an album whose tracks carry no album tag stays unknown rather than guessed", async (t) => {
  const root = await temporaryDirectory(t, "music-untagged");
  const albumDir = path.join(root, "music", "Artist", "Album");
  await writeText(path.join(albumDir, "01 - Song.flac"), flac({ TITLE: "Song" }));

  const result = await readMusicLocalMetadata(albumDir);
  assert.equal(result.metadata.album, null, "no ALBUM tag means unknown, not a folder name");
  assert.equal(result.metadata.year, null);
  assert.deepEqual(result.metadata.sources, []);
});

test("music cover, folder, albumart and front are sidecar posters", async (t) => {
  const root = await temporaryDirectory(t, "music");
  const albumDir = path.join(root, "music", "Quiet Artist", "Quiet Album");
  await writeText(path.join(albumDir, "Cover.PNG"), "png");
  await writeText(path.join(albumDir, "folder.jpg"), "jpeg");
  await writeText(path.join(albumDir, "albumart.jpeg"), "jpeg");
  await writeText(path.join(albumDir, "front.webp"), "webp");
  await writeText(path.join(albumDir, "notes.txt"), "not art");
  await writeText(path.join(albumDir, "01 - Quiet Song.flac"), "audio");

  const result = await readMusicLocalMetadata(albumDir);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.metadata.album, null);
  assert.equal(result.metadata.albumArtist, null);
  assert.equal(result.metadata.year, null);
  assert.deepEqual(result.metadata.sources, ["sidecar"]);
  assert.deepEqual(
    result.metadata.artwork.map((art) => art.kind),
    ["poster", "poster", "poster", "poster"],
  );
  assert.deepEqual(
    result.metadata.artwork.map((art) => path.basename(art.path)),
    ["Cover.PNG", "folder.jpg", "albumart.jpeg", "front.webp"],
  );
});

test("a malformed NFO is a warning with the facts that could be read", async (t) => {
  const root = await temporaryDirectory(t, "malformed");
  const directory = path.join(root, "Half a Record (2020)");
  const file = path.join(directory, "Half a Record.mkv");
  await writeText(file, "video");
  await writeText(
    path.join(directory, "Half a Record.nfo"),
    "<movie>\n  <title>Half a Record</title>\n  <genre>Drama</genre>\n  <year>2020</year>",
  );

  const result = await readMovieLocalMetadata(file);
  assert.equal(result.metadata.title, "Half a Record");
  assert.equal(result.metadata.year, 2020);
  assert.deepEqual(result.metadata.genres, ["Drama"]);
  assert.notEqual(result.metadata.nfoPath, null);
  assert.ok(
    result.warnings.some((message) => message.includes("not well-formed XML")),
    `expected a malformed-XML warning, got ${JSON.stringify(result.warnings)}`,
  );
});

test("NFO and artwork names match case-insensitively", async (t) => {
  const root = await temporaryDirectory(t, "case");
  const directory = path.join(root, "Cased");
  const file = path.join(directory, "Case Movie.mkv");
  await writeText(file, "video");
  await writeText(
    path.join(directory, "CASE MOVIE.NFO"),
    "<movie><title>Cased</title><year>2011</year></movie>",
  );
  await writeText(path.join(directory, "POSTER.JpG"), "jpeg");
  await writeText(path.join(directory, "FanArt.WebP"), "webp");

  const result = await readMovieLocalMetadata(file);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.metadata.title, "Cased");
  assert.equal(result.metadata.year, 2011);
  assert.equal(result.metadata.nfoPath, path.join(directory, "CASE MOVIE.NFO"));
  assert.deepEqual(
    result.metadata.artwork.map((art) => path.basename(art.path)),
    ["POSTER.JpG", "FanArt.WebP"],
  );
});

test("a symlink that leaves the root is refused, and without a root no symlink is followed", async (t) => {
  const root = await temporaryDirectory(t, "root");
  const outside = await temporaryDirectory(t, "outside");
  const directory = path.join(root, "movies", "Linked Film (2018)");
  const file = path.join(directory, "Linked Film.mkv");
  await writeText(file, "video");
  await writeText(path.join(outside, "Linked Film.nfo"), "<movie><title>Outside</title></movie>");
  await writeText(path.join(outside, "poster.jpg"), "jpeg");

  const nfoLink = await symlink(path.join(outside, "Linked Film.nfo"), path.join(directory, "Linked Film.nfo"));
  const posterLink = await symlink(path.join(outside, "poster.jpg"), path.join(directory, "poster.jpg"));
  if (!nfoLink || !posterLink) {
    t.skip("symbolic links are not available on this host");
    return;
  }

  const guarded = await readMovieLocalMetadata(file, { root });
  assert.equal(guarded.metadata.title, null);
  assert.equal(guarded.metadata.nfoPath, null);
  assert.deepEqual(guarded.metadata.artwork, []);
  assert.deepEqual(guarded.metadata.sources, []);
  assert.ok(
    guarded.warnings.some((message) => message.includes("resolves outside")),
    `expected an outside-root warning, got ${JSON.stringify(guarded.warnings)}`,
  );

  const unguarded = await readMovieLocalMetadata(file);
  assert.equal(unguarded.metadata.title, null);
  assert.deepEqual(unguarded.metadata.artwork, []);
  assert.ok(
    unguarded.warnings.some((message) => message.includes("symbolic link")),
    `expected a symlink warning, got ${JSON.stringify(unguarded.warnings)}`,
  );
});

test("a series directory symlink is not followed", async (t) => {
  const root = await temporaryDirectory(t, "series-link");
  const actual = path.join(root, "tv", "Actual Show");
  const linked = path.join(root, "tv", "Linked Show");
  await writeText(path.join(actual, "tvshow.nfo"), "<tvshow><title>Actual Show</title></tvshow>");
  await writeText(path.join(actual, "poster.jpg"), "jpeg");
  if (!(await symlink(actual, linked))) {
    t.skip("symbolic links are not available on this host");
    return;
  }

  const result = await readSeriesLocalMetadata(linked, { root });
  assert.equal(result.metadata.title, null);
  assert.deepEqual(result.metadata.artwork, []);
  assert.ok(
    result.warnings.some((message) => message.includes("symbolic link")),
    `expected a symlink warning, got ${JSON.stringify(result.warnings)}`,
  );
});

test("an oversized NFO is refused before it is parsed", async (t) => {
  const root = await temporaryDirectory(t, "oversize");
  const directory = path.join(root, "Huge");
  const file = path.join(directory, "Huge.mkv");
  await writeText(file, "video");
  const padded = `<movie><title>Too Big</title>${"a".repeat(LOCAL_NFO_MAX_BYTES)}`;
  assert.ok(Buffer.byteLength(padded) > LOCAL_NFO_MAX_BYTES);
  await writeText(path.join(directory, "Huge.nfo"), padded);

  await assert.doesNotReject(readMovieLocalMetadata(file));
  const result = await readMovieLocalMetadata(file);
  assert.equal(result.metadata.title, null);
  assert.equal(result.metadata.nfoPath, null);
  assert.ok(
    result.warnings.some((message) => message.includes("cap")),
    `expected a size-cap warning, got ${JSON.stringify(result.warnings)}`,
  );
});

test("parseNfo decodes entities, unwraps CDATA and reads every id shape", () => {
  const facts = parseNfo(`<movie>
  <title>Fish &amp; Chips &lt;3 &#39;quoted&#39; &quot;x&quot;</title>
  <plot><![CDATA[Line one & <tag> stays literal]]></plot>
  <premiered>2019-05-02</premiered>
  <genre>Comedy</genre>
  <genre>Comedy</genre>
  <genre>Drama</genre>
  <uniqueid type="tmdb" default="true">42</uniqueid>
  <imdbid>tt7654321</imdbid>
  <season>0</season>
  <episode>0</episode>
  <showtitle>Some Show</showtitle>
  <aired>2019-05-02</aired>
  <runtime> 45 </runtime>
</movie>`);

  assert.equal(facts.title, "Fish & Chips <3 'quoted' \"x\"");
  assert.equal(facts.originalTitle, null);
  assert.equal(facts.overview, "Line one & <tag> stays literal");
  assert.equal(facts.year, 2019);
  assert.equal(facts.runtimeMinutes, 45);
  assert.deepEqual(facts.genres, ["Comedy", "Drama"]);
  assert.deepEqual(facts.providerIds, { tmdb: "42", imdb: "tt7654321" });
  assert.equal(facts.season, 0);
  assert.equal(facts.episode, 0);
  assert.equal(facts.seriesTitle, "Some Show");
  assert.equal(facts.aired, "2019-05-02");
});

test("parseNfo never throws on empty, broken or bogus provider-id input", () => {
  const empty = parseNfo("");
  assert.equal(empty.title, null);
  assert.deepEqual(empty.genres, []);

  const broken = parseNfo("<movie><title>Still Read</title><tmdbid>unknown</tmdbid>");
  assert.equal(broken.title, "Still Read");
  assert.deepEqual(broken.providerIds, {});
});
