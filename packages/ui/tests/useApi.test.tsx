import "./dom";

import React from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Providers } from "../components/Providers";
import { clearToken, onUnauthorized, setToken } from "../lib/auth";
import { useApi } from "../lib/useApi";
import { deferred, installFetch, json, type Deferred, type FetchStub } from "./support";


let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  clearToken();
  stub?.restore();
  stub = null;
});

test("a path still loading reports loading with no data and no error", () => {
  const pending = deferred<Response>();
  stub = installFetch(() => pending.promise);

  const { result } = renderHook(() => useApi<{ value: string }>("/api/slow"));

  assert.equal(result.current.loading, true);
  assert.equal(result.current.data, null);
  assert.equal(result.current.error, null);
  assert.equal(stub.calls.length, 1);
});

test("a null path fetches nothing and is not loading", () => {
  stub = installFetch(() => json({ never: true }));

  const { result } = renderHook(() => useApi<{ never: boolean }>(null));

  assert.equal(result.current.loading, false);
  assert.equal(result.current.data, null);
  assert.equal(result.current.error, null);
  assert.equal(stub.calls.length, 0);
});

test("a successful response becomes data and clears loading", async () => {
  stub = installFetch(() => json({ value: "loaded" }));

  const { result } = renderHook(() => useApi<{ value: string }>("/api/value"));

  await waitFor(() => assert.equal(result.current.data?.value, "loaded"));
  assert.equal(result.current.loading, false);
  assert.equal(result.current.error, null);
});

test("a failed response becomes the error text and clears loading", async () => {
  stub = installFetch(() => json({ error: { message: "the record is unavailable" } }, 500));

  const { result } = renderHook(() => useApi("/api/value"));

  await waitFor(() => assert.equal(result.current.error, "the record is unavailable"));
  assert.equal(result.current.data, null);
  assert.equal(result.current.loading, false);
});

test("reload refetches the same path and replaces the data", async () => {
  let value = "one";
  stub = installFetch(() => json({ value }));

  const { result } = renderHook(() => useApi<{ value: string }>("/api/value"));
  await waitFor(() => assert.equal(result.current.data?.value, "one"));

  value = "two";
  act(() => result.current.reload());

  await waitFor(() => assert.equal(result.current.data?.value, "two"));
  assert.equal(stub.calls.length, 2);
  assert.deepEqual(
    stub.calls.map((call) => call.url),
    ["/api/value", "/api/value"],
  );
});

test("a response for a previous path cannot overwrite the newer data", async () => {
  const slow: Deferred<Response> = deferred<Response>();
  const fast: Deferred<Response> = deferred<Response>();
  stub = installFetch((call) => (call.url === "/api/slow" ? slow.promise : fast.promise));

  const { result, rerender } = renderHook(({ path }) => useApi<{ value: string }>(path), {
    initialProps: { path: "/api/slow" },
  });

  rerender({ path: "/api/fast" });
  fast.resolve(json({ value: "fast" }));
  await waitFor(() => assert.equal(result.current.data?.value, "fast"));

  await act(async () => {
    slow.resolve(json({ value: "slow" }));
    await Promise.resolve();
  });

  assert.equal(result.current.data?.value, "fast");
});

test("changing or disabling a query hides the previous path's reply immediately", async () => {
  const pending = deferred<Response>();
  stub = installFetch((call) => call.url === "/api/old" ? json({ value: "old" }) : pending.promise);
  const { result, rerender } = renderHook(({ path }: { path: string | null }) => useApi<{ value: string }>(path), {
    initialProps: { path: "/api/old" },
  });
  await waitFor(() => assert.equal(result.current.data?.value, "old"));

  rerender({ path: "/api/new" });
  assert.equal(result.current.data, null);
  assert.equal(result.current.error, null);
  assert.equal(result.current.loading, true);
  pending.resolve(json({ error: { message: "new path failed" } }, 500));
  await waitFor(() => assert.equal(result.current.error, "new path failed"));
  assert.equal(result.current.data, null, "a failed filter must not retain results from a different filter");

  rerender({ path: null });
  assert.equal(result.current.data, null);
  assert.equal(result.current.error, null);
  assert.equal(result.current.loading, false);
  assert.equal(stub.calls.length, 2, "a null path does not make another request");
});

