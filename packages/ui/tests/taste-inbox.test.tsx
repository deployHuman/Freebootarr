import "./dom";

import React from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import TastePage from "../app/taste/page";
import type { TasteCandidate, TasteInboxResponse } from "../lib/types";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  overviewFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

const INSTANCE = "jellyfin-1";
const USER = "user-1";
const ARTIST = "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
  window.history.replaceState(null, "", "/");
});

function openFavourites(): void {
  window.history.replaceState(null, "", "/taste?tab=favourites");
}

function musicCandidate(pending: boolean): TasteCandidate {
  return {
    id: 7,
    source: "jellyfin",
    instanceId: INSTANCE,
    mediaType: "music",
    subjectKind: "artist",
    provider: "musicbrainz",
    subjectId: ARTIST,
    mbid: ARTIST,
    name: "Björk",
    disambiguation: "Icelandic musician",
    status: pending ? "pending" : "accepted",
    relation: pending ? "new" : "accepted",
    reason: null,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    decidedAt: null,
    decidedBy: null,
    evidence: [
      {
        userId: USER,
        itemId: "track-1",
        itemType: "track",
        itemName: "Jóga",
        albumName: "Homogenic",
        observedAt: "2026-12-13T00:00:00.000Z",
      },
    ],
  };
}

function movieCandidate(): TasteCandidate {
  return {
    id: 8,
    source: "jellyfin",
    instanceId: INSTANCE,
    mediaType: "movie",
    subjectKind: "movie",
    provider: "tmdb",
    subjectId: "81234",
    mbid: null,
    name: "The Quiet Signal",
    disambiguation: null,
    status: "pending",
    relation: "new",
    reason: null,
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
    decidedAt: null,
    decidedBy: null,
    evidence: [
      {
        userId: USER,
        itemId: "movie-1",
        itemType: "movie",
        itemName: "The Quiet Signal",
        albumName: null,
        observedAt: "2026-12-14T00:00:00.000Z",
      },
    ],
  };
}

function inbox(pending: boolean): TasteInboxResponse {
  return {
    candidates: pending ? [musicCandidate(true)] : [],
    counts: pending
      ? { pending: 1, accepted: 0, rejected: 0, ignored: 0 }
      : { pending: 0, accepted: 1, rejected: 0, ignored: 0 },
    relations: pending
      ? { new: 1, accepted: 0, "in-taste": 0, blocked: 0, rejected: 0, ignored: 0 }
      : { new: 0, accepted: 1, "in-taste": 0, blocked: 0, rejected: 0, ignored: 0 },
    mediaCounts: { music: 1, movie: 0, tv: 0 },
    page: { limit: 100, offset: 0, total: pending ? 1 : 0, returned: pending ? 1 : 0 },
  };
}

function integrationStub(call: FetchCall): Response | null {
  if (call.url === "/api/integrations") {
    return json({
      instances: [
        {
          id: INSTANCE,
          kind: "jellyfin",
          name: "Home Jellyfin",
          baseUrl: "http://jellyfin.lan:8096",
          enabled: true,
          createdAt: "2026-12-13T00:00:00.000Z",
          createdBy: "ui:test",
          hasApiKey: true,
          source: "stored",
          secretLabel: "api-key",
          available: true,
          unavailableReason: null,
        },
      ],
      envFallback: false,
    });
  }
  if (call.url === `/api/integrations/${INSTANCE}/users`) {
    return json({ users: [{ id: USER, name: "Ada" }] });
  }
  return null;
}

function shell(call: FetchCall): Response | null {
  if (call.url === "/api/overview") return json(overviewFixture());
  if (call.url === "/api/features") return json({ features: [], limits: { maxLimit: 200 } });
  if (call.url === "/api/media") return json({ enabled: ["music", "movie", "tv"] });
  return null;
}

