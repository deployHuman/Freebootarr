import assert from "node:assert/strict";
import { test } from "node:test";

import { OpenSubtitlesProvider } from "../src/subtitles/opensubtitles.js";
import type { SubtitleSearchRequest } from "../src/subtitles/types.js";

const request: SubtitleSearchRequest = {
  mediaType: "tv",
  title: "Example Show",
  year: 2020,
  imdbId: "tt1234567",
  tmdbId: "100",
  tvdbId: null,
  season: 2,
  episode: 3,
  fileName: "Example.Show.S02E03.1080p.mkv",
  fileSizeBytes: 1000,
  movieHash: "0123456789abcdef",
  languages: ["sv-SE", "en"],
  hearingImpaired: "avoid",
  forced: "avoid",
  includeMachineTranslated: false,
  includeAiTranslated: false,
  limit: 5,
};

test("OpenSubtitles search sends normalized ids, season/episode and sorted query parameters", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = (async (input: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url: input, ...(init === undefined ? {} : { init }) });
    return new Response(
      JSON.stringify({
        data: [
          {
            id: "8520224",
            attributes: {
              subtitle_id: "8520224",
              language: "sv",
              download_count: 147,
              hearing_impaired: false,
              foreign_parts_only: false,
              moviehash_match: true,
              machine_translated: false,
              ai_translated: false,
              from_trusted: true,
              ratings: 8,
              release: "Example.Show.S02E03.1080p",
              feature_details: { season_number: 2, episode_number: 3 },
              files: [{ file_id: 42, file_name: "Example.Show.S02E03.sv.srt" }],
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  const provider = new OpenSubtitlesProvider({
    apiKey: "test-key",
    fetch: fetchImpl,
    requestIntervalMs: 0,
  });
  const candidates = await provider.search(request);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.providerFileId, "42");
  assert.equal(candidates[0]?.language, "sv");
  assert.equal(candidates[0]?.hashMatch, true);
  const url = new URL(calls[0]?.url ?? "");
  assert.equal(url.pathname, "/api/v1/subtitles");
  const keys = [...url.searchParams.keys()];
  assert.deepEqual(keys, [...keys].sort());
  assert.equal(url.searchParams.get("parent_imdb_id"), "1234567");
  assert.equal(url.searchParams.get("season_number"), "2");
  assert.equal(url.searchParams.get("episode_number"), "3");
  assert.equal(url.searchParams.get("languages"), "en,sv");
  assert.equal(url.searchParams.get("type"), "episode");
  assert.equal(url.searchParams.get("moviehash"), "0123456789abcdef");
  assert.equal(new Headers(calls[0]?.init?.headers).get("api-key"), "test-key");
});

test("OpenSubtitles download fetches the temporary link without sending the API key", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = (async (input: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url: input, ...(init === undefined ? {} : { init }) });
    if (input.endsWith("/download")) {
      return new Response(
        JSON.stringify({
          link: "https://www.opensubtitles.com/download/file.srt",
          file_name: "Example.Show.S02E03.sv.srt",
          remaining: 98,
          reset_time_utc: "2026-12-18T00:00:00.000Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("1\n00:00:01,000 --> 00:00:02,000\nHej\n", {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  }) as unknown as typeof fetch;
  const provider = new OpenSubtitlesProvider({
    apiKey: "test-key",
    fetch: fetchImpl,
    requestIntervalMs: 0,
  });
  const [, candidate] = [
    null,
    {
      provider: "opensubtitles",
      providerSubtitleId: "1",
      providerFileId: "42",
      providerLanguage: "sv",
      language: "sv",
      forced: false,
      hearingImpaired: false,
      machineTranslated: false,
      aiTranslated: false,
      releaseName: null,
      fileName: "Example.srt",
      hashMatch: false,
      downloadCount: 0,
      ratings: 0,
      fromTrusted: false,
      score: 0,
      reasons: [],
    },
  ] as const;
  const downloaded = await provider.download(candidate);
  assert.equal(downloaded.remaining, 98);
  assert.equal(downloaded.files.length, 1);
  assert.match(new TextDecoder().decode(downloaded.files[0]?.bytes), /Hej/);
  const fileCall = calls.find((call) => call.url.startsWith("https://www.opensubtitles.com/"));
  assert.ok(fileCall);
  const headers = new Headers(fileCall?.init?.headers);
  assert.equal(headers.get("api-key"), null);
  assert.equal(headers.get("authorization"), null);
});
