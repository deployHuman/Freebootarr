import { test } from "node:test";
import assert from "node:assert/strict";

import { runCli } from "../../cli/src/main.js";
import { callJson, postJson, startE2eApp } from "./e2e-support.js";

test("downloads history and show render attempts from the real API", async (t) => {
  const now = () => Date.parse("2026-12-05T10:00:00Z");
  const app = await startE2eApp({
    setup: (core) => {
      const store = new core.SqlGrabStore();
      const refusing = new core.MemoryClient({ id: "refusing" });
      refusing.failWith("unavailable", "client offline");
      const accepting = new core.MemoryClient({ id: "accepting" });
      return {
        acquisition: { store, service: new core.ProviderService(), clients: [refusing, accepting], now },
        downloads: { store, now },
      };
    },
  });
  t.after(() => app.close());

  const created = await postJson(app, "/api/acquisition/grab", {
    release: {
      id: "test-release",
      title: "Test release",
      link: "https://indexer.example.test/test-release.torrent",
      protocol: "torrent",
    },
    preferredClientId: "refusing",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.grab.id as string;
  assert.equal(created.body.grab.state, "sent");
  const store = new app.core.SqlGrabStore();
  const grab = await store.getGrab(id);
  assert.ok(grab);
  await store.saveGrab({ ...grab, state: "finished" });

  const invoke = async (...args: string[]) => {
    let stdout = "";
    let stderr = "";
    const code = await runCli(["--api-url", app.base, "downloads", ...args], {
      stdout: (text) => { stdout += text; },
      stderr: (text) => { stderr += text; },
      env: {},
      readStdin: async () => "",
      color: false,
    });
    return { code, stdout, stderr };
  };

  for (const args of [["history"], ["show", id]]) {
    const { code, stdout, stderr } = await invoke(...args);
    assert.equal(code, 0, stderr);
    assert.match(stdout, /refusing:abandoned -> accepting:resolved/);
  }

  const raw = await callJson(app, `/api/downloads/${id}`);
  const json = await invoke("show", id, "--json");
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).data, raw.body);
  assert.equal((await invoke("show", id, "--quiet")).stdout.trim(), id);

  const missing = await invoke("show", "missing", "--json");
  assert.equal(missing.code, 1);
  assert.equal(JSON.parse(missing.stderr).ok, false);
});
