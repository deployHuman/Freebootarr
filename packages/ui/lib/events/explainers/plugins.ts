import { PLUGINS_ACTION, SETTINGS_ACTION } from "../actions";
import { EVENT_AREA, EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asText } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

const PLUGIN_EVENTS: ReadonlySet<string> = new Set([
  EVENT_TYPE.pluginInstalled,
  EVENT_TYPE.pluginActivated,
  EVENT_TYPE.pluginDeactivated,
  EVENT_TYPE.pluginRemoved,
  EVENT_TYPE.pluginReady,
  EVENT_TYPE.pluginCrashed,
  EVENT_TYPE.pluginDisabled,
  EVENT_TYPE.pluginStopped,
  EVENT_TYPE.pluginStartRefused,
]);

const HOST_EVENTS: ReadonlySet<string> = new Set([
  EVENT_TYPE.pluginReady,
  EVENT_TYPE.pluginCrashed,
  EVENT_TYPE.pluginDisabled,
  EVENT_TYPE.pluginStopped,
  EVENT_TYPE.pluginStartRefused,
]);

interface PluginNarrative {
  readonly verb: string;
  readonly explanation: string;
}

export const explainPlugins: EventExplainer = (event, payload, eventClass) => {
  if (!PLUGIN_EVENTS.has(event.type)) {
    return explainFallback(event, payload, eventClass);
  }

  const pluginId =
    asText(payload.pluginId) ?? asText(payload.id) ?? event.subjectId;
  const folder = asText(payload.folder);
  const manifestHash = asText(payload.manifestHash);
  const code = asText(payload.code);
  const reason = asText(payload.reason);
  const forced =
    typeof payload.forced === "boolean" ? payload.forced : null;
  const isHostEvent = HOST_EVENTS.has(event.type);
  const narrative = pluginNarrative(event.type, code, forced);
  const suffix = pluginTypeSuffix(event.type);
  const subject = pluginId === null ? "Plugin" : `Plugin “${pluginId}”`;

  const facts = new EventFacts();
  facts.add(FACT_LABEL.pluginId, pluginId, true);
  if (isHostEvent) {
    facts
      .add(FACT_LABEL.code, code, true)
      .add(FACT_LABEL.reason, reason);
  } else {
    facts
      .add(FACT_LABEL.folder, folder, true)
      .add(FACT_LABEL.manifestHash, manifestHash, true)
      .addBoolean(FACT_LABEL.forced, forced)
      .add(FACT_LABEL.changedBy, asText(payload.actor) ?? event.actor);
  }

  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: `Plugin · ${isHostEvent ? "host" : "lifecycle"} · ${suffix}`,
    title: `${subject} ${narrative.verb}`,
    explanation: narrative.explanation,
    facts: facts.toArray(),
    actions: isHostEvent ? [PLUGINS_ACTION, SETTINGS_ACTION] : [PLUGINS_ACTION],
    decision: null,
  };
};

function pluginTypeSuffix(type: string): string {
  const prefix = `${EVENT_AREA.plugin}.`;
  return type.startsWith(prefix) ? type.slice(prefix.length) : type;
}

function pluginNarrative(
  type: string,
  code: string | null,
  forced: boolean | null,
): PluginNarrative {
  switch (type) {
    case EVENT_TYPE.pluginInstalled:
      return {
        verb: "installed",
        explanation:
          "A plugin folder was recorded in plugin state. It starts disabled and runs nothing until it is activated and passes the manifest checks.",
      };
    case EVENT_TYPE.pluginActivated:
      return {
        verb: "activated",
        explanation:
          "The plugin manifest was re-read, hashed and checked by static analysis, so its declared grants are live and the host may start it.",
      };
    case EVENT_TYPE.pluginDeactivated:
      return {
        verb: "deactivated",
        explanation:
          "The plugin was switched off in plugin state. Its grants no longer apply and the host will not start it until it is activated again.",
      };
    case EVENT_TYPE.pluginRemoved:
      return forced === true
        ? {
            verb: "force-removed",
            explanation:
              "The plugin was removed while still active: its state record and folder were deleted without deactivating it first.",
          }
        : {
            verb: "removed",
            explanation:
              "The plugin's state record and folder were deleted. It will not load again unless it is installed anew.",
          };
    case EVENT_TYPE.pluginReady:
      return {
        verb: "ready",
        explanation:
          "The plugin host started the plugin process, which completed the handshake and registered its contributions, so it can now serve requests.",
      };
    case EVENT_TYPE.pluginCrashed:
      return {
        verb: "crashed",
        explanation:
          "The plugin process exited unexpectedly while registered. The host schedules a restart; a second failure inside the restart window disables the plugin.",
      };
    case EVENT_TYPE.pluginDisabled:
      return code === "crash-loop"
        ? {
            verb: "disabled by host",
            explanation:
              "The plugin failed again inside the restart window, so the host stopped restarting it and deactivated it in plugin state until it is activated again.",
          }
        : {
            verb: "disabled by host",
            explanation:
              "The host stopped the plugin after a failure and deactivated it in plugin state, so it stays off until it is activated again.",
          };
    case EVENT_TYPE.pluginStopped:
      return {
        verb: "stopped",
        explanation:
          "The running plugin process was stopped on request. It no longer serves requests until it is started again.",
      };
    case EVENT_TYPE.pluginStartRefused:
      return {
        verb: "start refused",
        explanation:
          "The plugin host refused to start the plugin and left no process running. The code and reason below say what preflight or the handshake reported.",
      };
    default:
      return {
        verb: "changed",
        explanation: "A plugin lifecycle record changed.",
      };
  }
}