test("a favourite candidate is reviewed and accepted into the seed list", async () => {
  let pending = true;
  openFavourites();
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    const integration = integrationStub(call);
    if (integration !== null) return integration;
    if (call.url === "/api/taste/inbox?status=pending") {
      return json(inbox(pending));
    }
    if (call.url === `/api/taste/artists?mbid=${ARTIST}`) {
      return json({ artist: {
        mbid: ARTIST, name: "Björk", type: "Person", area: "Iceland", beginArea: "Reykjavík",
        lifeSpan: { begin: "1965-11-21", end: null, ended: false }, genres: ["art pop"], tags: ["art pop", "experimental"],
        imageUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/Artist.jpg?width=500",
        profileUrl: `https://musicbrainz.org/artist/${ARTIST}`,
      } });
    }
    if (call.url === "/api/taste/inbox/7/accept" && call.method === "POST") {
      pending = false;
      return json({
        candidate: { ...musicCandidate(false), status: "accepted", relation: "accepted" },
        changed: true,
        counts: { pending: 0, accepted: 1, rejected: 0, ignored: 0 },
      });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<TastePage />);

  const open = await screen.findByRole("button", { name: "Open Björk" });
  assert.ok(screen.getByText(/Hearted: 1 track/));
  assert.ok(!stub.calls.some(({ url }) => url.includes("?mbid=")), "the inbox does not look up every artist");
  open.focus();
  fireEvent.click(open);
  const drawer = await screen.findByRole("dialog", { name: "Björk" });
  assert.ok(within(drawer).getByText("Jóga"));
  assert.ok(await within(drawer).findByText("1965-11-21"));
  assert.ok(within(drawer).getByText("Born"));
  assert.ok(within(drawer).getByText("Reykjavík"));
  assert.ok(within(drawer).getByText("art pop"));
  assert.equal(within(drawer).getByRole("link", { name: "View on MusicBrainz" }).getAttribute("href"),
    `https://musicbrainz.org/artist/${ARTIST}`);
  assert.ok(drawer.querySelector("img[src*='commons.wikimedia.org']"));
  fireEvent.keyDown(drawer, { key: "Escape" });
  assert.equal(document.activeElement, open);

  fireEvent.click(screen.getByRole("button", { name: "Save artist" }));

  assert.ok(await screen.findByText(/Saved Björk/));
  const accept = (stub?.calls ?? []).find((call) => call.url === "/api/taste/inbox/7/accept");
  assert.ok(accept);
  assert.equal(accept.method, "POST");
  assert.deepEqual(accept.body, {});
  await waitFor(() => assert.ok(screen.getByText("Nothing waiting")));
  assertNoForbiddenText();
});

test("reading favourites reports the sync and shows unresolved items", async () => {
  openFavourites();
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    const integration = integrationStub(call);
    if (integration !== null) return integration;
    if (call.url === "/api/taste/inbox?status=pending") {
      return json(inbox(false));
    }
    if (call.url === `/api/integrations/${INSTANCE}/favourites/sync` && call.method === "POST") {
      return json({
        sync: {
          source: "jellyfin",
          instanceId: INSTANCE,
          userId: USER,
          dryRun: false,
          considered: 3,
          resolved: 2,
          unresolved: [
            {
              itemId: "movie-9",
              itemType: "movie",
              itemName: "Mystery Film",
              mediaType: "movie",
              artistName: null,
              reason: "missing-provider-id",
            },
          ],
          candidates: 2,
          pending: 1,
          accepted: 0,
          rejected: 0,
          ignored: 1,
          alreadySeed: 0,
          alreadyBlocked: 1,
          evidence: 3,
        },
      });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<TastePage />);
  assert.ok(await screen.findByText("Nothing waiting"));
  assert.ok(await screen.findByText("Ada"));

  fireEvent.click(screen.getByRole("button", { name: "Read favourites" }));

  assert.ok(await screen.findByText(/Read 3 favourites/));
  assert.ok(screen.getByText(/Could not match 1 favourite/));
  assert.ok(screen.getByText(/Mystery Film/));
  assert.ok(screen.getByText(/no supported provider id/));
  const sync = (stub?.calls ?? []).find(
    (call) => call.url === `/api/integrations/${INSTANCE}/favourites/sync`,
  );
  assert.ok(sync);
  assert.deepEqual(sync.body, { userId: USER });
  assertNoForbiddenText();
});

test("the Taste tabs switch views and keep the view in the URL", async () => {
  window.history.replaceState(null, "", "/taste");
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    if (call.method === "GET" && call.url === "/api/taste") {
      return json({
        genres: [],
        seedArtists: [],
        blockedArtists: [],
        extraGenres: [],
        excludeGenres: [],
        genreTopN: 40,
        lookbackDays: 7,
        catalogue: [],
      });
    }
    if (call.method === "GET" && call.url === "/api/settings") {
      return json({
        settings: [],
        values: { lookback_days: 7 },
        defaults: { lookback_days: 7 },
        leafKeys: ["lookback_days"],
        actor: "test",
      });
    }
    if (call.url === "/api/discover/music") return json({ runId: null, generatedAt: null, cards: [] });
    const integration = integrationStub(call);
    if (integration !== null) return integration;
    if (call.url === "/api/taste/inbox?status=pending") {
      return json(inbox(true));
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<TastePage />);

  assert.ok(await screen.findByText("Browse genres"));
  const tabs = screen.getByRole("tablist", { name: "Taste views" });
  fireEvent.click(within(tabs).getByRole("tab", { name: "Favourites" }));

  assert.ok(await screen.findByRole("button", { name: "Read favourites" }));
  assert.equal(window.location.search, "?tab=favourites");
  assert.equal(
    screen.getByRole("tab", { name: "Favourites" }).getAttribute("aria-selected"),
    "true",
  );

  fireEvent.click(screen.getByRole("tab", { name: "Profile" }));
  assert.ok(await screen.findByText("Browse genres"));
  assert.equal(window.location.search, "");
  assertNoForbiddenText();
});

