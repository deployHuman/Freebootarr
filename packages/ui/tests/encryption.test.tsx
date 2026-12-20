import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EncryptionCard } from "../components/settings/EncryptionCard";
import type { EncryptionStatus } from "../lib/types";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const STATUS = "/api/security/encryption";
const VERIFY = `${STATUS}/verify`;
const SEAL = `${STATUS}/seal`;
const ROTATE = `${STATUS}/rotate`;
const ADOPT = `${STATUS}/adopt`;

const FILE_FINGERPRINT = "0123456789abcdef";
const ENV_FINGERPRINT = "fedcba9876543210";

function fileStatus(overrides: Partial<EncryptionStatus> = {}): EncryptionStatus {
  return {
    key: {
      source: "file",
      fingerprint: FILE_FINGERPRINT,
      keyFile: "/var/lib/freebootarr/secrets/provider.key",
      createdAt: "2026-12-01T09:00:00.000Z",
      archivedKeys: 2,
    },
    coverage: { sealed: 7, plaintext: 0, unreadable: 0, legacy: 0 },
    trouble: [],
    rotation: { allowed: true, reason: null },
    ...overrides,
  };
}

function envStatus(reason = "the key is supplied by FREEBOOTARR_PROVIDER_KEY; rotate it where that secret is managed, or adopt it into a key file first"): EncryptionStatus {
  return fileStatus({
    key: {
      source: "environment",
      fingerprint: ENV_FINGERPRINT,
      keyFile: null,
      createdAt: null,
      archivedKeys: 0,
    },
    rotation: { allowed: false, reason },
  });
}

/** Answer exactly the paths a test expects; an unexpected call is a page bug. */
function serve(respond: (call: FetchCall) => Response | null) {
  return (call: FetchCall): Response => {
    const response = respond(call);
    if (response !== null) return response;
    return json({ error: { message: `unexpected call ${call.method} ${call.url}` } }, 500);
  };
}

function callsTo(path: string): FetchCall[] {
  return stub?.calls.filter((call) => call.url === path) ?? [];
}

test("the key block names the source and fingerprint, the counts, and never a value", async () => {
  stub = installFetch(
    serve((call) => {
      if (call.url !== STATUS) return null;
      return json({
        ...fileStatus({ coverage: { sealed: 7, plaintext: 1, unreadable: 1, legacy: 0 } }),
        secrets: [{ scope: "provider", id: "row-1", value: "sk-live-must-not-render" }],
      });
    }),
  );

  render(<EncryptionCard />);

  await screen.findByText(FILE_FINGERPRINT);
  screen.getByText("7 secrets encrypted · 1 plaintext · 1 unreadable");
  assert.ok(screen.getAllByText("Key file").length > 0, "the source is named");
  screen.getByText("/var/lib/freebootarr/secrets/provider.key");
  screen.getByText("2");
  screen.getByText(/Protects a copied database, dump or backup/);
  assert.equal(screen.queryByRole("textbox"), null, "the card asks for no key value");

  const rendered = document.body.textContent ?? "";
  assert.doesNotMatch(rendered, /sk-live-must-not-render/);
  assert.doesNotMatch(rendered, /\bundefined\b/);
  assertNoForbiddenText();
});

test("Verify now posts the decrypt pass and lists the unreadable row and reason", async () => {
  stub = installFetch(
    serve((call) => {
      if (call.url === STATUS) {
        return json(fileStatus({ coverage: { sealed: 4, plaintext: 0, unreadable: 1, legacy: 0 } }));
      }
      if (call.url === VERIFY) {
        return json({
          fingerprint: FILE_FINGERPRINT,
          coverage: { sealed: 4, plaintext: 0, unreadable: 1, legacy: 0 },
          plaintext: [],
          unreadable: [
            {
              scope: "provider",
              id: "row-7",
              reason: "the envelope was sealed with another key",
            },
          ],
          checkedAt: "2026-12-04T12:00:00.000Z",
        });
      }
      return null;
    }),
  );

  render(<EncryptionCard />);
  fireEvent.click(await screen.findByRole("button", { name: "Verify now" }));

  await screen.findByText("provider:row-7");
  screen.getByText(/the envelope was sealed with another key/);

  const verify = callsTo(VERIFY);
  assert.equal(verify.length, 1);
  assert.equal(verify[0]?.method, "POST");
  assert.deepEqual(verify[0]?.body, {});
  assert.doesNotMatch(document.body.textContent ?? "", /sk-live/);
});

test("Seal plaintext rows is absent when nothing is plaintext", async () => {
  stub = installFetch(serve((call) => (call.url === STATUS ? json(fileStatus()) : null)));

  render(<EncryptionCard />);

  await screen.findByText("7 secrets encrypted · 0 plaintext · 0 unreadable");
  assert.equal(screen.queryByRole("button", { name: "Seal plaintext rows" }), null);
});

