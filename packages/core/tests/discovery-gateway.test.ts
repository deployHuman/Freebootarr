import { test } from "node:test";
import assert from "node:assert/strict";

import {
  GATEWAY_CANDIDATES,
  commonScanTargets,
  networkOf,
  probeGateways,
  suggestedScanTarget,
  suggestScanTargets,
  type GatewayConnect,
} from "../src/discovery/index.js";

test("every common range comes from a router address the probe actually checks", () => {
  const choices = commonScanTargets();
  assert.equal(choices[0]?.target, "192.168.1.0/24");
  assert.deepEqual(
    choices.map((choice) => choice.target),
    [...new Set(choices.map((choice) => choice.target))],
    "a range is offered once even when two router addresses share it",
  );
  const probed = new Set(GATEWAY_CANDIDATES.map((candidate) => networkOf(candidate.host)));
  for (const choice of choices) {
    assert.ok(probed.has(choice.target), `${choice.target} has no router candidate behind it`);
  }
});

test("a router that answered places the LAN even when every passive signal is a container", () => {
  const chosen = suggestedScanTarget({
    hostHeader: "127.0.0.1:8484",
    peerAddress: "172.18.0.1",
    interfaces: [{ address: "172.18.0.2", internal: false }],
    gateway: { host: "192.168.1.1", port: 80, via: "open", label: "the most common home router address" },
  });
  assert.equal(chosen?.target, "192.168.1.0/24");
  assert.equal(chosen?.source, "gateway");
  assert.equal(chosen?.useful, true);
  assert.match(chosen?.detail ?? "", /192\.168\.1\.1:80 answered/);
  assert.match(chosen?.detail ?? "", /192\.168\.1\.0\/24/);
});

test("an address that refused the web port still names a live device and its range", () => {
  const chosen = suggestedScanTarget({
    gateway: { host: "192.168.178.1", port: 443, via: "refused", label: "AVM FRITZ!Box" },
  });
  assert.equal(chosen?.target, "192.168.178.0/24");
  assert.equal(chosen?.source, "gateway");
  assert.match(chosen?.detail ?? "", /refused port 443/);
});

test("the address the page was opened on still outranks the router", () => {
  const candidates = suggestScanTargets({
    hostHeader: "192.168.1.50:8484",
    gateway: { host: "10.0.0.1", port: 80, via: "open", label: "Asus" },
  });
  assert.equal(candidates[0]?.source, "opened-on");
  assert.equal(candidates[1]?.source, "gateway");
});

/** A transport that answers from a table, so no test touches a network. */
function connectFrom(table: Readonly<Record<string, "open" | "refused">>): {
  connect: GatewayConnect;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    connect: async (host, port) => {
      calls.push(`${host}:${port}`);
      return table[`${host}:${port}`] ?? null;
    },
  };
}

test("an open web port is the strongest answer, and that host stops there", async () => {
  const { connect, calls } = connectFrom({ "192.168.1.1:80": "open" });
  const report = await probeGateways({
    candidates: [{ host: "192.168.1.1", label: "the first" }],
    connect,
    now: () => 7,
  });

  assert.deepEqual(report.answers, [
    { host: "192.168.1.1", port: 80, via: "open", label: "the first" },
  ]);
  assert.deepEqual(report.probed, ["192.168.1.1:80"], "a host with an open port is not probed again");
  assert.deepEqual(calls, ["192.168.1.1:80"]);
  assert.deepEqual(report.ports, [80, 443]);
});

test("a refusal keeps looking, and a later open port wins", async () => {
  const { connect, calls } = connectFrom({
    "192.168.0.1:80": "refused",
    "192.168.0.1:443": "open",
  });
  const report = await probeGateways({
    candidates: [{ host: "192.168.0.1", label: "D-Link" }],
    connect,
    now: () => 0,
  });

  assert.deepEqual(calls, ["192.168.0.1:80", "192.168.0.1:443"]);
  assert.deepEqual(report.answers, [
    { host: "192.168.0.1", port: 443, via: "open", label: "D-Link" },
  ]);
});

test("silence is no answer, and every address tried is recorded", async () => {
  const { connect } = connectFrom({});
  const report = await probeGateways({
    candidates: [
      { host: "192.168.1.1", label: "first" },
      { host: "10.0.0.1", label: "second" },
    ],
    ports: [80],
    connect,
    now: () => 0,
  });

  assert.deepEqual(report.answers, []);
  assert.deepEqual(report.probed, ["10.0.0.1:80", "192.168.1.1:80"]);
});

test("an open port is reported above a refused one, then in router-list order", async () => {
  const { connect } = connectFrom({
    "192.168.2.1:80": "refused",
    "10.0.0.1:80": "refused",
    "192.168.50.1:80": "open",
  });
  const report = await probeGateways({
    candidates: [
      { host: "192.168.2.1", label: "Belkin" },
      { host: "10.0.0.1", label: "Asus" },
      { host: "192.168.50.1", label: "Asus mesh" },
    ],
    ports: [80],
    connect,
    now: () => 0,
  });

  assert.deepEqual(
    report.answers.map((answer) => `${answer.host}:${answer.via}`),
    ["192.168.50.1:open", "192.168.2.1:refused", "10.0.0.1:refused"],
  );
});

test("a caller's abort stops the probe instead of reporting the remaining hosts", async () => {
  const controller = new AbortController();
  const connect: GatewayConnect = async (_host, _port, _timeout, signal) => {
    controller.abort();
    signal?.throwIfAborted();
    return null;
  };
  await assert.rejects(
    () =>
      probeGateways({
        candidates: [{ host: "192.168.1.1", label: "first" }],
        connect,
        signal: controller.signal,
        now: () => 0,
      }),
    /abort/i,
  );
});
