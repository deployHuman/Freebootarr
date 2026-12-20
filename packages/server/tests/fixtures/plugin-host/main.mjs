/**
 * A real plugin process for the host's end-to-end spec.
 *
 * It is an ordinary Node program started by the host as
 * `node main.mjs` with an empty environment. It speaks the newline-delimited
 * JSON wire from `packages/core/src/plugins/wire.ts`: answer `hello` with
 * `ready` and one matching `register`, answer `request` messages, and leave
 * when stdin ends.
 *
 * No dependencies, and deliberately nothing that the activation analysis would
 * refuse: no child process, no filesystem, no network, no environment access.
 */

import readline from "node:readline";

const PLUGIN_ID = "org.example.host-fixture";
const CORE_API = 1;

let sequence = 0;
const nextId = () => `fixture-${(sequence += 1)}`;

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function refuse(message) {
  write({ id: nextId(), type: "error", message });
  process.exit(1);
}

const input = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

input.on("line", (line) => {
  if (line.trim().length === 0) return;

  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    refuse(`unreadable message: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  if (message.type === "hello") {
    if (message.manifestId !== PLUGIN_ID || message.coreApi !== CORE_API) {
      refuse(`hello named ${message.manifestId} at core API ${message.coreApi}`);
      return;
    }

    write({ id: nextId(), type: "ready" });
    write({
      id: nextId(),
      type: "register",
      contributions: [
        {
          kind: "scorer",
          id: PLUGIN_ID,
          version: 1,
          mediaType: "movie",
          component: "host_fixture",
        },
      ],
    });
    return;
  }

  if (message.type === "request") {
    const envelope = {
      id: nextId(),
      type: "response",
      replyTo: message.id,
      ok: true,
    };

    if (message.operation === "score") {
      write({ ...envelope, result: 0.75 });
      return;
    }
    if (message.operation === "rate") {
      write({ ...envelope, result: { rank: 0, label: "fixture" } });
      return;
    }
    if (message.operation === "validate") {
      write({ ...envelope, result: [] });
      return;
    }

    write({
      id: nextId(),
      type: "response",
      replyTo: message.id,
      ok: false,
      error: { message: `unknown operation ${String(message.operation)}`, code: "unknown-operation" },
    });
    return;
  }

  // An event is a notification, not a question: a scorer has nothing to reply.
});

input.on("close", () => {
  process.exit(0);
});
