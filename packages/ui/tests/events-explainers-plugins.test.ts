import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EVENT_TYPE,
  FACT_LABEL,
  explainEvent,
  eventClassOfType,
} from "../lib/events";
import { explainPlugins } from "../lib/events/explainers/plugins";
import type { EventRecord } from "../lib/types";

function pluginEvent(
  id: number,
  type: string,
  actor: string,
  payload: Record<string, unknown>,
): EventRecord {
  return {
    id,
    at: "2026-12-17T09:12:44.000Z",
    type,
    actor,
    mediaType: null,
    subjectKind: null,
    subjectId: null,
    runId: null,
    payload,
  };
}

const INSTALLED = pluginEvent(5201, EVENT_TYPE.pluginInstalled, "ui:local", {
  id: "score-gap",
  actor: "ui:local",
  manifestHash: "9f2c1c4e0b8a7d6f5e4d3c2b1a0918273645abcdef0123456789abcdef0123",
  folder: "score-gap",
});

const REMOVED_FORCED = pluginEvent(5202, EVENT_TYPE.pluginRemoved, "ui:local", {
  id: "score-gap",
  actor: "ui:local",
  manifestHash: "9f2c1c4e0b8a7d6f5e4d3c2b1a0918273645abcdef0123456789abcdef0123",
  folder: "score-gap",
  forced: true,
});

const CRASHED = pluginEvent(5203, EVENT_TYPE.pluginCrashed, "core:plugin-host", {
  id: "score-gap",
  code: "exit",
  reason: "the plugin exited with code 1",
});

const START_REFUSED = pluginEvent(
  5204,
  EVENT_TYPE.pluginStartRefused,
  "core:plugin-host",
  {
    id: "score-gap",
    code: "modified",
    reason: "plugin.json changed after activation; activate it again",
  },
);

const factValue = (
  explanation: ReturnType<typeof explainEvent>,
  label: string,
): string | undefined => explanation.facts.find((fact) => fact.label === label)?.value;

test("an install is explained as a plugin-state change with its folder and manifest hash", () => {
  const explanation = explainEvent(INSTALLED);
  assert.equal(explanation.classId, "plugins");
  assert.equal(explanation.subclass, "Plugin · lifecycle · installed");
  assert.match(explanation.title, /score-gap/);
  assert.match(explanation.title, /installed/);
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.equal(factValue(explanation, FACT_LABEL.pluginId), "score-gap");
  assert.equal(factValue(explanation, FACT_LABEL.folder), "score-gap");
  assert.equal(
    factValue(explanation, FACT_LABEL.manifestHash),
    "9f2c1c4e0b8a7d6f5e4d3c2b1a0918273645abcdef0123456789abcdef0123",
  );
  assert.equal(factValue(explanation, FACT_LABEL.changedBy), "ui:local");
  assert.equal(explanation.decision, null);
  assert.ok(explanation.actions.some((action) => action.href === "/plugins"));
});

test("a forced removal says it bypassed deactivation and records the forced flag", () => {
  const explanation = explainEvent(REMOVED_FORCED);
  assert.equal(explanation.subclass, "Plugin · lifecycle · removed");
  assert.match(explanation.title, /force-removed/);
  assert.match(explanation.explanation, /still active/);
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.equal(factValue(explanation, FACT_LABEL.forced), "yes");
});

test("a host failure surfaces the failure code and reason, separate from lifecycle changes", () => {
  const crashed = explainEvent(CRASHED);
  assert.equal(crashed.subclass, "Plugin · host · crashed");
  assert.match(crashed.title, /crashed/);
  assert.match(crashed.explanation, /process exited unexpectedly/);
  assert.doesNotMatch(crashed.explanation, /tailored explanation yet/);
  assert.equal(factValue(crashed, FACT_LABEL.code), "exit");
  assert.equal(factValue(crashed, FACT_LABEL.reason), "the plugin exited with code 1");
  assert.ok(crashed.actions.some((action) => action.href === "/plugins"));
  assert.ok(crashed.actions.some((action) => action.href === "/settings"));

  const refused = explainEvent(START_REFUSED);
  assert.equal(refused.subclass, "Plugin · host · start_refused");
  assert.match(refused.title, /start refused/);
  assert.match(refused.explanation, /no process running/);
  assert.equal(factValue(refused, FACT_LABEL.code), "modified");
  assert.equal(
    factValue(refused, FACT_LABEL.reason),
    "plugin.json changed after activation; activate it again",
  );
});

test("all nine plugin event types get tailored cards", () => {
  const fixtures: EventRecord[] = [
    INSTALLED,
    pluginEvent(5210, EVENT_TYPE.pluginActivated, "ui:local", {
      id: "score-gap",
      actor: "ui:local",
      manifestHash: "abc123",
      folder: "score-gap",
    }),
    pluginEvent(5211, EVENT_TYPE.pluginDeactivated, "ui:local", {
      id: "score-gap",
      actor: "ui:local",
      manifestHash: "abc123",
      folder: "score-gap",
    }),
    REMOVED_FORCED,
    pluginEvent(5212, EVENT_TYPE.pluginReady, "core:plugin-host", {
      id: "score-gap",
      code: null,
      reason: null,
    }),
    CRASHED,
    pluginEvent(5213, EVENT_TYPE.pluginDisabled, "core:plugin-host", {
      id: "score-gap",
      code: "crash-loop",
      reason: "the plugin exited twice inside the restart window",
    }),
    pluginEvent(5214, EVENT_TYPE.pluginStopped, "core:plugin-host", {
      id: "score-gap",
      code: null,
      reason: null,
    }),
    START_REFUSED,
  ];
  const titles = new Set<string>();
  for (const fixture of fixtures) {
    const explanation = explainEvent(fixture);
    assert.equal(explanation.classId, "plugins", fixture.type);
    assert.doesNotMatch(explanation.explanation, /tailored explanation yet/, fixture.type);
    assert.ok(explanation.title.length > 0, fixture.type);
    titles.add(explanation.title);
  }
  assert.equal(titles.size, fixtures.length);
});

test("an unrelated type inside the plugin family falls back instead of guessing", () => {
  const unknown = pluginEvent(5220, "plugin.future_event", "core:plugin-host", {
    id: "score-gap",
    note: "unknown",
  });
  const explanation = explainPlugins(unknown, unknown.payload, eventClassOfType(unknown.type));
  assert.match(explanation.explanation, /tailored explanation yet/);
});
