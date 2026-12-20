import "./dom";

import React, { useState } from "react";

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ServiceAddressField } from "../components/controls/ServiceAddressField";
import { Ipv4PortRule } from "../lib/ipv4.js";
import {
  SERVICE_ADDRESS_URL,
  ServiceAddressModeKind,
  ServiceAddressValueKind,
  serviceAddressWire,
  type ServiceAddressMode,
  type ServiceAddressValue,
} from "../lib/serviceAddress.js";

let last: ServiceAddressValue | null = null;

afterEach(() => {
  cleanup();
  last = null;
});

function Harness({
  mode,
  initial,
  allowEmpty = false,
  error = null,
}: {
  mode: ServiceAddressMode;
  initial: ServiceAddressValue;
  allowEmpty?: boolean;
  error?: string | null;
}) {
  const [value, setValue] = useState<ServiceAddressValue>(initial);
  return (
    <ServiceAddressField
      label="Service"
      mode={mode}
      value={value}
      allowEmpty={allowEmpty}
      error={error}
      onChange={(next) => {
        last = next;
        setValue(next);
      }}
    />
  );
}

const HOST_PORT: ServiceAddressMode = {
  kind: ServiceAddressModeKind.HostPort,
  port: Ipv4PortRule.Required,
};
const EMPTY: ServiceAddressValue = { kind: ServiceAddressValueKind.Empty };

function addressInput(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>("Address");
}

function portInput(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>("Port");
}

function pathInput(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>("Path");
}

test("a URL field offers a scheme, an address, a port and a path", () => {
  render(<Harness mode={SERVICE_ADDRESS_URL} initial={EMPTY} />);

  assert.equal(screen.getByLabelText<HTMLSelectElement>("Scheme").value, "http");
  assert.equal(addressInput().value, "");
  assert.equal(portInput().value, "");
  assert.equal(pathInput().value, "");

  fireEvent.change(addressInput(), { target: { value: "nas.local" } });

  assert.equal(last?.kind, ServiceAddressValueKind.Url);
  assert.equal(serviceAddressWire(last), "http://nas.local");
});

test("an IPv4 literal and a DNS name are equally at home", () => {
  render(<Harness mode={SERVICE_ADDRESS_URL} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.50" } });
  fireEvent.change(portInput(), { target: { value: "8096" } });
  assert.equal(serviceAddressWire(last as ServiceAddressValue), "http://192.168.1.50:8096");

  fireEvent.change(addressInput(), { target: { value: "jellyfin.lan" } });
  assert.equal(serviceAddressWire(last as ServiceAddressValue), "http://jellyfin.lan:8096");
});

test("a partial address is refused once the field loses focus", () => {
  render(<Harness mode={SERVICE_ADDRESS_URL} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1" } });
  assert.doesNotMatch(document.body.textContent ?? "", /IPv4 address or a name/);

  fireEvent.blur(addressInput());
  assert.match(document.body.textContent ?? "", /IPv4 address or a name/);
  assert.equal(last?.kind, ServiceAddressValueKind.Invalid);
});

test("pasting a full URL fills the scheme, address and path boxes", () => {
  render(<Harness mode={SERVICE_ADDRESS_URL} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "https://qbt.lan/prefix" } });

  assert.equal(screen.getByLabelText<HTMLSelectElement>("Scheme").value, "https");
  assert.equal(addressInput().value, "qbt.lan");
  assert.equal(pathInput().value, "/prefix");
  assert.equal(serviceAddressWire(last as ServiceAddressValue), "https://qbt.lan/prefix");
});

test("a path without a slash is named as a path problem", () => {
  render(<Harness mode={SERVICE_ADDRESS_URL} initial={EMPTY} />);

  fireEvent.change(addressInput(), { target: { value: "nas.local" } });
  fireEvent.change(pathInput(), { target: { value: "api" } });

  assert.match(document.body.textContent ?? "", /Start the path with \//);
  assert.equal(last?.kind, ServiceAddressValueKind.Invalid);
});

test("a required port is enforced and an optional one may stay blank", () => {
  const required = render(<Harness mode={HOST_PORT} initial={EMPTY} />);
  fireEvent.change(addressInput(), { target: { value: "nas.local" } });
  assert.match(document.body.textContent ?? "", /A port is required here/);
  required.unmount();

  render(<Harness mode={SERVICE_ADDRESS_URL} initial={EMPTY} />);
  fireEvent.change(addressInput(), { target: { value: "nas.local" } });
  assert.equal(last?.kind, ServiceAddressValueKind.Url);
  assert.equal(serviceAddressWire(last), "http://nas.local");
});

test("a host:port field has no scheme or path boxes", () => {
  render(<Harness mode={HOST_PORT} initial={EMPTY} />);

  assert.equal(screen.queryByLabelText("Scheme"), null);
  assert.equal(screen.queryByLabelText("Path"), null);
});

test("a required value says so; an optional one stays quiet", () => {
  const required = render(<Harness mode={SERVICE_ADDRESS_URL} initial={EMPTY} />);
  assert.match(document.body.textContent ?? "", /A value is required/);
  required.unmount();

  render(<Harness mode={SERVICE_ADDRESS_URL} initial={EMPTY} allowEmpty />);
  assert.doesNotMatch(document.body.textContent ?? "", /A value is required/);
});

test("a route error wins over the local parse message", () => {
  render(
    <Harness
      mode={SERVICE_ADDRESS_URL}
      initial={EMPTY}
      error="The server refused this address."
    />,
  );

  assert.match(document.body.textContent ?? "", /The server refused this address/);
});
