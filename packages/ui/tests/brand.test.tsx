import "./dom";

import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { cleanup, render } from "@testing-library/react";
import { BrandLockup, BrandMark } from "../components/Brand";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const paint = (markup: string): string[] =>
  [...markup.matchAll(/ d="([^"]+)"/g)].map((match) => match[1] ?? "");

/**
 * The mark exists three times: the React component, the SVG favicon and the
 * pinned-tab mask. They are one drawing, and the only way a favicon goes stale
 * is someone editing one of them.
 */
test("the component, the favicon and the pinned tab draw the same mark", () => {
  const { container } = render(<BrandMark />);
  const rendered = [...container.querySelectorAll("path")].map(
    (path) => path.getAttribute("d") ?? "",
  );

  assert.equal(rendered.length, 3);
  assert.deepEqual(paint(read("../app/icon.svg")), rendered);
  assert.deepEqual(paint(read("../public/safari-pinned-tab.svg")), rendered);
  cleanup();
});

test("the lockup leads home only when it is given somewhere to go", () => {
  const unlinked = render(<BrandLockup />);
  assert.equal(unlinked.container.querySelector("a"), null);
  cleanup();

  const linked = render(<BrandLockup href="/" />);
  const link = linked.container.querySelector("a.brand");
  assert.equal(link?.getAttribute("href"), "/");
  assert.equal(link?.getAttribute("aria-label"), "freebootarr home");
  cleanup();
});

test("the lockup is the lowercase wordmark over the tagline", () => {
  const { container } = render(<BrandLockup />);

  assert.equal(container.querySelector(".brand-name")?.textContent, "freebootarr");
  assert.equal(container.querySelector(".brand-sub")?.textContent, "find. fetch. file.");
  assert.ok(container.querySelector("svg.brand-mark"));
  cleanup();
});
