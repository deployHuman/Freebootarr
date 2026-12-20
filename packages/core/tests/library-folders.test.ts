import { test } from "node:test";
import assert from "node:assert/strict";

import { mediaLibrariesOf, suggestedRoots } from "../src/integrations/index.js";

test("mediaLibrariesOf reads Jellyfin's VirtualFolders array", () => {
  const libraries = mediaLibrariesOf([
    { Name: "Music", CollectionType: "music", Locations: ["/media/music"] },
    { Name: "Films", CollectionType: "movies", Locations: ["/media/movies"] },
    { Name: "Shows", CollectionType: "tvshows", Locations: ["/media/tv"] },
  ]);
  assert.deepEqual(
    libraries.map((library) => [library.name, library.mediaType, library.locations[0]]),
    [
      ["Music", "music", "/media/music"],
      ["Films", "movie", "/media/movies"],
      ["Shows", "tv", "/media/tv"],
    ],
  );
});

test("mediaLibrariesOf reads paths from LibraryOptions when Locations is absent", () => {
  const libraries = mediaLibrariesOf([
    {
      Name: "Music",
      CollectionType: "music",
      LibraryOptions: { PathInfos: [{ Path: "/mnt/a" }, { Path: "/mnt/b" }] },
    },
  ]);
  assert.deepEqual(libraries[0]?.locations, ["/mnt/a", "/mnt/b"]);
});

test("mediaLibrariesOf accepts the MediaFolders envelope and keeps it pathless", () => {
  const libraries = mediaLibrariesOf({
    Items: [{ Name: "Music", CollectionType: "music", ItemId: "abc" }],
  });
  assert.equal(libraries.length, 1);
  assert.equal(libraries[0]?.id, "abc");
  assert.equal(libraries[0]?.mediaType, "music");
  assert.deepEqual(libraries[0]?.locations, []);
});

test("mediaLibrariesOf keeps an unknown or mixed library without guessing its type", () => {
  const libraries = mediaLibrariesOf([
    { Name: "Mixed content", CollectionType: "", Locations: ["/media/mixed"] },
    { Name: "Box sets", CollectionType: "boxsets", Locations: ["/media/boxsets"] },
  ]);
  assert.deepEqual(
    libraries.map((library) => library.mediaType),
    [null, null],
  );
});

test("mediaLibrariesOf answers an unreadable payload with no libraries rather than a throw", () => {
  for (const payload of [null, "nope", 42, { Items: "no" }, [{}, { Name: "  " }]]) {
    assert.deepEqual(mediaLibrariesOf(payload), []);
  }
});

test("suggestedRoots names a settings key per media type and skips pathless libraries", () => {
  const libraries = mediaLibrariesOf([
    { Name: "Music", CollectionType: "music", Locations: ["/media/music"] },
    { Name: "Music (2)", CollectionType: "music", Locations: ["/media/music2"] },
    { Name: "Films", CollectionType: "movies" },
    { Name: "Mixed", CollectionType: "mixed", Locations: ["/media/all"] },
  ]);
  // The second music library is a conflict the wizard cannot settle, and the
  // pathless Films folder cannot fill a root, so both are left out.
  assert.deepEqual(suggestedRoots(libraries), [
    {
      key: "media.music.library_root",
      mediaType: "music",
      path: "/media/music",
      library: "Music",
    },
  ]);
});
