import "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { TitleDetailLayout } from "../components/title/TitleDetailLayout";

afterEach(cleanup);

const LONG_OVERVIEW = "A long synopsis that would previously earn a Show more button from length alone. ".repeat(8);

function withParagraphHeights<T>(
  scrollHeight: number,
  clientHeight: number,
  run: () => T,
): T {
  const prototype = Object.getPrototypeOf(document.createElement("p")) as HTMLElement;
  const scrollDescriptor = Object.getOwnPropertyDescriptor(prototype, "scrollHeight");
  const clientDescriptor = Object.getOwnPropertyDescriptor(prototype, "clientHeight");
  Object.defineProperty(prototype, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(prototype, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  });
  try {
    return run();
  } finally {
    if (scrollDescriptor === undefined) {
      delete (prototype as { scrollHeight?: unknown }).scrollHeight;
    } else {
      Object.defineProperty(prototype, "scrollHeight", scrollDescriptor);
    }
    if (clientDescriptor === undefined) {
      delete (prototype as { clientHeight?: unknown }).clientHeight;
    } else {
      Object.defineProperty(prototype, "clientHeight", clientDescriptor);
    }
  }
}

function renderTitle(overview: string) {
  return render(
    <TitleDetailLayout
      media="tv"
      title="The Simpsons"
      overview={overview}
      posterUrl={null}
      onBack={() => {}}
      backLabel="Back to Library"
    />,
  );
}

test("a long synopsis that fits without clipping has no Show more button", () => {
  withParagraphHeights(80, 80, () => {
    renderTitle(LONG_OVERVIEW);
    assert.equal(screen.queryByRole("button", { name: "Show more" }), null);
  });
});

test("a clipped synopsis offers Show more and toggles to Show less", () => {
  withParagraphHeights(200, 80, () => {
    renderTitle(LONG_OVERVIEW);
    const toggle = screen.getByRole("button", { name: "Show more" });
    fireEvent.click(toggle);
    assert.ok(screen.getByRole("button", { name: "Show less" }));
    assert.ok(screen.getByText(LONG_OVERVIEW.trim()));
  });
});
