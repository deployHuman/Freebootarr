import "./dom";

import React from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { LibraryScanPanel } from "../components/LibraryScanPanel";
import { assertNoForbiddenText, installFetch, json, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function scanView(state: string) {
  return {
    id: "scan-1",
    state,
    startedAt: "2026-12-11T10:00:00.000Z",
    finishedAt: state === "running" ? null : "2026-12-11T10:01:00.000Z",
    roots: [{ path: "/music", mediaType: "music", realPath: "/music", error: null }],
    mediaTypes: ["music"],
    fingerprint: false,
    warnings: [],
    counts: {
      total: 1,
      byConfidence: { confirmed: 1, possible: 0, unmatched: 0 },
      byAction: { adopt: 1, none: 0 },
      byMediaType: { music: 1, movie: 0, tv: 0 },
    },
    reason: null,
  };
}

const ITEM = {
  id: 7,
  scanId: "scan-1",
  path: "/music/Artist/Album/01 - One.flac",
  mediaType: "music",
  sizeBytes: 1024,
  identity: { dev: 1, ino: 2, mtimeMs: 3, sizeBytes: 1024 },
  rung: 1,
  confidence: "confirmed",
  subject: { kind: "release", id: "mbid-release", name: "Album" },
  action: "adopt",
  reason: "musicbrainz-release-id",
  facts: {
    tags: {},
    audio: null,
    quality: { raterId: "music.quality", raterVersion: 1, rank: 5, label: "Lossless 16-bit" },
    components: {},
    revision: null,
    template: {},
  },
};

function detail() {
  return {
    scan: scanView("done"),
    items: [ITEM],
    page: { limit: 200, offset: 0, returned: 1 },
  };
}

function lidarrSetting(
  key: string,
  value: unknown,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    key,
    value,
    default: value,
    isOverride: false,
    note: null,
    help: null,
    updatedAt: null,
    updatedBy: null,
    kind: "text",
    values: null,
    min: null,
    max: null,
    itemKind: null,
    opaque: false,
    group: "migration",
    scope: "music",
    unit: null,
    allowEmpty: true,
    minItems: null,
    hidden: true,
    ...overrides,
  };
}

const LIDARR_ROWS = [
  lidarrSetting("library.lidarr_url", "http://lidarr.lan:8686"),
  lidarrSetting("library.lidarr_api_key", null, {
    writeOnly: true,
    default: "",
    allowEmpty: true,
  }),
  lidarrSetting("library.lidarr_concurrency", 4, { kind: "integer", min: 1, max: 8, unit: "count" }),
  lidarrSetting("library.lidarr_max_artists", 2_000, {
    kind: "integer",
    min: 1,
    max: 10_000,
    unit: "count",
  }),
];

function settingsBody(rows: readonly Record<string, unknown>[]): Record<string, unknown> {
  return {
    settings: rows,
    values: {},
    defaults: {},
    leafKeys: rows.map((row) => row.key),
    actor: "test",
  };
}

