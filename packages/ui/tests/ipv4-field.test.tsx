import "./dom";

import React, { useState } from "react";

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Ipv4Field } from "../components/controls/Ipv4Field";
import {
  Ipv4ModeKind,
  Ipv4PortRule,
  Ipv4Prefix,
  Ipv4ValueKind,
  ipv4Wire,
  type Ipv4Mode,
  type Ipv4Value,
} from "../lib/ipv4.js";

let last: Ipv4Value | null = null;

afterEach(() => {
  cleanup();
  last = null;
});

function Harness({
  mode,
  initial,
  requirePrivate = false,
  allowEmpty = false,
  error = null,
  className,
  inputClassName,
}: {
  mode: Ipv4Mode;
  initial: Ipv4Value;
  requirePrivate?: boolean;
  allowEmpty?: boolean;
  error?: string | null;
  className?: string;
  inputClassName?: string;
}) {
  const [value, setValue] = useState<Ipv4Value>(initial);
  return (
    <Ipv4Field
      label="Subnet"
      mode={mode}
      value={value}
      requirePrivate={requirePrivate}
      allowEmpty={allowEmpty}
      error={error}
      onChange={(next) => {
        last = next;
        setValue(next);
      }}
      {...(className === undefined ? {} : { className })}
      {...(inputClassName === undefined ? {} : { inputClassName })}
    />
  );
}

const ADDRESS: Ipv4Mode = { kind: Ipv4ModeKind.Address };
const NETWORK: Ipv4Mode = { kind: Ipv4ModeKind.Network, prefixes: [Ipv4Prefix.P24] };
const EITHER: Ipv4Mode = { kind: Ipv4ModeKind.Either, prefixes: [Ipv4Prefix.P24] };
const HOST_PORT: Ipv4Mode = { kind: Ipv4ModeKind.HostPort, port: Ipv4PortRule.Required };
const HOST_PORT_OPTIONAL: Ipv4Mode = { kind: Ipv4ModeKind.HostPort, port: Ipv4PortRule.Optional };
const EMPTY: Ipv4Value = { kind: Ipv4ValueKind.Empty };

function addressInput(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>("Address");
}

function portInput(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>("Port");
}

test("an address-only field emits one address and offers no prefix menu", () => {
  render(<Harness mode={ADDRESS} initial={EMPTY} />);

  assert.equal(screen.queryByLabelText("Prefix"), null);
  fireEvent.change(addressInput(), { target: { value: "192.168.1.50" } });

  assert.equal(addressInput().value, "192.168.1.50");
  assert.deepEqual(last, { kind: Ipv4ValueKind.Address, address: "192.168.1.50" });
  assert.equal(ipv4Wire(last), "192.168.1.50");
});

test("an address field says a range is a range and a netmask is a netmask", () => {
  render(<Harness mode={ADDRESS} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.0/24" } });
  assert.match(document.body.textContent ?? "", /That is a range; enter one address/);

  fireEvent.change(addressInput(), { target: { value: "255.255.255.0" } });
  assert.match(document.body.textContent ?? "", /That is a netmask, not a device address/);
});

test("a half-typed address stays quiet until blur", () => {
  render(<Harness mode={ADDRESS} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "192.168." } });
  assert.doesNotMatch(document.body.textContent ?? "", /Enter an IPv4 address/);

  fireEvent.blur(addressInput());
  assert.match(document.body.textContent ?? "", /Enter an IPv4 address/);
});

test("a required field says so; an optional one stays quiet", () => {
  const required = render(<Harness mode={ADDRESS} initial={EMPTY} />);
  assert.match(document.body.textContent ?? "", /A value is required/);
  required.unmount();

  render(<Harness mode={ADDRESS} initial={EMPTY} allowEmpty />);
  assert.doesNotMatch(document.body.textContent ?? "", /A value is required/);
});

test("requirePrivate refuses the address a typo makes public", () => {
  render(<Harness mode={ADDRESS} initial={EMPTY} requirePrivate />);

  fireEvent.change(addressInput(), { target: { value: "192.165.150.1" } });

  assert.match(document.body.textContent ?? "", /Only private networks can be scanned/);
  assert.equal(last?.kind, Ipv4ValueKind.Invalid);
});

