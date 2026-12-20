import assert from "node:assert/strict";
import { test } from "node:test";

import { musicBrainzTenantOf } from "../src/integrations/musicbrainz-tenant.js";

const BUILT_IN_PLUGINS = [
  { Name: "MusicBrainz", Version: "12.4.0.0", Status: "Active", CanUninstall: false },
  { Name: "TheAudioDB", Version: "1.0.0.0", Status: "Active", CanUninstall: false },
];

const USER_PLUGINS_WITH = [
  { Name: "MusicBrainz", Version: "10.0.0.0", Status: "Active", CanUninstall: true },
  { Name: "Open Subtitles", Version: "20.0.0.0", Status: "Active", CanUninstall: true },
];

const LIBRARY_OBJECT_WITH_FETCHERS = [
  {
    Name: "Music",
    LibraryOptions: {
      TypeOptions: {
        Audio: {
          MetadataFetchers: ["MusicBrainz", "AudioDb"],
          MetadataFetcherOrder: ["MusicBrainz", "AudioDb"],
        },
      },
    },
  },
];

const LIBRARY_ARRAY_DISABLED = [
  {
    Name: "Music",
    LibraryOptions: {
      TypeOptions: [
        {
          Type: "MusicArtist",
          MetadataFetchers: ["TheAudioDB"],
          MetadataFetcherOrder: ["TheAudioDB", "MusicBrainz"],
        },
        {
          Type: "MusicAlbum",
          MetadataFetchers: [],
          MetadataFetcherOrder: ["MusicBrainz", "TheAudioDB"],
        },
      ],
    },
  },
];

test("Jellyfin's built-in MusicBrainz plugin alone is not evidence of use", () => {
  const tenant = musicBrainzTenantOf({ plugins: BUILT_IN_PLUGINS, libraries: [] });
  assert.equal(tenant.verdict, "does-not-use");
  assert.deepEqual(tenant.plugins, []);
});

test("Jellyfin 12.4 array TypeOptions reads enabled fetchers, not order", () => {
  const tenant = musicBrainzTenantOf({ plugins: BUILT_IN_PLUGINS, libraries: LIBRARY_ARRAY_DISABLED });
  assert.equal(tenant.verdict, "does-not-use");
  assert.deepEqual(tenant.libraries, []);
});

test("a library whose enabled fetchers name it counts even with no plugin list", () => {
  const tenant = musicBrainzTenantOf({ plugins: null, libraries: LIBRARY_OBJECT_WITH_FETCHERS });
  assert.equal(tenant.verdict, "uses");
  assert.deepEqual(tenant.libraries, ["Music"]);
});

test("array-shaped TypeOptions with an enabled MusicBrainz fetcher counts", () => {
  const tenant = musicBrainzTenantOf({
    plugins: BUILT_IN_PLUGINS,
    libraries: [
      {
        Name: "Music",
        LibraryOptions: {
          TypeOptions: [
            { Type: "MusicArtist", MetadataFetchers: ["MusicBrainz"] },
            { Type: "MusicAlbum", MetadataFetchers: [] },
          ],
        },
      },
    ],
  });
  assert.equal(tenant.verdict, "uses");
  assert.deepEqual(tenant.libraries, ["Music"]);
});

test("a user-installed MusicBrainz plugin is a fallback when libraries cannot be read", () => {
  const tenant = musicBrainzTenantOf({ plugins: USER_PLUGINS_WITH, libraries: null });
  assert.equal(tenant.verdict, "uses");
  assert.deepEqual(tenant.plugins, ["MusicBrainz"]);
});

test("an installed plugin alone does not count when libraries answered none", () => {
  const tenant = musicBrainzTenantOf({
    plugins: USER_PLUGINS_WITH,
    libraries: [{ Name: "Music", LibraryOptions: { TypeOptions: [] } }],
  });
  assert.equal(tenant.verdict, "does-not-use");
  assert.deepEqual(tenant.plugins, []);
  assert.deepEqual(tenant.libraries, []);
});

test("a server that answered without mentioning it is a real 'no'", () => {
  const tenant = musicBrainzTenantOf({
    plugins: [{ Name: "Open Subtitles" }],
    libraries: [{ Name: "Movies", LibraryOptions: { TypeOptions: { Movie: { MetadataFetchers: ["TheMovieDb"] } } } }],
  });
  assert.equal(tenant.verdict, "does-not-use");
  assert.deepEqual(tenant.plugins, []);
  assert.deepEqual(tenant.libraries, []);
});

test("a shape we cannot read is 'unknown', never 'no'", () => {
  // This is the rule that matters: these endpoints are version- and
  // permission-sensitive, and reporting a gap as "no MusicBrainz here" would be a
  // confident lie about somebody's own server.
  const tenant = musicBrainzTenantOf({ plugins: "not an array", libraries: null });
  assert.equal(tenant.verdict, "unknown");
  assert.ok((tenant.reason ?? "").length > 0, "an unknown says why");
});

test("one readable endpoint that says no is enough for a 'no'", () => {
  // Plugins answered with an empty list; libraries were unreadable. The server
  // did answer the question, so the verdict is not a gap.
  const tenant = musicBrainzTenantOf({ plugins: [], libraries: { nonsense: true } });
  assert.equal(tenant.verdict, "does-not-use");
});

test("a fetcher ordered but not enabled does not count as configured", () => {
  const tenant = musicBrainzTenantOf({
    plugins: [],
    libraries: [
      {
        Name: "Music",
        LibraryOptions: {
          TypeOptions: { Audio: { MetadataFetchers: [], MetadataFetcherOrder: ["MusicBrainz"] } },
        },
      },
    ],
  });
  assert.equal(tenant.verdict, "does-not-use");
  assert.deepEqual(tenant.libraries, []);
});