test("a scan that is already running is opened and followed, not ignored", async () => {
  // The shape a first scan of a real collection presents: it was started from a
  // terminal (or the page was reloaded) and is still running when the panel
  // mounts. Before this, the panel showed "No scan has been read yet" beside a
  // history row that said "running", which reads as broken.
  let polls = 0;
  const withTotal = (state: string, total: number) => {
    const view = scanView(state);
    return { ...view, counts: { ...view.counts, total } };
  };
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/library/scans?limit=")) {
      // Deliberately stale: the list catches up less often than the preview.
      return json({ scans: [withTotal("running", 1)], page: { limit: 20, offset: 0, returned: 1, total: 1 } });
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      polls += 1;
      if (polls === 1) {
        return json({ scan: withTotal("running", 1), items: [], page: { limit: 200, offset: 0, returned: 0 } });
      }
      if (polls === 2) {
        return json({ scan: withTotal("running", 2), items: [ITEM], page: { limit: 200, offset: 0, returned: 1 } });
      }
      return json({ scan: withTotal("done", 2), items: [ITEM], page: { limit: 200, offset: 0, returned: 1 } });
    }
    return json({}, 404);
  });

  render(<LibraryScanPanel onAdopted={() => undefined} />);

  await waitFor(() => {
    assert.ok(screen.queryByText("No scan has been read yet") === null, "the running scan is shown");
  });

  // Sampled, because the follow is a sequence of states rather than one final
  // one: what matters is that the preview and its history row both moved while
  // the walk was still going.
  const seen: string[] = [];
  const seenTotals: string[] = [];
  for (let tick = 0; tick < 40 && polls < 4; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    seen.push(document.body.textContent ?? "");
    // The Total column of the newest history row.
    seenTotals.push(
      document
        .querySelector('[aria-label="Scan history"]')
        ?.querySelectorAll("tbody tr")[0]
        ?.querySelectorAll("td")[5]?.textContent ?? "",
    );
  }

  assert.ok(
    seen.some((text) => text.includes("01 - One.flac")),
    "the preview fills while the walk is still running",
  );
  assert.ok(
    seenTotals.includes("2"),
    "and the history row moves with it instead of keeping the count the list returned",
  );
  assert.ok(polls >= 3, "the follow kept asking until the scan finished");
});

test("scan history is a closed table that opens a run and pages older ones", async () => {
  // 100-run history must not become 100 pills: the runs live in a closed
  // table, the open one is marked, and the rest wait behind one button.
  const newest = scanView("done");
  const older = {
    ...scanView("failed"),
    id: "scan-0",
    startedAt: "2026-12-10T08:00:00.000Z",
    reason: "the walk stopped",
    counts: {
      ...scanView("failed").counts,
      total: 50,
      byConfidence: { confirmed: 42, possible: 3, unmatched: 5 },
    },
  };
  const oldest = {
    ...scanView("cancelled"),
    id: "scan-oldest",
    startedAt: "2026-12-09T08:00:00.000Z",
    counts: {
      ...scanView("cancelled").counts,
      total: 7,
      byConfidence: { confirmed: 7, possible: 0, unmatched: 0 },
    },
  };
  stub = installFetch((call) => {
    if (call.url === "/api/library/scans?limit=20") {
      return json({ scans: [newest, older], page: { limit: 20, offset: 0, returned: 2, total: 3 } });
    }
    if (call.url === "/api/library/scans?limit=40") {
      return json({
        scans: [newest, older, oldest],
        page: { limit: 40, offset: 0, returned: 3, total: 3 },
      });
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      return json({ scan: newest, items: [], page: { limit: 200, offset: 0, returned: 0 } });
    }
    if (call.url.startsWith("/api/library/scans/scan-0")) {
      return json({ scan: older, items: [], page: { limit: 200, offset: 0, returned: 0 } });
    }
    return json({}, 500);
  });

  render(<LibraryScanPanel onAdopted={() => undefined} />);

  // The newest run opens on mount, so its summary is the first thing shown.
  await waitFor(() => screen.getByText("1 confirmed · 0 possible · 0 unmatched"));
  const history = document.querySelector('[aria-label="Scan history"]');
  assert.ok(history, "the runs are listed");
  assert.equal(history.closest("details")?.open, false, "the history starts closed");
  assert.ok(screen.getByText(/2 of 3 runs/), "the summary says how many runs are older");

  const rows = history.querySelectorAll("tbody tr");
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.getAttribute("aria-current"), "true", "the open run is marked");
  assert.match(rows[0]?.textContent ?? "", /open/);
  assert.equal(rows[1]?.getAttribute("aria-current"), null);

  const openOlder = rows[1]?.querySelector("button");
  assert.ok(openOlder, "an older run offers to open it");
  fireEvent.click(openOlder);
  await waitFor(() => screen.getByText("42 confirmed · 3 possible · 5 unmatched"));
  assert.equal(history.querySelectorAll("tbody tr")[1]?.getAttribute("aria-current"), "true");

  fireEvent.click(screen.getByText("Show 20 more"));
  await waitFor(() => assert.equal(history.querySelectorAll("tbody tr").length, 3));
  assert.ok(
    stub.calls.some((call) => call.url === "/api/library/scans?limit=40"),
    "the older page is asked for, not assumed",
  );
  assert.ok(screen.getByText(/^Scan history · 3 runs, newest first$/));
});

