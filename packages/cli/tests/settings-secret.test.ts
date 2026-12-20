import assert from "node:assert/strict";
import { test } from "node:test";
import { runCli } from "../src/main.js";

test("settings set --dry-run preserves the preview without exposing a webhook", async () => {
  const value = "https://hooks.example.test/private/fixture-webhook-path?token=fixture-webhook-query";
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    throw new Error("offline preview must not fetch");
  };
  try {
    let stdout = "";
    let stderr = "";
    const code = await runCli(
      ["settings", "set", "notifications.webhook_url", value, "--note", value, "--dry-run", "--json"],
      {
        stdout: (text) => { stdout += text; },
        stderr: (text) => { stderr += text; },
        env: {},
        readStdin: async () => "",
        color: false,
      },
    );
    assert.equal(code, 0);
    assert.equal(requests, 0);
    assert.equal(stderr, "");
    assert.doesNotMatch(stdout, /fixture-webhook-/);
    assert.deepEqual(JSON.parse(stdout), {
      ok: true,
      data: {
        dryRun: true,
        method: "PATCH",
        path: "/api/settings",
        body: { updates: [{ key: "notifications.webhook_url", value: "[redacted]", note: "[redacted]" }] },
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
