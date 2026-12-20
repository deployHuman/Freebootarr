import { test } from "node:test";
import assert from "node:assert/strict";

import {
  Ipv4ModeKind,
  Ipv4PortRule,
  Ipv4Prefix,
  Ipv4Problem,
  Ipv4ValueKind,
  ipv4Draft,
  ipv4Octets,
  ipv4PortDraft,
  ipv4ValueFromDraft,
  ipv4ValueKey,
  ipv4ValueOf,
  ipv4Wire,
  isCompleteIpv4,
  isNetmask,
  isPrivateIpv4,
  networkAddressOf,
} from "../lib/ipv4.js";

test("octets are read strictly, and a half-typed literal is not complete", () => {
  assert.deepEqual(ipv4Octets("192.168.1.50"), [192, 168, 1, 50]);
  assert.deepEqual(ipv4Octets(" 10.0.0.1 "), [10, 0, 0, 1]);
  assert.equal(ipv4Octets("192.168.1.300"), null);
  assert.equal(ipv4Octets("192.168.1."), null);
  assert.equal(ipv4Octets("jellyfin.lan"), null);
  assert.equal(isCompleteIpv4("192.168.1."), false);
  assert.equal(isCompleteIpv4("192.168.1.50"), true);
});

test("a contiguous mask is a netmask; all ones and all zeros are not", () => {
  assert.equal(isNetmask("255.255.255.0"), true);
  assert.equal(isNetmask("255.255.0.0"), true);
  assert.equal(isNetmask("255.0.255.0"), false, "a non-contiguous mask is not a mask");
  assert.equal(isNetmask("255.255.255.255"), false);
  assert.equal(isNetmask("0.0.0.0"), false);
});

test("a prefix normalises an address to its network", () => {
  assert.equal(networkAddressOf("192.168.1.50", Ipv4Prefix.P24), "192.168.1.0");
  assert.equal(networkAddressOf("10.1.2.3", Ipv4Prefix.P16), "10.1.0.0");
  assert.equal(networkAddressOf("10.1.2.3", Ipv4Prefix.P32), "10.1.2.3");
  assert.equal(networkAddressOf("10.1.2.3", Ipv4Prefix.P0), "0.0.0.0");
  assert.equal(networkAddressOf("nope", Ipv4Prefix.P24), null);
});

test("the private ranges the scan route accepts are mirrored for the field", () => {
  for (const address of ["192.168.77.50", "10.0.0.5", "172.16.0.1", "172.31.255.254"]) {
    assert.equal(isPrivateIpv4(address), true, address);
  }
  for (const address of ["192.165.150.1", "172.32.0.1", "8.8.8.8", "255.255.255.0"]) {
    assert.equal(isPrivateIpv4(address), false, address);
  }
});

test("an address field refuses a range and a netmask, but stays quiet while typing", () => {
  const mode = { kind: Ipv4ModeKind.Address } as const;

  const host = ipv4ValueFromDraft("192.168.1.50", { mode });
  assert.deepEqual(host, { kind: Ipv4ValueKind.Address, address: "192.168.1.50" });

  const range = ipv4ValueFromDraft("192.168.1.0/24", { mode });
  assert.equal(range.kind, Ipv4ValueKind.Invalid);
  if (range.kind === Ipv4ValueKind.Invalid) assert.equal(range.problem, Ipv4Problem.Range);

  const mask = ipv4ValueFromDraft("255.255.255.0", { mode });
  assert.equal(mask.kind, Ipv4ValueKind.Invalid);
  if (mask.kind === Ipv4ValueKind.Invalid) assert.equal(mask.problem, Ipv4Problem.Netmask);

  assert.equal(ipv4ValueFromDraft("192.168.1.", { mode }).kind, Ipv4ValueKind.Invalid);
  assert.equal(ipv4ValueFromDraft("  ", { mode }).kind, Ipv4ValueKind.Empty);
});

test("requirePrivate refuses a public address with the route's own sentence", () => {
  const value = ipv4ValueFromDraft("192.165.150.1", {
    mode: { kind: Ipv4ModeKind.Address },
    requirePrivate: true,
  });
  assert.equal(value.kind, Ipv4ValueKind.Invalid);
  if (value.kind === Ipv4ValueKind.Invalid) {
    assert.equal(value.problem, Ipv4Problem.Private);
    assert.match(value.detail, /192\.168\.x\.x, 10\.x\.x\.x, 172\.16-31\.x\.x/);
  }
});