test("a scan fills a preview, a dry run is shown, and an apply reloads the library", async () => {
  let adopted = 0;
  const posts: unknown[] = [];
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    if (call.url === "/api/library/scan") {
      posts.push(call.body);
      return json({ scan: scanView("running") }, 202);
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      return json(detail());
    }
    if (call.url === "/api/library/adopt") {
      const body = call.body as { dryRun: boolean };
      posts.push(call.body);
      return json({
        scanId: "scan-1",
        dryRun: body.dryRun,
        items: [
          {
            itemId: 7,
            path: ITEM.path,
            mediaType: "music",
            action: body.dryRun ? "would-adopt" : "adopted",
            entry: null,
            proposed: {
              subjectKind: "release",
              subjectId: "mbid-release",
              subjectName: "Album",
              quality: ITEM.facts.quality,
            },
            code: null,
            message: null,
          },
        ],
        counts: {
          adopted: body.dryRun ? 0 : 1,
          wouldAdopt: body.dryRun ? 1 : 0,
          alreadyOwned: 0,
          refused: 0,
        },
      });
    }
    return json({ error: { message: `unexpected ${call.method} ${call.url}` } }, 500);
  });

  render(<LibraryScanPanel onAdopted={() => { adopted += 1; }} />);

  await waitFor(() => screen.getByRole("button", { name: "Scan and import" }));
  fireEvent.click(screen.getByRole("button", { name: "Scan and import" }));

  await waitFor(() => assert.ok(screen.getAllByText("Album").length > 0));
  assert.equal(posts.length, 1);

  fireEvent.click(screen.getByLabelText(`select ${ITEM.path}`));
  fireEvent.click(screen.getByRole("button", { name: "Preview re-import" }));

  await waitFor(() => screen.getByRole("button", { name: "Import 1 files" }));
  const preview = posts.at(-1) as { dryRun: boolean; items: number[] };
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.items, [7]);

  fireEvent.click(screen.getByRole("button", { name: "Import 1 files" }));
  await waitFor(() => assert.equal(adopted, 1));
  const applied = posts.at(-1) as { dryRun: boolean };
  assert.equal(applied.dryRun, false);
});

test("a preview with a possible row says it is adoptable only when ticked", async () => {
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    if (call.url === "/api/library/scan") {
      return json({ scan: scanView("running") }, 202);
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      const body = {
        scan: {
          ...scanView("done"),
          counts: {
            total: 1,
            byConfidence: { confirmed: 0, possible: 1, unmatched: 0 },
            byAction: { adopt: 1, none: 0 },
            byMediaType: { music: 1, movie: 0, tv: 0 },
          },
        },
        items: [{ ...ITEM, confidence: "possible", rung: 3, subject: { kind: "release", id: "folder:album", name: "Album" } }],
        page: { limit: 100, offset: 0, returned: 1 },
      };
      const confidence = new URL(call.url, "http://ui.test").searchParams.get("confidence");
      const items = body.items.filter((item) => item.confidence === confidence);
      return json({ ...body, items, page: { ...body.page, returned: items.length } });
    }
    return json({}, 500);
  });

  render(<LibraryScanPanel onAdopted={() => undefined} />);
  await waitFor(() => screen.getByRole("button", { name: "Scan and import" }));
  fireEvent.click(screen.getByRole("button", { name: "Scan and import" }));
  assert.ok(await screen.findByRole("checkbox", { name: "Select Album (1 file)" }));
  assert.ok(screen.getByLabelText(`select ${ITEM.path}`));
});