test("Seal plaintext rows posts, reports the count and refetches the status", async () => {
  let plaintext = 2;
  stub = installFetch(
    serve((call) => {
      if (call.url === STATUS) {
        return json(fileStatus({ coverage: { sealed: 7, plaintext, unreadable: 0, legacy: 0 } }));
      }
      if (call.url === SEAL) {
        plaintext = 0;
        return json({ sealed: ["lookups.tmdb_api_key", "lookups.acoustid_api_key"] });
      }
      return null;
    }),
  );

  render(<EncryptionCard />);
  fireEvent.click(await screen.findByRole("button", { name: "Seal plaintext rows" }));

  await screen.findByText("Sealed 2 plaintext settings.");
  await screen.findByText("7 secrets encrypted · 0 plaintext · 0 unreadable");

  const seal = callsTo(SEAL);
  assert.equal(seal.length, 1);
  assert.equal(seal[0]?.method, "POST");
  assert.deepEqual(seal[0]?.body, {});
  assert.equal(callsTo(STATUS).length, 2, "the status is read again after sealing");
});

test("rotation is disabled with the server's reason for an environment key", async () => {
  const reason =
    "the key is supplied by FREEBOOTARR_PROVIDER_KEY; rotate it where that secret is managed, or adopt it into a key file first";
  stub = installFetch(serve((call) => (call.url === STATUS ? json(envStatus(reason)) : null)));

  render(<EncryptionCard />);

  const rotate = (await screen.findByRole<HTMLButtonElement>("button", { name: "Rotate key" }));
  assert.equal(rotate.disabled, true);
  screen.getByText(new RegExp(reason.slice(0, 40)));
  assert.ok(screen.getAllByText("Environment variable").length > 0);
  assert.equal(callsTo(ROTATE).length, 0);
});

test("rotation asks for a dry run, needs the typed word, then posts the real rotation", async () => {
  stub = installFetch(
    serve((call) => {
      if (call.url === STATUS) {
        return json(fileStatus({ key: { ...fileStatus().key, fingerprint: "1111111111111111" } }));
      }
      if (call.url === ROTATE) {
        const body = (call.body ?? {}) as { dryRun?: boolean };
        if (body.dryRun === true) {
          return json({
            dryRun: true,
            previousFingerprint: "1111111111111111",
            fingerprint: "1111111111111111",
            rewrapped: { provider: 3, setting: 2 },
            retiredKeys: [],
            unreadable: [],
          });
        }
        return json({
          dryRun: false,
          previousFingerprint: "1111111111111111",
          fingerprint: "2222222222222222",
          rewrapped: { provider: 3, setting: 2 },
          retiredKeys: ["legacy-key"],
          unreadable: [{ scope: "setting", id: "lookups.tmdb_api_key", reason: "old key retired" }],
        });
      }
      return null;
    }),
  );

  render(<EncryptionCard />);
  fireEvent.click(await screen.findByRole("button", { name: "Rotate key" }));

  await screen.findByText(/This would re-seal 3 provider secrets and 2 setting secrets/);
  assert.deepEqual(callsTo(ROTATE)[0]?.body, { dryRun: true });

  const confirm = screen.getByLabelText<HTMLInputElement>("Type rotate to confirm");
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Rotate key now" });
  assert.equal(submit.disabled, true, "the word has not been typed yet");

  fireEvent.change(confirm, { target: { value: "rotate" } });
  assert.equal(submit.disabled, false);
  fireEvent.click(submit);

  await screen.findByText("2222222222222222");
  screen.getByText("legacy-key");
  screen.getByText("setting:lookups.tmdb_api_key");
  screen.getByText(/old key retired/);

  const rotations = callsTo(ROTATE);
  assert.equal(rotations.length, 2);
  assert.deepEqual(rotations[0]?.body, { dryRun: true });
  assert.deepEqual(rotations[1]?.body, {}, "the real rotation carries no dryRun");
});

test("a refused rotation says why instead of pretending it ran", async () => {
  const reason =
    "the key is supplied by FREEBOOTARR_PROVIDER_KEY; rotate it where that secret is managed";
  stub = installFetch(
    serve((call) => {
      if (call.url === STATUS) return json(fileStatus());
      if (call.url === ROTATE) return json({ error: { message: reason } }, 409);
      return null;
    }),
  );

  render(<EncryptionCard />);
  fireEvent.click(await screen.findByRole("button", { name: "Rotate key" }));

  await screen.findByText(reason);
  assert.equal(callsTo(ROTATE).length, 1);
  assert.equal(screen.queryByText(/This would re-seal/), null);
});

test("adoption is offered only for an environment key and says the variable still wins", async () => {
  stub = installFetch(serve((call) => (call.url === STATUS ? json(fileStatus()) : null)));
  render(<EncryptionCard />);
  await screen.findByText(FILE_FINGERPRINT);
  assert.equal(screen.queryByRole("button", { name: "Adopt into a key file" }), null);

  cleanup();
  stub.restore();

  stub = installFetch(
    serve((call) => {
      if (call.url === STATUS) return json(envStatus());
      if (call.url === ADOPT) {
        return json({
          keyFile: "/var/lib/freebootarr/secrets/provider.key",
          fingerprint: ENV_FINGERPRINT,
          variableStillWins: true,
        });
      }
      return null;
    }),
  );

  render(<EncryptionCard />);
  fireEvent.click(await screen.findByRole("button", { name: "Adopt into a key file" }));

  await screen.findByText(
    /FREEBOOTARR_PROVIDER_KEY still wins until it is removed and the process restarts/,
  );
  screen.getByText(/Wrote \/var\/lib\/freebootarr\/secrets\/provider\.key/);

  const adopt = callsTo(ADOPT);
  assert.equal(adopt.length, 1);
  assert.equal(adopt[0]?.method, "POST");
  assert.deepEqual(adopt[0]?.body, {});
});