test("a network field combines the address with the chosen prefix", () => {
  const mode = { kind: Ipv4ModeKind.Network, prefixes: [Ipv4Prefix.P24] } as const;

  const value = ipv4ValueFromDraft("192.168.1.50", {
    mode,
    prefix: Ipv4Prefix.P24,
  });
  assert.deepEqual(value, {
    kind: Ipv4ValueKind.Network,
    address: "192.168.1.50",
    prefix: 24,
  });
  assert.equal(ipv4Wire(value), "192.168.1.0/24");
  assert.equal(ipv4Draft(value), "192.168.1.50", "the input keeps what was typed");

  const typed = ipv4ValueFromDraft("192.168.1.0/24", { mode, prefix: Ipv4Prefix.P24 });
  assert.deepEqual(typed, {
    kind: Ipv4ValueKind.Network,
    address: "192.168.1.0",
    prefix: 24,
  });

  const tooWide = ipv4ValueFromDraft("192.168.0.0/16", { mode, prefix: Ipv4Prefix.P24 });
  assert.equal(tooWide.kind, Ipv4ValueKind.Invalid);
  if (tooWide.kind === Ipv4ValueKind.Invalid) {
    assert.equal(tooWide.problem, Ipv4Problem.Prefix);
    assert.match(tooWide.detail, /\/16 is not allowed/);
  }

  const dotted = ipv4ValueFromDraft("192.168.1.0/255.255.255.0", { mode });
  assert.equal(dotted.kind, Ipv4ValueKind.Invalid);
  if (dotted.kind === Ipv4ValueKind.Invalid) assert.equal(dotted.problem, Ipv4Problem.Netmask);
});

test("either mode follows the chosen shape and offers a network for a host", () => {
  const mode = { kind: Ipv4ModeKind.Either, prefixes: [Ipv4Prefix.P24] } as const;

  const host = ipv4ValueFromDraft("192.168.1.1", {
    mode,
    shape: Ipv4ValueKind.Address,
  });
  assert.equal(host.kind, Ipv4ValueKind.Address);

  const network = ipv4ValueFromDraft("192.168.1.1", {
    mode,
    shape: Ipv4ValueKind.Network,
    prefix: Ipv4Prefix.P24,
  });
  assert.equal(network.kind, Ipv4ValueKind.Network);
  assert.equal(ipv4Wire(network), "192.168.1.0/24");

  const inferred = ipv4ValueFromDraft("192.168.1.0/24", { mode });
  assert.equal(inferred.kind, Ipv4ValueKind.Network);
});

test("a host:port value carries a required or optional port", () => {
  const required = { kind: Ipv4ModeKind.HostPort, port: Ipv4PortRule.Required } as const;
  const optional = { kind: Ipv4ModeKind.HostPort, port: Ipv4PortRule.Optional } as const;

  const withPort = ipv4ValueFromDraft("192.168.1.5", { mode: required, portText: "8096" });
  assert.deepEqual(withPort, {
    kind: Ipv4ValueKind.HostPort,
    address: "192.168.1.5",
    port: 8096,
  });
  assert.equal(ipv4Wire(withPort), "192.168.1.5:8096");
  assert.equal(ipv4PortDraft(withPort), "8096");

  const missing = ipv4ValueFromDraft("192.168.1.5", { mode: required });
  assert.equal(missing.kind, Ipv4ValueKind.Invalid);
  if (missing.kind === Ipv4ValueKind.Invalid) {
    assert.equal(missing.problem, Ipv4Problem.PortRequired);
  }

  const noPort = ipv4ValueFromDraft("192.168.1.5", { mode: optional });
  assert.deepEqual(noPort, {
    kind: Ipv4ValueKind.HostPort,
    address: "192.168.1.5",
    port: null,
  });
  assert.equal(ipv4Wire(noPort), "192.168.1.5");

  const tooHigh = ipv4ValueFromDraft("192.168.1.5", { mode: required, portText: "70000" });
  assert.equal(tooHigh.kind, Ipv4ValueKind.Invalid);
  if (tooHigh.kind === Ipv4ValueKind.Invalid) assert.equal(tooHigh.problem, Ipv4Problem.Port);

  const pasted = ipv4ValueFromDraft("192.168.1.5:8096", { mode: required });
  assert.deepEqual(pasted, {
    kind: Ipv4ValueKind.HostPort,
    address: "192.168.1.5",
    port: 8096,
  });

  const range = ipv4ValueFromDraft("192.168.1.0/24", { mode: required });
  assert.equal(range.kind, Ipv4ValueKind.Invalid);
  if (range.kind === Ipv4ValueKind.Invalid) assert.equal(range.problem, Ipv4Problem.Range);

  assert.deepEqual(ipv4ValueOf("192.168.1.5:8096"), {
    kind: Ipv4ValueKind.HostPort,
    address: "192.168.1.5",
    port: 8096,
  });
});

test("a server value parses as a complete address or network, never a guessed prefix", () => {
  assert.deepEqual(ipv4ValueOf("192.168.1.0/24"), {
    kind: Ipv4ValueKind.Network,
    address: "192.168.1.0",
    prefix: 24,
  });
  assert.deepEqual(ipv4ValueOf("192.168.1.50"), {
    kind: Ipv4ValueKind.Address,
    address: "192.168.1.50",
  });
  assert.equal(ipv4ValueOf("192.168.1.0/").kind, Ipv4ValueKind.Invalid);
  assert.equal(ipv4ValueOf("255.255.255.0").kind, Ipv4ValueKind.Invalid);
});

test("a value key distinguishes invalid drafts and normalised networks", () => {
  const network = { kind: Ipv4ValueKind.Network, address: "192.168.1.1", prefix: 24 } as const;
  assert.equal(ipv4ValueKey(network), "network:192.168.1.0/24");
  assert.equal(
    ipv4ValueKey({
      kind: Ipv4ValueKind.Invalid,
      text: "192.168.",
      problem: Ipv4Problem.Shape,
      detail: "",
    }),
    "invalid:192.168.",
  );
});