test("organise preview, apply and undo share one selected set", async () => {
  const posts: { url: string; body: any }[] = [];
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    if (call.url === "/api/library/scan") {
      return json({ scan: scanView("running") }, 202);
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      return json(detail());
    }
    if (call.url === "/api/library/organise") {
      posts.push({ url: call.url, body: call.body });
      const body = call.body as { dryRun: boolean };
      return json({
        scanId: "scan-1",
        dryRun: body.dryRun,
        steps: [
          {
            itemId: 7,
            kind: "move",
            from: ITEM.path,
            to: "/music/Artist/Album/01 One.flac",
            template: "{albumartist}/{release}/{track:02} {title}.{ext}",
            reason: "move to the template path",
            outcome: body.dryRun ? "planned" : "moved",
            mechanism: body.dryRun ? null : "link",
          },
        ],
        refusals: [],
        bulk: null,
        runId: body.dryRun ? null : "run-1",
        counts: { moves: 1, holds: 0, skipped: 0, refused: 0 },
        templates: ["{albumartist}/{release}/{track:02} {title}.{ext}"],
      });
    }
    if (call.url === "/api/library/organise/run-1/undo") {
      posts.push({ url: call.url, body: call.body });
      const body = call.body as { dryRun: boolean };
      return json({
        runId: "run-1",
        dryRun: body.dryRun,
        steps: [
          {
            moveId: 5,
            from: "/music/Artist/Album/01 One.flac",
            to: ITEM.path,
            reason: "reverse the organised move",
            outcome: body.dryRun ? "planned" : "undone",
          },
        ],
        refusals: [],
        counts: { undone: body.dryRun ? 0 : 1, refused: 0 },
      });
    }
    return json({ error: { message: `unexpected ${call.method} ${call.url}` } }, 500);
  });

  render(<LibraryScanPanel onAdopted={() => undefined} />);
  await waitFor(() => screen.getByRole("button", { name: "Scan and import" }));
  fireEvent.click(screen.getByRole("button", { name: "Scan and import" }));
  await waitFor(() => assert.ok(screen.getAllByText("Album").length > 0));
  fireEvent.click(screen.getByLabelText(`select ${ITEM.path}`));

  fireEvent.click(screen.getByRole("button", { name: "Preview organise" }));
  await waitFor(() => screen.getByRole("button", { name: "Organise 1 files" }));
  fireEvent.click(screen.getByRole("button", { name: "Organise 1 files" }));
  await waitFor(() => screen.getByRole("button", { name: "Preview undo" }));
  fireEvent.click(screen.getByRole("button", { name: "Preview undo" }));
  await waitFor(() => screen.getByRole("button", { name: "Undo 1 moves" }));
  assert.ok(screen.getByText("1 planned · 0 refused"));
  fireEvent.click(screen.getByRole("button", { name: "Undo 1 moves" }));
  await waitFor(() => screen.getByText("1 undone · 0 refused"));

  assert.deepEqual(
    posts.map((post) => [post.url, post.body.dryRun]),
    [
      ["/api/library/organise", true],
      ["/api/library/organise", false],
      ["/api/library/organise/run-1/undo", true],
      ["/api/library/organise/run-1/undo", false],
    ],
  );
});

