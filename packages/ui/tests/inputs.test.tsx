import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Providers } from "../components/Providers";
import { installFetch, json, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const IMPLEMENTATIONS = {
  implementations: [
    {
      id: "torznab",
      kind: "site",
      label: "Torznab",
      available: true,
      unavailableReason: null,
      settings: [
        { field: "baseUrl", kind: "url", required: true, help: "The API root." },
        {
          field: "port",
          kind: "integer",
          required: true,
          min: 1,
          max: 65535,
          help: "The port the tracker listens on.",
        },
        {
          field: "downloadHosts",
          kind: "text-list",
          required: false,
          help: "Extra bare hosts.",
        },
      ],
      secrets: [],
      defaults: {},
    },
  ],
};

test("a provider field is typed and parsed from its published descriptor", async () => {
  let sent: Record<string, unknown> | null = null;

  stub = installFetch((call) => {
    if (call.url === "/api/providers/implementations") return json(IMPLEMENTATIONS);
    if (call.url === "/api/providers?kind=site" && call.method === "GET") {
      return json({ providers: [] });
    }
    if (call.url === "/api/providers" && call.method === "POST") {
      sent = call.body as Record<string, unknown>;
      return json({ provider: { id: "torznab-1" } });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });

  render(<Providers kind="site" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add site" }));

  const option = await screen.findByRole("option", { name: "Torznab", exact: true });
  assert.ok(option, "the implementation options arrive from the route");
  fireEvent.mouseDown(option);

  const baseUrl = (await screen.findByLabelText<HTMLInputElement>("Torznab address"));
  const port = screen.getByLabelText<HTMLInputElement>(/^Port/);
  const hosts = screen.getByLabelText<HTMLInputElement>(/^Download hosts/);
  assert.equal(baseUrl.type, "text", "the host is one box beside its scheme and port");
  assert.equal(
    (screen.getByLabelText<HTMLSelectElement>("Torznab address scheme")).value,
    "http",
    "a url field offers the scheme as a choice",
  );
  assert.equal(port.type, "number", "an integer field is a number input");
  assert.equal(port.min, "1", "the descriptor's minimum is passed through");
  assert.equal(port.max, "65535", "the descriptor's maximum is passed through");
  assert.equal(hosts.type, "text", "a text-list starts as one comma-separated field");

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Tracker" } });
  fireEvent.change(baseUrl, { target: { value: "http://tracker.example/" } });
  fireEvent.change(port, { target: { value: "8080" } });
  fireEvent.change(hosts, { target: { value: "a.example, b.example" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));

  await waitFor(() => assert.ok(sent !== null));
  const body = sent as Record<string, unknown>;
  assert.deepEqual(body.settings, {
    port: 8080,
    downloadHosts: ["a.example", "b.example"],
    baseUrl: "http://tracker.example/",
  });
  assert.equal(typeof (body.settings as Record<string, unknown>).port, "number");
});