test("either mode offers the /24 when a device address is typed", () => {
  render(<Harness mode={EITHER} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.1" } });
  assert.equal(last?.kind, Ipv4ValueKind.Address);

  fireEvent.click(screen.getByRole("button", { name: "Use 192.168.1.0/24" }));

  assert.equal(last?.kind, Ipv4ValueKind.Network);
  assert.equal(ipv4Wire(last), "192.168.1.0/24");
  assert.equal(document.querySelector("[data-ipv4-prefix]")?.textContent, "/24");
});

test("choosing whole network composes the address with the prefix and normalises on blur", () => {
  render(<Harness mode={EITHER} initial={EMPTY} />);

  fireEvent.click(screen.getByRole("button", { name: "Whole network" }));
  fireEvent.change(addressInput(), { target: { value: "192.168.1.1" } });

  assert.equal(last?.kind, Ipv4ValueKind.Network);
  assert.equal(ipv4Wire(last), "192.168.1.0/24");
  assert.equal(addressInput().value, "192.168.1.1", "the draft is not rewritten while typing");

  fireEvent.blur(addressInput());
  assert.equal(addressInput().value, "192.168.1.0", "blur shows the network address");
});

test("a network-only field never commits a bare address", () => {
  render(<Harness mode={NETWORK} initial={EMPTY} />);

  assert.equal(document.querySelector("[data-ipv4-prefix]")?.textContent, "/24");
  fireEvent.change(addressInput(), { target: { value: "10.0.0.7" } });

  assert.equal(last?.kind, Ipv4ValueKind.Network);
  assert.equal(ipv4Wire(last), "10.0.0.0/24");
});

test("a pasted CIDR adopts its prefix when the mode allows it", () => {
  render(<Harness mode={EITHER} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "10.20.30.0/24" } });

  assert.equal(last?.kind, Ipv4ValueKind.Network);
  assert.equal(ipv4Wire(last), "10.20.30.0/24");
  assert.equal(addressInput().value, "10.20.30.0");
  assert.equal(document.querySelector("[data-ipv4-prefix]")?.textContent, "/24");
});

test("changing the prefix recomputes the wire value", () => {
  render(
    <Harness
      mode={{ kind: Ipv4ModeKind.Network, prefixes: [Ipv4Prefix.P24, Ipv4Prefix.P25] }}
      initial={EMPTY}
    />,
  );

  fireEvent.change(addressInput(), { target: { value: "192.168.1.200" } });
  fireEvent.change(screen.getByLabelText("Prefix"), { target: { value: "25" } });

  assert.equal(last?.kind, Ipv4ValueKind.Network);
  assert.equal(ipv4Wire(last), "192.168.1.128/25");
});

test("a route error wins over the local parse message", () => {
  render(<Harness mode={ADDRESS} initial={EMPTY} error="The server refused this network." />);

  assert.match(document.body.textContent ?? "", /The server refused this network/);
});

test("styling hooks land on the wrapper and the input", () => {
  render(<Harness mode={ADDRESS} initial={EMPTY} className="wide-field" inputClassName="address-input" />);

  assert.ok(document.querySelector(".wide-field"), "the field wrapper carries the class");
  assert.ok(addressInput().classList.contains("address-input"), "the input carries its own class");
});

test("a host:port field emits the address and the port beside it", () => {
  render(<Harness mode={HOST_PORT} initial={EMPTY} />);

  assert.equal(screen.queryByLabelText("Prefix"), null);
  fireEvent.change(addressInput(), { target: { value: "192.168.1.5" } });
  assert.equal(last?.kind, Ipv4ValueKind.Invalid, "an address alone is not a service endpoint");

  fireEvent.change(portInput(), { target: { value: "8096" } });

  assert.equal(last?.kind, Ipv4ValueKind.HostPort);
  assert.equal(ipv4Wire(last), "192.168.1.5:8096");
  assert.equal(document.body.textContent?.includes("A port is required here."), false);
});

test("a required port says so; a port outside the range is refused", () => {
  render(<Harness mode={HOST_PORT} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "10.0.0.5" } });
  assert.match(document.body.textContent ?? "", /A port is required here/);

  fireEvent.change(portInput(), { target: { value: "70000" } });
  assert.match(document.body.textContent ?? "", /Enter a port from 1 to 65535/);
  assert.equal(last?.kind, Ipv4ValueKind.Invalid);

  fireEvent.change(portInput(), { target: { value: "0" } });
  assert.match(document.body.textContent ?? "", /Enter a port from 1 to 65535/);
});

test("an optional port may stay blank", () => {
  render(<Harness mode={HOST_PORT_OPTIONAL} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "10.0.0.5" } });

  assert.equal(last?.kind, Ipv4ValueKind.HostPort);
  assert.equal(ipv4Wire(last), "10.0.0.5");
  assert.equal(portInput().value, "");
});

test("pasting host:port fills both boxes", () => {
  render(<Harness mode={HOST_PORT} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.5:8096" } });

  assert.equal(addressInput().value, "192.168.1.5");
  assert.equal(portInput().value, "8096");
  assert.equal(ipv4Wire(last as Ipv4Value), "192.168.1.5:8096");
});

test("a host:port field keeps the private guard when asked", () => {
  render(<Harness mode={HOST_PORT} initial={EMPTY} requirePrivate />);

  fireEvent.change(addressInput(), { target: { value: "192.165.150.1" } });
  fireEvent.change(portInput(), { target: { value: "8096" } });

  assert.match(document.body.textContent ?? "", /Only private networks can be scanned/);
  assert.equal(last?.kind, Ipv4ValueKind.Invalid);
});