test("favourites filters by media and overlap across music and movies", async () => {
  openFavourites();
  const accepted: TasteCandidate = {
    ...musicCandidate(false),
    id: 9,
    status: "ignored",
    relation: "in-taste",
    reason: "already-seed",
    name: "Opeth",
    subjectId: "27617f1f-2a7b-44df-b345-0aedde68d28a",
    mbid: "27617f1f-2a7b-44df-b345-0aedde68d28a",
  };
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    const integration = integrationStub(call);
    if (integration !== null) return integration;
    if (call.url === "/api/taste/inbox?status=pending") {
      return json({
        candidates: [musicCandidate(true), movieCandidate()],
        counts: { pending: 2, accepted: 1, rejected: 0, ignored: 1 },
        relations: { new: 2, accepted: 0, "in-taste": 1, blocked: 0, rejected: 0, ignored: 0 },
        mediaCounts: { music: 2, movie: 1, tv: 0 },
        page: { limit: 100, offset: 0, total: 2, returned: 2 },
      });
    }
    if (call.url === "/api/taste/inbox?status=pending&mediaType=movie") {
      return json({
        candidates: [movieCandidate()],
        counts: { pending: 2, accepted: 1, rejected: 0, ignored: 1 },
        relations: { new: 2, accepted: 0, "in-taste": 1, blocked: 0, rejected: 0, ignored: 0 },
        mediaCounts: { music: 2, movie: 1, tv: 0 },
        page: { limit: 100, offset: 0, total: 1, returned: 1 },
      });
    }
    if (call.url === "/api/taste/inbox?overlap=true&mediaType=movie") {
      return json({
        candidates: [accepted],
        counts: { pending: 2, accepted: 1, rejected: 0, ignored: 1 },
        relations: { new: 2, accepted: 0, "in-taste": 1, blocked: 0, rejected: 0, ignored: 0 },
        mediaCounts: { music: 2, movie: 1, tv: 0 },
        page: { limit: 100, offset: 0, total: 1, returned: 1 },
      });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<TastePage />);

  assert.ok(await screen.findByText("The Quiet Signal"));
  assert.ok(screen.getByRole("button", { name: "Accept movie" }));

  const mediaFilter = screen.getByRole("group", { name: "Favourite media" });
  assert.ok(within(mediaFilter).getByRole("button", { name: "All media 3", pressed: true }));
  assert.equal(within(mediaFilter).queryByRole("button", { name: /TV/ }), null);
  fireEvent.click(within(mediaFilter).getByRole("button", { name: "Movies 1", pressed: false }));
  await waitFor(() => {
    assert.ok(
      (stub?.calls ?? []).some(
        (call) => call.url === "/api/taste/inbox?status=pending&mediaType=movie",
      ),
    );
  });
  assert.ok(await screen.findByRole("button", { name: "Movies 1", pressed: true }));
  const favouriteUrl = new URLSearchParams(window.location.search);
  assert.equal(favouriteUrl.get("tab"), "favourites");
  assert.equal(favouriteUrl.get("media"), "movie");

  const views = screen.getByRole("group", { name: "Favourite views" });
  fireEvent.click(within(views).getByRole("button", { name: /Overlap/ }));
  assert.ok(await screen.findByText("Opeth"));
  assert.ok(screen.getByText("already in taste"));
  assertNoForbiddenText();
});

test("a favourite media filter survives a reload through the URL", async () => {
  window.history.replaceState(null, "", "/taste?tab=favourites&media=movie");
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    const integration = integrationStub(call);
    if (integration !== null) return integration;
    if (call.url === "/api/taste/inbox?status=pending&mediaType=movie") {
      return json({
        candidates: [movieCandidate()],
        counts: { pending: 1, accepted: 0, rejected: 0, ignored: 0 },
        relations: { new: 1, accepted: 0, "in-taste": 0, blocked: 0, rejected: 0, ignored: 0 },
        mediaCounts: { music: 1, movie: 1, tv: 0 },
        page: { limit: 100, offset: 0, total: 1, returned: 1 },
      });
    }
    if (call.url.startsWith("/api/taste/inbox?status=pending")) return json(inbox(true));
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<TastePage />);

  assert.ok(await screen.findByText("The Quiet Signal"));
  const mediaFilter = screen.getByRole("group", { name: "Favourite media" });
  assert.ok(within(mediaFilter).getByRole("button", { name: /Movies/ }).getAttribute("aria-pressed") === "true");
  assert.equal(new URLSearchParams(window.location.search).get("media"), "movie");
  assertNoForbiddenText();
});

test("a disabled media type in the Favourites URL is named as not enabled", async () => {
  window.history.replaceState(null, "", "/taste?tab=favourites&media=movie");
  stub = installFetch((call) => {
    if (call.url === "/api/media") return json({ enabled: ["music"] });
    const shared = shell(call);
    if (shared !== null) return shared;
    const integration = integrationStub(call);
    if (integration !== null) return integration;
    if (call.url.startsWith("/api/taste/inbox")) return json(inbox(false));
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<TastePage />);

  assert.ok(await screen.findByText("Movies is not enabled"));
  assert.ok(screen.getByRole("group", { name: "Favourite media" }));
  assert.equal(new URLSearchParams(window.location.search).get("media"), "movie");
  assertNoForbiddenText();
});