test("tag repair previews, then applies with confirm and shows the backup", async () => {
  const posts: { dryRun: boolean; confirm?: boolean }[] = [];
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    if (call.url === "/api/library/scan") {
      return json({ scan: scanView("running") }, 202);
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      return json(detail());
    }
    if (call.url === "/api/library/tag-repair") {
      const body = call.body as { dryRun: boolean; confirm?: boolean };
      posts.push(body);
      return json({
        runId: "repair-1",
        scanId: "scan-1",
        dryRun: body.dryRun,
        writeTags: true,
        items: [
          {
            itemId: 7,
            path: ITEM.path,
            format: "flac",
            action: "write",
            outcome: body.dryRun ? "planned" : "written",
            changes: [{ field: "TITLE", before: null, after: "One" }],
            backupPath: body.dryRun ? null : "/music/.held/tag-repair/Artist/Album/01 - One.flac.3",
            code: null,
            message: null,
          },
        ],
        counts: {
          planned: body.dryRun ? 1 : 0,
          written: body.dryRun ? 0 : 1,
          skipped: 0,
          refused: 0,
          failed: 0,
        },
      });
    }
    return json({ error: { message: `unexpected ${call.method} ${call.url}` } }, 500);
  });

  render(<LibraryScanPanel onAdopted={() => undefined} />);
  await waitFor(() => screen.getByRole("button", { name: "Scan and import" }));
  fireEvent.click(screen.getByRole("button", { name: "Scan and import" }));
  await waitFor(() => assert.ok(screen.getAllByText("Album").length > 0));
  fireEvent.click(screen.getByLabelText(`select ${ITEM.path}`));

  fireEvent.click(screen.getByRole("button", { name: "Preview tag repair" }));
  await waitFor(() => screen.getByRole("button", { name: "Rewrite 1 files" }));
  assert.match(screen.getByText(/TITLE:/).textContent ?? "", /\(absent\).*One/);

  fireEvent.click(screen.getByRole("button", { name: "Rewrite 1 files" }));
  await waitFor(() => screen.getByText(/\.held\/tag-repair/));

  assert.deepEqual(posts, [
    { scanId: "scan-1", items: [7], dryRun: true },
    { scanId: "scan-1", items: [7], dryRun: false, confirm: true },
  ]);
});

// One album, two tracks: the grouped preview is about titles, not files.
const ITEM_TWO = {
  ...ITEM,
  id: 8,
  path: "/music/Artist/Album/02 - Two.flac",
  rung: 2,
};

const UNMATCHED = {
  ...ITEM,
  id: 11,
  path: "/music/Unknown/loose.flac",
  confidence: "unmatched",
  subject: null,
  action: "none",
  rung: null,
};

const CONFIRMED_WITHOUT_SUBJECT = {
  ...ITEM,
  id: 12,
  path: "/music/Unknown/confirmed-but-loose.flac",
  subject: null,
};

function scanWith(items: readonly Record<string, unknown>[]) {
  const byConfidence = { confirmed: 0, possible: 0, unmatched: 0 };
  const byMediaType = { music: 0, movie: 0, tv: 0 };
  for (const item of items) {
    byConfidence[item.confidence as "confirmed" | "possible" | "unmatched"] += 1;
    byMediaType[item.mediaType as "music" | "movie" | "tv"] += 1;
  }
  return {
    scan: {
      ...scanView("done"),
      counts: {
        total: items.length,
        byConfidence,
        byAction: {
          adopt: byConfidence.confirmed + byConfidence.possible,
          none: byConfidence.unmatched,
        },
        byMediaType,
      },
    },
    items,
    page: { limit: 200, offset: 0, returned: items.length },
  };
}

function scanRoute(detail: () => { scan: unknown; items: { confidence: string }[]; page: { limit: number; offset: number; returned: number } }, adopt?: (body: unknown) => Response): (call: { url: string; method: string; body: unknown }) => Response {
  return (call) => {
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    if (call.url === "/api/library/scan") {
      return json({ scan: scanView("running") }, 202);
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      const body = detail();
      const confidence = new URL(call.url, "http://ui.test").searchParams.get("confidence");
      const items =
        confidence === null
          ? body.items
          : body.items.filter((item) => item.confidence === confidence);
      return json({ ...body, items, page: { ...body.page, returned: items.length } });
    }
    if (call.url === "/api/library/adopt" && adopt !== undefined) {
      return adopt(call.body);
    }
    return json({ error: { message: `unexpected ${call.method} ${call.url}` } }, 500);
  };
}

async function startScan(): Promise<void> {
  await waitFor(() => screen.getByRole("button", { name: "Scan and import" }));
  fireEvent.click(screen.getByRole("button", { name: "Scan and import" }));
}

