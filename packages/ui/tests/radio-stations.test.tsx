import "./dom";

import React, { useState } from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RadioStationsPanel } from "../components/settings/RadioStationsPanel";
import { suggestRadioLocale } from "../lib/radio";
import { installFetch, json, type FetchCall, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const SOURCES = [
  {
    id: "sr",
    label: "Sveriges Radio",
    countries: ["SE"],
    catalogue: true,
    evidence: true,
  },
  {
    id: "radio-browser",
    label: "Radio Browser",
    countries: [],
    catalogue: true,
    evidence: false,
  },
];

const SR_P3 = {
  ref: "sr:164",
  source: "sr",
  id: "164",
  name: "P3",
  country: "SE",
  language: "sv",
  type: "Rikskanal",
  tags: [],
  homepage: "https://example.test/p3",
};

const SR_P1 = {
  ref: "sr:132",
  source: "sr",
  id: "132",
  name: "P1",
  country: "SE",
  language: "sv",
  type: "Rikskanal",
  tags: [],
  homepage: "",
};

const SR_DIN_GATA = {
  ref: "sr:2576",
  source: "sr",
  id: "2576",
  name: "P3 Din gata",
  country: "SE",
  language: "sv",
  type: "Fler kanaler",
  tags: [],
  homepage: "",
};

const RB_STATION = {
  ref: "radio-browser:abc-def",
  source: "radio-browser",
  id: "abc-def",
  name: "Global FM",
  country: "SE",
  language: "sv",
  type: "MP3 128 kbps",
  tags: ["rock"],
  homepage: "",
};

function handler(call: FetchCall): Response | null {
  const url = new URL(call.url, "http://localhost");
  if (call.method !== "GET") return null;
  if (url.pathname === "/api/radio/sources") return json({ sources: SOURCES });
  if (url.pathname === "/api/radio/resolve") {
    const refs = (url.searchParams.get("refs") ?? "").split(",").filter(Boolean);
    const stations = [SR_P3, SR_P1, SR_DIN_GATA, RB_STATION].filter((station) =>
      refs.includes(station.ref),
    );
    return json({ stations, failures: [] });
  }
  if (url.pathname === "/api/radio/stations") {
    const source = url.searchParams.get("source");
    if (source === "sr") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const stations =
        q.length === 0
          ? [SR_P3, SR_P1]
          : [SR_P3, SR_P1, SR_DIN_GATA].filter((station) =>
              station.name.toLowerCase().includes(q),
            );
      return json({ source, stations });
    }
    if (source === "radio-browser") return json({ source, stations: [RB_STATION] });
  }
  return null;
}

function stationCalls(): FetchCall[] {
  return stub?.calls.filter((call) => call.url.startsWith("/api/radio/stations")) ?? [];
}

function queryCalls(): FetchCall[] {
  return stationCalls().filter((call) =>
    new URL(call.url, "http://localhost").searchParams.has("q"),
  );
}

const LOCALE = {
  country: "SE",
  language: "sv",
  countryOrigin: "radio" as const,
  languageOrigin: "discover" as const,
};

test("radio locale prefers radio settings, then Discover for country and the browser for language", () => {
  const browser = { region: "SE", language: "sv-SE" };
  assert.deepEqual(
    suggestRadioLocale(
      { radioCountry: "", radioLanguage: "", discoverRegion: "" },
      browser,
    ),
    { country: "SE", language: "sv", countryOrigin: "browser", languageOrigin: "browser" },
  );
  assert.deepEqual(
    suggestRadioLocale(
      {
        radioCountry: "",
        radioLanguage: "",
        discoverRegion: "NO",
      },
      browser,
    ),
    {
      country: "NO",
      language: "sv",
      countryOrigin: "discover",
      languageOrigin: "browser",
    },
    "a localized media title language does not change the station language suggestion",
  );
  assert.deepEqual(
    suggestRadioLocale(
      {
        radioCountry: "DK",
        radioLanguage: "da",
        discoverRegion: "NO",
      },
      browser,
    ),
    { country: "DK", language: "da", countryOrigin: "radio", languageOrigin: "radio" },
  );
});

