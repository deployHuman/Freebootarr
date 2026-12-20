/**
 * A DOM for the interaction tests.
 *
 * Imported first, before `@testing-library/react`, because React and the
 * testing library read `window`/`document` when they are evaluated. jsdom is
 * the smallest way to get the browser globals the pages need; no test connects
 * to the network, and nothing here touches real timers.
 */
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";

// tsx runs the interaction tests without Next's CSS Modules transform.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "commonjs",
      shortCircuit: true,
      source: `module.exports = new Proxy({}, {
        get: (_, key) => typeof key === "string" && key !== "__esModule" ? key : undefined
      });`,
    };
  },
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
});

const { window } = dom;

// Next's Link schedules its visibility check through requestIdleCallback. A
// no-op keeps the suite deterministic: no timer, no scheduled prefetch.
window.requestIdleCallback = () => 0;
window.cancelIdleCallback = () => {};

// jsdom draws no layout, so it has no scrolling either. A panel that brings
// itself into view on opening calls this; the no-op keeps it callable.
window.Element.prototype.scrollIntoView = () => {};

// The tests must hit the same-origin paths their stubs declare.
delete process.env.NEXT_PUBLIC_API_BASE;

const copied = [
  "window",
  "self",
  "document",
  "navigator",
  "location",
  "history",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "Element",
  "Node",
  "MouseEvent",
  "KeyboardEvent",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

for (const name of copied) {
  const value = (window as unknown as Record<string, unknown>)[name];
  Object.defineProperty(globalThis, name, {
    value: typeof value === "function" ? (value as () => unknown).bind(window) : value,
    configurable: true,
    writable: true,
  });
}

// React's act() refuses to run unless the environment opts in.
(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

export { window };