test("two tracks in one album become one title group card", async () => {
  stub = installFetch(scanRoute(() => scanWith([ITEM, ITEM_TWO])));

  const { container } = render(<LibraryScanPanel onAdopted={() => undefined} />);
  await startScan();

  await waitFor(() => assert.equal(container.querySelectorAll(".scan-group").length, 1));
  const card = container.querySelector<HTMLElement>(".scan-group");
  assert.ok(card);
  assert.match(card.textContent ?? "", /Album/);
  assert.match(card.textContent ?? "", /Music/);
  assert.match(card.textContent ?? "", /confirmed/);
  assert.match(card.textContent ?? "", /2 files/);
  assert.match(card.textContent ?? "", /2 KB/);
  assert.match(card.textContent ?? "", /rungs 1–2/);
  assert.equal(
    (card.textContent?.match(/Lossless 16-bit/g) ?? []).length,
    1,
    "a label shared by both tracks is shown once",
  );
  assertNoForbiddenText();
});

test("selecting a group card selects every item in the group", async () => {
  const posts: { dryRun: boolean; items: number[] }[] = [];
  stub = installFetch(scanRoute(
    () => scanWith([ITEM, ITEM_TWO]),
    (body) => {
      const request = body as { dryRun: boolean; items: number[] };
      posts.push(request);
      return json({
        scanId: "scan-1",
        dryRun: request.dryRun,
        items: [],
        counts: { adopted: 0, wouldAdopt: 2, alreadyOwned: 0, refused: 0 },
      });
    },
  ));

  render(<LibraryScanPanel onAdopted={() => undefined} />);
  await startScan();

  const group = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Select Album (2 files)" });
  assert.equal(group.checked, false);
  fireEvent.click(group);

  await waitFor(() => screen.getByText("2 selected"));
  assert.equal(group.checked, true);

  fireEvent.click(screen.getByRole("button", { name: "Preview re-import" }));
  await waitFor(() => assert.equal(posts.length, 1));
  assert.equal(posts[0]?.dryRun, true);
  assert.deepEqual(posts[0]?.items, [7, 8]);
});

test("a possible group is adoptable only after its title is ticked", async () => {
  stub = installFetch(scanRoute(() => scanWith([
    { ...ITEM, confidence: "possible", rung: 3, subject: { kind: "release", id: "folder:album", name: "Album" } },
  ])));

  render(<LibraryScanPanel onAdopted={() => undefined} />);
  await startScan();

  const group = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Select Album (1 file)" });
  assert.equal(group.checked, false);
  assert.equal(
    screen.queryByRole("button", { name: "Preview re-import" }),
    null,
    "an unticked possible title offers no adoption action",
  );

  fireEvent.click(group);
  await waitFor(() => screen.getByText("1 selected"));
  assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Preview re-import" }).disabled, false);
});

test("items without a subject are listed for attention, not turned into selectable cards", async () => {
  stub = installFetch(scanRoute(() => scanWith([
    ITEM,
    UNMATCHED,
    CONFIRMED_WITHOUT_SUBJECT,
  ])));

  const { container } = render(<LibraryScanPanel onAdopted={() => undefined} />);
  await startScan();

  // Unmatched rows are evidence: their own section, never a tick target.
  fireEvent.click(await screen.findByRole("button", { name: "Unmatched (1)" }));
  assert.ok(await screen.findByText(UNMATCHED.path));
  assert.equal(screen.queryByLabelText(`select ${UNMATCHED.path}`), null);

  // A matched row without a subject stays where the run counted it, and it
  // cannot become a card or a tick target either.
  fireEvent.click(screen.getByRole("button", { name: "Confirmed (2)" }));
  await waitFor(() =>
    assert.equal(container.querySelectorAll(".scan-group").length, 1, "only the titled item gets a card"),
  );
  assert.match(container.querySelector(".scan-group")?.textContent ?? "", /Album/);
  assert.match(document.body.textContent ?? "", /confirmed-but-loose\.flac/);
  assert.equal(screen.queryByLabelText(`select ${CONFIRMED_WITHOUT_SUBJECT.path}`), null);
  assert.equal(container.querySelectorAll(".scan-group-check input").length, 1);
});

