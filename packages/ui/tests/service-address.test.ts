import { test } from "node:test";
import assert from "node:assert/strict";

import { Ipv4PortRule } from "../lib/ipv4.js";
import {
  SERVICE_ADDRESS_URL,
  ServiceAddressModeKind,
  ServiceAddressProblem,
  ServiceAddressValueKind,
  ServiceScheme,
  isDnsName,
  serviceAddressDraft,
  serviceAddressFromDraft,
  serviceAddressPortDraft,
  serviceAddressValueOf,
  serviceAddressWire,
} from "../lib/serviceAddress.js";

const HOST_PORT_REQUIRED = {
  kind: ServiceAddressModeKind.HostPort,
  port: Ipv4PortRule.Required,
} as const;
const HOST_PORT_OPTIONAL = {
  kind: ServiceAddressModeKind.HostPort,
  port: Ipv4PortRule.Optional,
} as const;

test("a DNS name is a name, not a mistyped IPv4", () => {
  assert.equal(isDnsName("nas"), true);
  assert.equal(isDnsName("qbittorrent.lan"), true);
  assert.equal(isDnsName("media.example.com."), true);

  assert.equal(isDnsName("192.168.1"), false, "a partial IPv4 is not a name");
  assert.equal(isDnsName("192.168.1."), false);
  assert.equal(isDnsName("my_nas"), false);
  assert.equal(isDnsName("-nas"), false);
  assert.equal(isDnsName("nas..local"), false);
  assert.equal(isDnsName(""), false);
});

test("a stored bare host and port becomes a URL with the mode's scheme", () => {
  const value = serviceAddressValueOf("jellyfin.lan:8096", SERVICE_ADDRESS_URL);
  assert.deepEqual(value, {
    kind: ServiceAddressValueKind.Url,
    scheme: ServiceScheme.Http,
    host: "jellyfin.lan",
    port: 8096,
    path: "",
  });
  assert.equal(serviceAddressWire(value), "http://jellyfin.lan:8096");
});

test("a stored URL keeps its scheme, port and path", () => {
  const value = serviceAddressValueOf("https://qbt.lan:8443/prefix", SERVICE_ADDRESS_URL);
  assert.deepEqual(value, {
    kind: ServiceAddressValueKind.Url,
    scheme: ServiceScheme.Https,
    host: "qbt.lan",
    port: 8443,
    path: "/prefix",
  });
  assert.equal(serviceAddressWire(value), "https://qbt.lan:8443/prefix");
});

test("a URL field refuses a scheme it cannot speak and a query it cannot store", () => {
  const ftp = serviceAddressValueOf("ftp://nas.local", SERVICE_ADDRESS_URL);
  assert.equal(ftp.kind, ServiceAddressValueKind.Invalid);
  if (ftp.kind === ServiceAddressValueKind.Invalid) {
    assert.equal(ftp.problem, ServiceAddressProblem.Scheme);
  }

  const query = serviceAddressValueOf("http://nas.local/api?x=1", SERVICE_ADDRESS_URL);
  assert.equal(query.kind, ServiceAddressValueKind.Invalid);
  if (query.kind === ServiceAddressValueKind.Invalid) {
    assert.equal(query.problem, ServiceAddressProblem.Path);
  }
});

test("a host:port field refuses a scheme and a path", () => {
  const scheme = serviceAddressValueOf("http://nas.local:8096", HOST_PORT_OPTIONAL);
  assert.equal(scheme.kind, ServiceAddressValueKind.Invalid);

  const path = serviceAddressValueOf("nas.local:8096/api", HOST_PORT_OPTIONAL);
  assert.equal(path.kind, ServiceAddressValueKind.Invalid);
});

test("a required port says so, a bad port is refused and an optional port may stay blank", () => {
  const missing = serviceAddressValueOf("jellyfin.lan", HOST_PORT_REQUIRED);
  assert.equal(missing.kind, ServiceAddressValueKind.Invalid);
  if (missing.kind === ServiceAddressValueKind.Invalid) {
    assert.equal(missing.problem, ServiceAddressProblem.PortRequired);
  }

  const bad = serviceAddressValueOf("jellyfin.lan:70000", HOST_PORT_REQUIRED);
  assert.equal(bad.kind, ServiceAddressValueKind.Invalid);
  if (bad.kind === ServiceAddressValueKind.Invalid) {
    assert.equal(bad.problem, ServiceAddressProblem.Port);
  }

  const blank = serviceAddressValueOf("jellyfin.lan", HOST_PORT_OPTIONAL);
  assert.deepEqual(blank, {
    kind: ServiceAddressValueKind.HostPort,
    host: "jellyfin.lan",
    port: null,
  });
  assert.equal(serviceAddressWire(blank), "jellyfin.lan");
});

test("the draft builder composes the scheme, port and path boxes", () => {
  const value = serviceAddressFromDraft("nas.local", {
    mode: SERVICE_ADDRESS_URL,
    scheme: ServiceScheme.Https,
    portText: "8096",
    pathText: "/api",
  });
  assert.deepEqual(value, {
    kind: ServiceAddressValueKind.Url,
    scheme: ServiceScheme.Https,
    host: "nas.local",
    port: 8096,
    path: "/api",
  });
  assert.equal(serviceAddressWire(value), "https://nas.local:8096/api");
});

test("a pasted full URL wins over the boxes it fills", () => {
  const value = serviceAddressFromDraft("https://qbt.lan/prefix", {
    mode: SERVICE_ADDRESS_URL,
    scheme: ServiceScheme.Http,
    portText: "1",
    pathText: "/ignored",
  });
  assert.deepEqual(value, {
    kind: ServiceAddressValueKind.Url,
    scheme: ServiceScheme.Https,
    host: "qbt.lan",
    port: null,
    path: "/prefix",
  });
});

test("a pasted host:port fills the port box's value", () => {
  const value = serviceAddressFromDraft("jellyfin.lan:8096", {
    mode: HOST_PORT_REQUIRED,
    portText: "1",
  });
  assert.deepEqual(value, {
    kind: ServiceAddressValueKind.HostPort,
    host: "jellyfin.lan",
    port: 8096,
  });
  assert.equal(serviceAddressPortDraft(value), "8096");
});

test("a partial address is a host problem, not a name", () => {
  const value = serviceAddressFromDraft("192.168.1", { mode: SERVICE_ADDRESS_URL });
  assert.equal(value.kind, ServiceAddressValueKind.Invalid);
  if (value.kind === ServiceAddressValueKind.Invalid) {
    assert.equal(value.problem, ServiceAddressProblem.Host);
    assert.match(value.detail, /IPv4 address or a name/);
  }
});

test("the drafts read a value back into its boxes", () => {
  const value = serviceAddressValueOf("https://nas.local:8096/api", SERVICE_ADDRESS_URL);
  assert.equal(serviceAddressDraft(value), "nas.local");
  assert.equal(serviceAddressPortDraft(value), "8096");

  const invalid = serviceAddressFromDraft("nas..local", { mode: SERVICE_ADDRESS_URL });
  assert.equal(serviceAddressDraft(invalid), "nas..local");
  assert.equal(serviceAddressPortDraft(invalid), "");
});