test("adds evidence-backed stations and keeps labels in sync", async () => {
  const changes: [string[], Record<string, string>][] = [];
  function Harness() {
    const [stations, setStations] = useState<string[]>(["sr:164"]);
    const [labels, setLabels] = useState<Record<string, string>>({ "sr:164": "P3" });
    return (
      <RadioStationsPanel
        stations={stations}
        labels={labels}
        locale={LOCALE}
        onChange={(nextStations, nextLabels) => {
          changes.push([nextStations, nextLabels]);
          setStations(nextStations);
          setLabels(nextLabels);
        }}
      />
    );
  }

  stub = installFetch((call) => {
    const response = handler(call);
    if (response === null) throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    return response;
  });

  render(<Harness />);
  await screen.findByRole("list", { name: "Selected radio stations" });
  assert.ok(screen.getByRole("button", { name: "Remove P3" }));
  await screen.findByRole("list", { name: "Station directory results" });
  await screen.findByText("P1");

  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    assert.deepEqual(changes.at(-1), [
      ["sr:164", "sr:132"],
      { "sr:164": "P3", "sr:132": "P1" },
    ]),
  );
  assert.equal(
    stub.calls.filter((call) => call.url.startsWith("/api/radio/stations")).length >= 1,
    true,
    "the station directory is queried from the server",
  );
  assert.match(
    stub.calls.find((call) => call.url.startsWith("/api/radio/stations"))?.url ?? "",
    /source=sr&country=SE&language=sv/,
  );
});

test("a non-covering locale defaults to an evidence source and name search ignores the locale", async () => {
  const changes: [string[], Record<string, string>][] = [];
  stub = installFetch((call) => {
    const response = handler(call);
    if (response === null) throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    return response;
  });

  render(
    <RadioStationsPanel
      stations={[]}
      labels={{}}
      locale={{
        country: "US",
        language: "en",
        countryOrigin: "browser",
        languageOrigin: "discover",
      }}
      onChange={(nextStations, nextLabels) => changes.push([nextStations, nextLabels])}
    />,
  );

  await screen.findByRole("list", { name: "Station directory results" });
  const initial = stationCalls()[0];
  assert.ok(initial);
  const initialUrl = new URL(initial.url, "http://localhost");
  assert.equal(initialUrl.searchParams.get("source"), "sr");
  assert.equal(initialUrl.searchParams.get("country"), null, "US is not an SR filter");
  assert.equal(initialUrl.searchParams.get("language"), null);
  assert.ok(screen.getByText(/does not cover US/));

  fireEvent.change(screen.getByLabelText("Search stations"), {
    target: { value: "din gata" },
  });
  await screen.findByText("P3 Din gata");
  const searchCall = queryCalls().at(-1);
  assert.ok(searchCall);
  const searchUrl = new URL(searchCall.url, "http://localhost");
  assert.equal(searchUrl.searchParams.get("q"), "din gata");
  assert.equal(searchUrl.searchParams.get("country"), null);
  assert.equal(searchUrl.searchParams.get("language"), null);

  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  assert.deepEqual(changes.at(-1), [
    ["sr:2576"],
    { "sr:2576": "P3 Din gata" },
  ]);
});

test("station name search waits until typing settles before querying", async () => {
  stub = installFetch((call) => {
    const response = handler(call);
    if (response === null) throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    return response;
  });

  render(
    <RadioStationsPanel
      stations={[]}
      labels={{}}
      locale={LOCALE}
      onChange={() => {}}
    />,
  );

  await screen.findByRole("list", { name: "Station directory results" });
  assert.equal(queryCalls().length, 0);
  const input = screen.getByLabelText("Search stations");
  fireEvent.change(input, { target: { value: "d" } });
  fireEvent.change(input, { target: { value: "di" } });
  fireEvent.change(input, { target: { value: "din" } });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(queryCalls().length, 0, "typing must not query on every keystroke");

  await waitFor(() => {
    const last = stationCalls().at(-1);
    assert.ok(last);
    assert.equal(new URL(last.url, "http://localhost").searchParams.get("q"), "din");
  });
  assert.equal(queryCalls().length, 1);
});

test("directory-only stations are visible but cannot be added, and the last station can be removed", async () => {
  const changes: [string[], Record<string, string>][] = [];
  stub = installFetch((call) => {
    const response = handler(call);
    if (response === null) throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    return response;
  });

  render(
    <RadioStationsPanel
      stations={["sr:164"]}
      labels={{ "sr:164": "P3" }}
      locale={LOCALE}
      onChange={(nextStations, nextLabels) => changes.push([nextStations, nextLabels])}
    />,
  );

  await screen.findByRole("list", { name: "Selected radio stations" });
  fireEvent.change(screen.getByLabelText("Station directory"), {
    target: { value: "radio-browser" },
  });
  await screen.findByText(/station directory without play history/);
  await screen.findByText("Global FM");
  const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add" });
  assert.equal(add.disabled, true, "directory-only stations cannot be selected yet");

  fireEvent.click(screen.getByRole("button", { name: "Remove P3" }));
  assert.deepEqual(changes.at(-1), [[], {}]);
});
