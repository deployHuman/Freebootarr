import "./dom";

import { test, after } from "node:test";
import assert from "node:assert/strict";

import { render, screen } from "@testing-library/react";
import { Shell } from "../components/Shell";

import React from "react";

test("spike: shell renders", () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        schema: 3,
        decisions: { total: 0 },
        events: { total: 0 },
        features: { ready: 1, planned: 2 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));

  render(
    <Shell title="Spike">
      <p>body</p>
    </Shell>,
  );

  assert.match(document.body.textContent ?? "", /Spike/);
  assert.ok(screen.getByText("body"));
});

after(() => {
  document.body.innerHTML = "";
});