test("a replaced credential hides old data and ignores the old request's 401", async () => {
  setToken("first-fixture-token");
  const stale = deferred<Response>();
  const current = deferred<Response>();
  let reads = 0;
  stub = installFetch(() => {
    reads += 1;
    if (reads === 1) return json({ value: "under the previous token" });
    return reads === 2 ? stale.promise : current.promise;
  });
  let unauthorized = 0;
  const off = onUnauthorized(() => { unauthorized += 1; });
  try {
    const { result } = renderHook(() => useApi<{ value: string }>("/api/value"));
    await waitFor(() => assert.equal(result.current.data?.value, "under the previous token"));
    act(() => result.current.reload());
    await waitFor(() => assert.equal(reads, 2));

    act(() => { setToken("replacement-fixture-token"); });
    assert.equal(result.current.loading, true);
    assert.equal(result.current.data, null);
    assert.equal(stub.calls[1]?.init.signal?.aborted, true);
    await act(async () => stale.resolve(json({ error: { message: "old token refused" } }, 401)));
    assert.equal(unauthorized, 0, "a late refusal does not sign out the replacement");
    assert.equal(result.current.error, null);

    current.resolve(json({ value: "under the new token" }));
    await waitFor(() => assert.equal(result.current.data?.value, "under the new token"));
    assert.equal(result.current.loading, false);
  } finally {
    off();
  }
});

function ProviderSummary() {
  const providers = useApi<{ count: number }>("/api/providers?kind=site");
  const setup = useApi<{ ready: boolean }>("/api/setup");
  return <p>{providers.data?.count ?? "…"} sites; {setup.data?.ready === true ? "ready" : "not ready"}</p>;
}

test("adding the first provider refreshes provider and readiness reads outside its form", async () => {
  const provider = {
    id: "new-tracker",
    name: "New Tracker",
    implementation: "fake-indexer",
    enabled: true,
    available: true,
    hasSecrets: false,
  };
  let added = false;
  stub = installFetch((call) => {
    if (call.url === "/api/setup") return json({ ready: added });
    if (call.url === "/api/providers?kind=site") {
      return json({ providers: added ? [provider] : [], count: added ? 1 : 0 });
    }
    if (call.url === "/api/providers/implementations") return json({ implementations: [{
      id: "fake-indexer",
      kind: "site",
      label: "Fake site",
      available: true,
      settings: [],
      secrets: [],
      defaults: {},
    }] });
    if (call.url === "/api/providers" && call.method === "POST") {
      added = true;
      return json({ provider }, 201);
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<><ProviderSummary /><Providers kind="site" /></>);
  await screen.findByText("0 sites; not ready");
  fireEvent.click(await screen.findByRole("button", { name: "Add site" }));
  fireEvent.mouseDown(await screen.findByRole("option", { name: "Fake site" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New Tracker" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await screen.findByText("1 sites; ready");
  assert.ok(await screen.findByText("New Tracker"));
});

test("a response that arrives after unmount does not touch the hook", async () => {
  // React 19 ignores state updates on an unmounted tree silently, so this is a
  // smoke test for the cleanup path; the path-change race above is the
  // observable assertion that the `live` flag actually guards the result.
  const pending = deferred<Response>();
  stub = installFetch(() => pending.promise);

  const { result, unmount } = renderHook(() => useApi<{ value: string }>("/api/late"));
  unmount();

  await act(async () => {
    pending.resolve(json({ value: "late" }));
    await Promise.resolve();
  });

  assert.equal(result.current.data, null);
  assert.equal(result.current.loading, true);
});
