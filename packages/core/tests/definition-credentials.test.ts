/**
 * Which credentials a shipped site's form asks for.
 *
 * The rule is a fact about the document, not about the family it belongs to: a
 * login asks for the fields its `auth.fields` maps, an API asks for the key its
 * `{apiKey}` hole fills. Getting this wrong is not cosmetic — a required field
 * the interpreter never reads is a form nobody can submit.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { definitionSecrets } from "../src/registry/definition-credentials.js";
import { shippedDefinitions } from "../src/indexers/definitions/shipped.js";
import { validateDefinition } from "../src/indexers/definition/validate.js";
import type { IndexerDefinition } from "../src/indexers/definition/types.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFS = path.join(HERE, "..", "src", "indexers", "definitions");

function baseDocument(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(DEFS, "torrentleech.json"), "utf8")) as Record<string, unknown>;
}

function accepted(value: unknown): IndexerDefinition {
  const result = validateDefinition(value);
  assert.ok(result.ok, `expected a valid definition, got ${JSON.stringify(result.ok ? [] : result.errors)}`);
  return result.definition;
}

function fields(document: IndexerDefinition): readonly string[] {
  return definitionSecrets(document).map((spec) => spec.field);
}

test("a login asks for the fields it maps, not for the ones its family usually has", () => {
  const document = baseDocument();
  document["auth"] = { ...(document["auth"] as Record<string, unknown>), fields: { password: "password" } };

  assert.deepEqual(fields(accepted(document)), ["password"]);
});

test("an API key in a header is a credential the form collects", () => {
  const document = baseDocument();
  delete document["auth"];
  document["request"] = {
    path: "/api/v1/search?q={query}",
    headers: { Authorization: "Bearer {apiKey}" },
    ...(document["rows"] as Record<string, unknown>),
  };

  assert.deepEqual(fields(accepted(document)), ["apiKey"]);
});

test("a 2FA field is offered but never required", () => {
  const document = accepted(baseDocument());
  const twoFactor = definitionSecrets(document).find((spec) => spec.field === "twoFactor");

  assert.equal(twoFactor?.required, false);
});

test("every shipped site asks for exactly the credentials it reads", () => {
  for (const document of shippedDefinitions()) {
    const used = new Set<string>(Object.values(document.auth?.fields ?? {}));
    if (
      document.request.path.includes("{apiKey}") ||
      Object.values(document.request.headers ?? {}).some((value) => value.includes("{apiKey}"))
    ) {
      used.add("apiKey");
    }
    const asked = definitionSecrets(document);
    for (const spec of asked) {
      assert.ok(used.has(spec.field), `${document.id} asks for ${spec.field} it never reads`);
    }
    for (const field of used) {
      assert.ok(
        asked.some((spec) => spec.field === field),
        `${document.id} reads ${field} but the form never asks for it`,
      );
    }
  }
});
