import { test } from "node:test";
import assert from "node:assert/strict";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Badge,
  Card,
  Empty,
  ErrorNote,
  Field,
  KeyValue,
  Meter,
  OutcomeBadge,
  PageIntro,
  Planned,
  Stat,
  StatusBadge,
  formatDate,
  formatRelative,
  pretty,
} from "../components/ui";
import { FIXED_NOW, freezeNow } from "./support";

import React from "react";

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

test("Badge carries the tone class the components own", () => {
  assert.equal(render(<Badge tone="rejected">rejected</Badge>), '<span class="badge rejected">rejected</span>');
});

test("OutcomeBadge maps every outcome to its tone and its readable label", () => {
  const cases = [
    ["published", "published"],
    ["below_floor", "below floor"],
    ["approved", "approved"],
    ["deferred", "deferred"],
    ["rejected", "rejected"],
  ] as const;

  for (const [outcome, label] of cases) {
    const markup = render(<OutcomeBadge outcome={outcome} />);
    assert.match(markup, new RegExp(`class="badge ${outcome}"`));
    assert.ok(markup.includes(`>${label}<`), `${outcome} should read "${label}"`);
  }
});

test("StatusBadge uses the feature status as its tone", () => {
  assert.match(render(<StatusBadge status="partial" />), /class="badge partial">partial</);
});

test("Meter renders a percentage width for a value inside the range", () => {
  const markup = render(<Meter label="Quality" value={25} max={100} suffix="1/4" />);

  assert.match(markup, /width:25%/);
  assert.ok(markup.includes('class="meter-value">1/4<'));
  assert.ok(markup.includes("Quality"));
});

test("Meter reaches 100% at the maximum and falls back to 0% for a zero maximum", () => {
  assert.match(render(<Meter label="Floor" value={100} max={100} />), /width:100%/);
  assert.match(render(<Meter label="Empty" value={5} max={0} />), /width:0%/);
});

test("Meter keeps a visible sliver at zero instead of collapsing", () => {
  // The implementation floors the width at 2%; a strict 0% bar is invisible on
  // a dark card. Recorded as the contract, not as an accident.
  assert.match(render(<Meter label="Zero" value={0} max={100} />), /width:2%/);
});

test("Meter prints the raw value when there is no suffix", () => {
  assert.match(render(<Meter label="Raw" value={7} max={10} />), /class="meter-value">7</);
});

test("Planned always renders its status, body, blocker and design rows", () => {
  const markup = render(
    <Planned title="Library" blockedBy="release model" doc="docs/reference/storage.md">
      ownership needs the release model first
    </Planned>,
  );

  assert.match(markup, /class="planned-panel"/);
  assert.ok(markup.includes(">Library<"));
  assert.ok(markup.includes(">planned<"));
  assert.ok(markup.includes("ownership needs the release model first"));
  assert.ok(markup.includes(">Blocked by<"));
  assert.ok(markup.includes(">release model<"));
  assert.ok(markup.includes(">Design<"));
  assert.ok(markup.includes("docs/reference/storage.md"));
});

test("Planned with a design but no blockedBy renders no Blocked-by row", () => {
  const markup = render(
    <Planned title="Tokens" doc="docs/reference/access-and-tokens.md" status="partial">
      the token model
    </Planned>,
  );

  assert.ok(!markup.includes("Blocked by"), "no blocker was passed, so no row may appear");
  assert.match(markup, /class="badge partial">partial</);
  assert.ok(markup.includes(">Design<"));
  assert.ok(markup.includes("docs/reference/access-and-tokens.md"));
});

test("Planned without a blocker or a design renders only the panel and body", () => {
  const markup = render(<Planned title="Wanted">nothing yet</Planned>);

  assert.match(markup, /class="planned-panel"/);
  assert.ok(!markup.includes("planned-meta"));
  assert.ok(!markup.includes("Blocked by"));
  assert.ok(!markup.includes("Design"));
});

test("Stat renders the label, value, hint and tone", () => {
  const markup = render(<Stat label="Rejected" value={12} hint="kept in the record" tone="red" />);

  assert.ok(markup.includes(">Rejected<"));
  assert.ok(markup.includes(">12<"));
  assert.ok(markup.includes("kept in the record"));
  assert.match(markup, /color:var\(--red\)/);
});

test("Empty renders its title and optional body", () => {
  const markup = render(<Empty title="Nothing here">widen the filters</Empty>);

  assert.ok(markup.includes(">Nothing here<"));
  assert.ok(markup.includes("widen the filters"));
});

test("ErrorNote renders its children", () => {
  const markup = render(<ErrorNote>the API said no</ErrorNote>);

  assert.match(markup, /class="error-note"/);
  assert.ok(markup.includes("the API said no"));
});

test("KeyValue renders every pair in order", () => {
  const markup = render(
    <KeyValue
      items={[
        ["Domain", "music.release"],
        ["Media", "music"],
      ]}
    />,
  );

  const domain = markup.indexOf(">Domain<");
  const media = markup.indexOf(">Media<");
  assert.ok(domain >= 0 && media > domain);
  assert.ok(markup.includes(">music.release<"));
});

test("Field renders its label, control and hint", () => {
  const markup = render(
    <Field label="Target id" hint="a reference">
      <input className="input" defaultValue="abc" />
    </Field>,
  );

  assert.ok(markup.includes(">Target id<"));
  assert.ok(markup.includes(">a reference<"));
  assert.match(markup, /<input class="input" value="abc"\/>/);
});

test("PageIntro renders as a paragraph", () => {
  assert.equal(render(<PageIntro>read this first</PageIntro>), '<p class="page-intro">read this first</p>');
});

test("Card with a title renders the header, subtitle and actions", () => {
  const markup = render(
    <Card title="Definitions" subtitle="seeded tags" actions={<button type="button">Sweep</button>}>
      rows
    </Card>,
  );

  assert.match(markup, /class="card"/);
  assert.ok(markup.includes(">Definitions<"));
  assert.ok(markup.includes(">seeded tags<"));
  assert.ok(markup.includes(">Sweep<"));
  assert.ok(markup.includes("rows"));
});

test("Card without a title renders no header and drops actions", () => {
  const markup = render(<Card actions={<span>ignored</span>}>body only</Card>);

  assert.ok(markup.includes("body only"));
  assert.ok(!markup.includes("card-head"));
  assert.ok(!markup.includes("ignored"));
});

test("formatDate renders null, invalid input and a real date", () => {
  assert.equal(formatDate(null), "—");
  assert.equal(formatDate("not a date"), "not a date");

  const formatted = formatDate("2026-06-15T08:30:00.000Z");
  assert.match(formatted, /2026/);
  assert.ok(!formatted.includes("NaN"));
});

test("formatRelative is deterministic against a frozen clock", () => {
  const restore = freezeNow();
  try {
    assert.equal(formatRelative(null), "never");
    assert.equal(formatRelative("not a date"), "not a date");
    assert.equal(formatRelative(new Date(FIXED_NOW - 30_000).toISOString()), "just now");
    assert.equal(formatRelative(new Date(FIXED_NOW - 5 * 60_000).toISOString()), "5m ago");
    assert.equal(formatRelative(new Date(FIXED_NOW - 3 * 3_600_000).toISOString()), "3h ago");
    assert.equal(formatRelative(new Date(FIXED_NOW - 2 * 86_400_000).toISOString()), "2d ago");
  } finally {
    restore();
  }
});

test("pretty writes indented JSON", () => {
  assert.equal(pretty({ a: 1, b: [2] }), '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}');
});