test("a section loads its own confidence page, caps the cards and asks for more", async () => {
  const items = Array.from({ length: 130 }, (_, index) => ({
    ...ITEM,
    id: 500 + index,
    path: `/movies/Library/${String(index).padStart(3, "0")}.mkv`,
    mediaType: "movie",
    subject: { kind: "movie", id: `tmdb:${index}`, name: `Film ${index}` },
  }));
  const run = {
    ...scanView("done"),
    counts: {
      total: 130,
      byConfidence: { confirmed: 130, possible: 0, unmatched: 0 },
      byAction: { adopt: 130, none: 0 },
      byMediaType: { music: 0, movie: 130, tv: 0 },
    },
  };
  const pages: string[] = [];
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [run], page: { limit: 20, offset: 0, returned: 1, total: 1 } });
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      const url = new URL(call.url, "http://ui.test");
      const limit = Number(url.searchParams.get("limit"));
      const offset = Number(url.searchParams.get("offset"));
      const slice = items.slice(offset, offset + limit);
      pages.push(`${url.searchParams.get("confidence")} ${offset} ${limit}`);
      return json({ scan: run, items: slice, page: { limit, offset, returned: slice.length } });
    }
    return json({}, 500);
  });

  const { container } = render(<LibraryScanPanel onAdopted={() => undefined} />);

  // Only the section that opens is fetched, and its count is the run's, not
  // the page's.
  await waitFor(() => assert.equal(container.querySelectorAll(".scan-group").length, 24));
  assert.ok(pages.includes("confirmed 0 100"), "the confirmed section is read first");
  assert.equal(pages.some((page) => page.startsWith("unmatched")), false);
  assert.ok(screen.getByText(/showing 100 of 130 files/));

  // A title card cap comes with a file page button, not instead of it.
  assert.ok(screen.getByRole("button", { name: "Show 24 more titles" }));
  fireEvent.click(screen.getByRole("button", { name: "Load 100 more files" }));
  await waitFor(() => assert.ok(pages.includes("confirmed 100 100")));
  await waitFor(() => assert.ok(screen.getByText(/showing 130 of 130 files/)));
  assert.equal(container.querySelectorAll(".scan-group").length, 24, "the card cap still holds");

  fireEvent.click(screen.getByRole("button", { name: "Show 24 more titles" }));
  assert.equal(container.querySelectorAll(".scan-group").length, 48);
});

test("the Lidarr import source is edited on Scan & import and never mentions a database path", async () => {
  let patched: unknown = null;
  stub = installFetch((call) => {
    if (call.url === "/api/settings" && call.method === "GET") {
      return json(settingsBody(LIDARR_ROWS));
    }
    if (call.url === "/api/settings" && call.method === "PATCH") {
      patched = call.body;
      return json({ changed: ["library.lidarr_url", "library.lidarr_api_key"], settings: LIDARR_ROWS });
    }
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    return json({}, 500);
  });

  render(<LibraryScanPanel onAdopted={() => undefined} />);

  assert.ok(await screen.findByText("Import from Lidarr (optional)"));
  const address = (await screen.findByLabelText<HTMLInputElement>("Lidarr address"));
  assert.equal(address.value, "http://lidarr.lan:8686");
  assert.ok(screen.getByText("Configured"), "a stored write-only key is reported as configured");
  const key = screen.getByLabelText<HTMLInputElement>("Lidarr API key");
  assert.equal(key.value, "");
  assert.equal(screen.queryByLabelText(/database|db path/i), null);
  assert.doesNotMatch(document.body.textContent ?? "", /lidarr\.db|db_path/i);

  fireEvent.change(address, { target: { value: "http://lidarr:8686" } });
  fireEvent.change(key, { target: { value: "new-lidarr-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Lidarr import" }));

  await waitFor(() => assert.ok(patched !== null));
  assert.deepEqual((patched as { updates: unknown }).updates, [
    { key: "library.lidarr_url", value: "http://lidarr:8686", note: "set from Scan & import" },
    { key: "library.lidarr_api_key", value: "new-lidarr-key", note: "set from Scan & import" },
  ]);
  assert.ok(await screen.findByText("Saved 2 Lidarr import settings."));
  assertNoForbiddenText();
});

