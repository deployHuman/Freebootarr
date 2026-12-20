import { test } from "node:test";
import assert from "node:assert/strict";

import { discoveredScanTargets, ipv4Of, networkOf, suggestedScanTarget, suggestScanTargets } from "../src/discovery/index.js";

test("ipv4Of reads a literal out of a Host header, a peer address and an IPv6-mapped form", () => {
  assert.equal(ipv4Of("192.168.1.50:8484"), "192.168.1.50");
  assert.equal(ipv4Of("192.168.1.50"), "192.168.1.50");
  assert.equal(ipv4Of("::ffff:192.168.1.50"), "192.168.1.50");
  assert.equal(ipv4Of(" 10.0.0.4:80 "), "10.0.0.4");
  // A hostname says nothing about a subnet, so it is not guessed at.
  assert.equal(ipv4Of("jellyfin.lan:8096"), null);
  assert.equal(ipv4Of("999.1.1.1"), null);
  assert.equal(ipv4Of(undefined), null);
});

test("networkOf answers a /24 for a private address and nothing else", () => {
  assert.equal(networkOf("192.168.1.50"), "192.168.1.0/24");
  assert.equal(networkOf("10.4.4.4"), "10.4.4.0/24");
  assert.equal(networkOf("172.20.5.9"), "172.20.5.0/24");
  assert.equal(networkOf("8.8.8.8"), null);
  assert.equal(networkOf("127.0.0.1"), null);
});

test("the address the page was opened on wins, with a sentence that says so", () => {
  const chosen = suggestedScanTarget({
    hostHeader: "192.168.1.50:8484",
    peerAddress: "172.18.0.1",
    interfaces: [{ address: "172.18.0.2", internal: false }],
  });
  assert.equal(chosen?.target, "192.168.1.0/24");
  assert.equal(chosen?.source, "opened-on");
  assert.equal(chosen?.useful, true);
  assert.match(chosen?.detail ?? "", /192\.168\.1\.0\/24/);
});

test("a container's own range is offered but marked not useful", () => {
  const chosen = suggestedScanTarget({
    hostHeader: "127.0.0.1:8484",
    peerAddress: "172.18.0.1",
    interfaces: [{ address: "172.18.0.2", internal: false }],
  });
  // 127.0.0.1 is loopback: a real range and a scan of nothing, so it is skipped.
  assert.equal(chosen?.target, "172.18.0.0/24");
  assert.equal(chosen?.useful, false);
  assert.match(chosen?.detail ?? "", /Docker|own network/);
});

test("a useful candidate outranks an earlier useless one", () => {
  const chosen = suggestedScanTarget({
    hostHeader: "172.17.0.5:8484",
    peerAddress: "192.168.7.20",
  });
  assert.equal(chosen?.target, "192.168.7.0/24");
  assert.equal(chosen?.source, "request-peer");
});

test("nothing private means nothing offered, rather than a made-up range", () => {
  assert.deepEqual(suggestScanTargets({ hostHeader: "example.com", peerAddress: "8.8.8.8" }), []);
  assert.equal(suggestedScanTarget({}), null);
});

test("the same range reached by two routes is offered once, best source first", () => {
  const candidates = suggestScanTargets({
    hostHeader: "192.168.1.50:8484",
    peerAddress: "192.168.1.50",
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.source, "opened-on");
});

test("one click discovers where the request came from, then every answering router", () => {
  const discovered = discoveredScanTargets(
    {
      hostHeader: "192.168.77.50:8484",
      peerAddress: "192.168.77.50",
      interfaces: [{ address: "172.17.0.2", internal: false }],
      gateways: [
        { host: "192.168.77.1", port: 80, via: "open", label: "router" },
        { host: "10.0.0.1", port: 443, via: "refused", label: "vpn" },
      ],
    },
    3,
  );

  assert.deepEqual(
    discovered.map((candidate) => candidate.target),
    ["192.168.77.0/24", "10.0.0.0/24"],
    "the network the request came from wins and is not repeated by the gateway",
  );
  assert.deepEqual(
    discovered.map((candidate) => candidate.source),
    ["opened-on", "gateway"],
  );
});

test("the container's own network is never a discovery target, and the list is capped", () => {
  const discovered = discoveredScanTargets(
    {
      hostHeader: "127.0.0.1:8484",
      peerAddress: "172.18.0.1",
      gateways: [
        { host: "192.168.1.1", port: 80, via: "open", label: "a" },
        { host: "10.0.0.1", port: 80, via: "open", label: "b" },
        { host: "192.168.178.1", port: 80, via: "open", label: "c" },
      ],
    },
    2,
  );
  assert.deepEqual(
    discovered.map((candidate) => candidate.target),
    ["192.168.1.0/24", "10.0.0.0/24"],
  );
  assert.ok(
    discovered.every((candidate) => candidate.useful),
    "a container range is not a target",
  );
});
