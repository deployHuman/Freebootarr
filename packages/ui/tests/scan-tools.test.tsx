import "./dom";

import React from "react";

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, render, screen } from "@testing-library/react";
import {
  FindingsTable,
  mergeAnswers,
  mergeCandidates,
  type ScanCandidate,
} from "../components/scan";

afterEach(() => {
  cleanup();
});

function candidate(overrides: Partial<ScanCandidate> = {}): ScanCandidate {
  return {
    host: "192.168.1.50",
    port: 8096,
    app: "jellyfin",
    label: "Jellyfin",
    kind: "media-server",
    evidence: [{ app: "jellyfin", seen: "GET /System/Info answered" }],
    confidence: "confirmed",
    ...overrides,
  };
}

test("a finding that arrives twice is listed once, and the live list stays capped", () => {
  const first = candidate();
  const once = mergeCandidates([], [first]);
  const twice = mergeCandidates(once, [{ ...first }]);
  assert.equal(twice.length, 1, "the same host, port and app is one row");

  const many = Array.from({ length: 60 }, (_, index) =>
    candidate({ host: `10.0.0.${index}`, app: `app-${index}` }),
  );
  const capped = mergeCandidates([], many);
  assert.equal(capped.length, 50, "a long sweep cannot grow the live list without bound");
  assert.equal(capped.at(-1)?.host, "10.0.0.59", "the newest finding is the one kept");
});

test("a bundled icon is used offline, and services without one fall back to their own favicon", () => {
  const compatible = candidate({
    host: "192.168.1.51",
    port: 8989,
    app: "sonarr",
    label: "Sonarr",
    kind: "manager",
    evidence: [{ app: "sonarr", seen: "GET /api/v3/system/status answered" }],
  });
  const unknown = candidate({
    host: "192.168.1.60",
    app: "mystery-downloader",
    label: "Mystery Downloader",
  });
  render(<FindingsTable candidates={[compatible, candidate(), unknown]} />);
  const [bundled, builtIn, live] = [
    ...document.querySelectorAll("img.service-icon"),
  ] as HTMLImageElement[];
  assert.equal(bundled?.getAttribute("src"), "/icons/services/sonarr.svg");
  assert.equal(builtIn?.getAttribute("src"), "http://192.168.1.50:8096/favicon.ico");
  assert.equal(live?.getAttribute("src"), "http://192.168.1.60:8096/favicon.ico");
});

test("the same unnamed port is listed once on the live stream", () => {
  const answer = { host: "192.168.1.1", port: 8080, status: 400 };
  const once = mergeAnswers([], [answer]);
  const twice = mergeAnswers(once, [{ ...answer }, { host: "192.168.1.1", port: 9091 }]);
  assert.equal(twice.length, 2, "one line per host and port");
  assert.deepEqual(twice[0], answer);
});

test("the results table renders without an action column when nothing can act on a hit", () => {
  render(<FindingsTable candidates={[candidate()]} />);
  assert.ok(screen.getByText("Jellyfin"), "the service is listed");
  assert.equal(
    screen.queryByRole("columnheader", { name: "Action" }),
    null,
    "a read-only view advertises no action it cannot offer",
  );
});
