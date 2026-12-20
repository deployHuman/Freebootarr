import { test } from "node:test";
import assert from "node:assert/strict";
import { callJson, patchJson, postJson, startE2eApp } from "./e2e-support.js";

test("Wanted audit records identify the authenticated writer, not a caller-supplied actor", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const tokens = [];
  for (const name of ["operator A", "operator B"]) {
    const response = await postJson(app, "/api/tokens", { name, scopes: ["read", "write"] });
    assert.equal(response.status, 201);
    tokens.push(response.body as { secret: string; token: { prefix: string } });
  }
  assert.equal((await patchJson(app, "/api/settings", {
    updates: [{ key: "auth.enabled", value: true }],
  })).status, 200);

  for (const [index, mint] of tokens.entries()) {
    const result = await callJson(app, "/api/wanted", {
      method: "POST",
      headers: { authorization: `Bearer ${mint.secret}`, "content-type": "application/json" },
      body: JSON.stringify({
        domainId: "music.release",
        subjectId: `subject-${index}`,
        subjectName: `Fixture ${index}`,
        actor: "untrusted-body-field",
      }),
    });
    assert.equal(result.status, 201);
  }
  const response = await callJson(app, "/api/events?type=wanted.added", {
    headers: { authorization: `Bearer ${tokens[0]?.secret}` },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(
    new Set(response.body.events.map((event: { actor: string }) => event.actor)),
    new Set(tokens.map(({ token }) => `token:${token.prefix}`)),
  );
});
