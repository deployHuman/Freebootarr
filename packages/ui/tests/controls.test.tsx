import "./dom";

import React from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SettingControl, type ControlSetting } from "../components/controls/SettingControl";
import { MbidListEditor } from "../components/controls/MbidListEditor";

afterEach(cleanup);

const MBID = "11111111-2222-3333-4444-555555555555";

function setting(overrides: Partial<ControlSetting>): ControlSetting {
  return { key: "test.key", kind: "text", ...overrides };
}

test("a boolean is a switch with aria-checked, not a text field", () => {
  let next: unknown;
  render(
    <SettingControl
      setting={setting({ key: "auth.enabled", kind: "boolean" })}
      value={false}
      onChange={(value) => {
        next = value;
      }}
    />,
  );

  const toggle = screen.getByRole("switch");
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  fireEvent.click(toggle);
  assert.equal(next, true);
});

test("an enum offers exactly the allowed values", () => {
  let next: unknown;
  render(
    <SettingControl
      setting={setting({ key: "import.mode", kind: "enum", values: ["dry-run", "apply"] })}
      value="dry-run"
      onChange={(value) => {
        next = value;
      }}
    />,
  );

  const select = screen.getByRole<HTMLSelectElement>("combobox");
  assert.deepEqual([...select.options].map((option) => option.value), ["dry-run", "apply"]);
  fireEvent.change(select, { target: { value: "apply" } });
  assert.equal(next, "apply");
});

test("a bounded number keeps the page's half-typed text and reports its value", () => {
  let next: unknown;
  let text: string | undefined;
  render(
    <SettingControl
      setting={setting({ key: "min_score", kind: "number", min: 0, max: 10, unit: "multiplier" })}
      value={0.15}
      onChange={(value, raw) => {
        next = value;
        text = raw;
      }}
    />,
  );

  const input = screen.getByRole<HTMLInputElement>("textbox");
  assert.equal(input.inputMode, "decimal");
  const describedId = input.getAttribute("aria-describedby") ?? "";
  assert.ok(describedId.length > 0, "the bounds are associated with the input");
  assert.match(document.getElementById(describedId)?.textContent ?? "", /0–10/);
  fireEvent.change(input, { target: { value: "0." } });
  assert.equal(text, "0.");
  fireEvent.change(input, { target: { value: "0.25" } });
  assert.equal(next, 0.25);
});

test("a genre list canonicalises and returns the whole array", () => {
  let next: unknown;
  render(
    <SettingControl
      setting={setting({ key: "extra_genres", kind: "list", itemKind: "genre" })}
      value={["ambient"]}
      onChange={(value) => {
        next = value;
      }}
    />,
  );

  fireEvent.change(screen.getByPlaceholderText("Add a value"), {
    target: { value: "Doom Metal" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  assert.deepEqual(next, ["ambient", "doom metal"]);
});

test("a map is rows and returns the whole object", () => {
  let next: unknown;
  render(
    <SettingControl
      setting={setting({ key: "preferred_genres", kind: "map", itemKind: "number", opaque: true })}
      value={{ metal: 4 }}
      onChange={(value) => {
        next = value;
      }}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Add row" }));
  fireEvent.change(screen.getByLabelText("Key 2"), { target: { value: "ambient" } });
  fireEvent.change(screen.getByLabelText("Value for ambient"), { target: { value: "1.5" } });
  assert.deepEqual(next, { metal: 4, ambient: 1.5 });
});

test("an MBID list stores ids, including a pasted one", () => {
  let next: unknown;
  render(<MbidListEditor label="Seed artists" ids={[]} onChange={(ids) => { next = ids; }} />);

  fireEvent.change(screen.getByPlaceholderText("8-4-4-4-12 hex MusicBrainz id"), {
    target: { value: MBID },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add id" }));
  assert.deepEqual(next, [MBID]);
});


test("a duration is entered in a readable unit and reported in the stored unit", () => {
  let next: unknown;
  let nextText: string | undefined;
  let nextUnit: string | undefined;
  render(
    <SettingControl
      setting={setting({
        key: "jobs.rss_sync_interval_seconds",
        label: "RSS sync interval",
        kind: "number",
        min: 60,
        max: 86_400,
        unit: "seconds",
      })}
      value={900}
      onChange={(value, raw, unit) => {
        next = value;
        nextText = raw;
        nextUnit = unit;
      }}
    />,
  );

  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "RSS sync interval" });
  const unit = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "RSS sync interval unit",
  });
  assert.equal(input.value, "15");
  assert.equal(unit.value, "minutes");
  assert.deepEqual(
    [...unit.options].map((option) => option.value),
    ["seconds", "minutes", "hours", "days"],
  );
  const described = document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
  assert.match(described, /Stored as 900 seconds/);
  assert.match(described, /Allowed: 1 minute – 1 day/);

  fireEvent.change(input, { target: { value: "3" } });
  assert.equal(next, 180);
  assert.equal(nextText, "3");
  assert.equal(nextUnit, "minutes");
});

test("a duration's unit selector keeps the value and a preset picks a day or a week", () => {
  const calls: unknown[] = [];
  render(
    <SettingControl
      setting={setting({
        key: "recovery.retention_days",
        label: "Recovery retention",
        kind: "integer",
        min: 0,
        max: 3_650,
        unit: "days",
      })}
      value={14}
      onChange={(value, raw, unit) => calls.push({ value, raw, unit })}
    />,
  );

  const unit = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Recovery retention unit",
  });
  assert.equal(unit.value, "weeks");
  fireEvent.change(unit, { target: { value: "days" } });
  assert.deepEqual(calls.pop(), { value: 14, raw: "14", unit: "days" });

  fireEvent.click(screen.getByRole("button", { name: "3 days" }));
  assert.deepEqual(calls.pop(), { value: 3, raw: "3", unit: "days" });
  fireEvent.click(screen.getByRole("button", { name: "1 week" }));
  assert.deepEqual(calls.pop(), { value: 7, raw: "1", unit: "weeks" });
});