test("removing the saved Lidarr key is explicit, not inferred from a blank field", async () => {
  const patches: unknown[] = [];
  stub = installFetch((call) => {
    if (call.url === "/api/settings" && call.method === "GET") {
      return json(settingsBody(LIDARR_ROWS));
    }
    if (call.url === "/api/settings" && call.method === "PATCH") {
      patches.push(call.body);
      return json({ changed: ["library.lidarr_api_key"], settings: LIDARR_ROWS });
    }
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    return json({}, 500);
  });

  render(<LibraryScanPanel onAdopted={() => undefined} />);

  fireEvent.click(await screen.findByRole("button", { name: "Remove saved key" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove key" }));
  await waitFor(() => assert.equal(patches.length, 1));
  assert.deepEqual(patches[0], {
    updates: [{ key: "library.lidarr_api_key", value: "", note: "set from Scan & import" }],
  });
  assert.ok(await screen.findByText("Removed the saved Lidarr API key."));
});

test("clicking a group card expands and collapses its files", async () => {
  stub = installFetch(scanRoute(() => scanWith([ITEM, ITEM_TWO])));

  const { container } = render(<LibraryScanPanel onAdopted={() => undefined} />);
  await startScan();
  await waitFor(() => assert.equal(container.querySelectorAll(".scan-group").length, 1));

  assert.equal(screen.queryByRole("region", { name: "Album files" }), null);
  const open = container.querySelector<HTMLButtonElement>(".scan-group-open");
  assert.ok(open);
  fireEvent.click(open);

  const panel = await screen.findByRole("region", { name: "Album files" });
  assert.match(panel.textContent ?? "", /01 - One\.flac/);
  assert.match(panel.textContent ?? "", /02 - Two\.flac/);
  assert.equal(open.getAttribute("aria-expanded"), "true");

  fireEvent.click(open);
  await waitFor(() => assert.equal(screen.queryByRole("region", { name: "Album files" }), null));
  assert.equal(open.getAttribute("aria-expanded"), "false");
});

test("a read-only organise refusal shows the mount guidance", async () => {
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/library/scans?limit=")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    if (call.url === "/api/library/scan") {
      return json({ scan: scanView("running") }, 202);
    }
    if (call.url.startsWith("/api/library/scans/scan-1")) {
      return json(detail());
    }
    if (call.url === "/api/library/organise") {
      return json({
        scanId: "scan-1",
        dryRun: true,
        steps: [],
        refusals: [
          {
            itemId: null,
            path: "/music",
            code: "library-read-only",
            message: "the library is read-only. Scan and preview work; organise and tag repair will refuse without write access.",
          },
        ],
        bulk: null,
        runId: null,
        counts: { moves: 0, holds: 0, skipped: 0, refused: 1 },
        templates: [],
      });
    }
    return json({ error: { message: `unexpected ${call.method} ${call.url}` } }, 500);
  });

  render(<LibraryScanPanel onAdopted={() => undefined} />);
  await waitFor(() => screen.getByRole("button", { name: "Scan and import" }));
  fireEvent.click(screen.getByRole("button", { name: "Scan and import" }));
  await waitFor(() => assert.ok(screen.getAllByText("Album").length > 0));
  fireEvent.click(screen.getByLabelText(`select ${ITEM.path}`));
  fireEvent.click(screen.getByRole("button", { name: "Preview organise" }));

  assert.ok(await screen.findByText("The library is mounted read-only."));
  assert.equal(screen.getByRole("link", { name: "Storage" }).getAttribute("href"), "/storage");
  assertNoForbiddenText();
});
