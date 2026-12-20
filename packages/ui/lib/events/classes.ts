import { EVENT_AREA, EVENT_CLASS_ID } from "./constants";

const SYSTEM_CLASS = {
  id: EVENT_CLASS_ID.system,
  label: "System",
  description: "Setup, recovery and event-log cleanup.",
} as const;

export const EVENT_CLASSES = [
  { id: EVENT_CLASS_ID.decisions, label: "Decisions", description: "What Freebootarr evaluated and chose." },
  { id: EVENT_CLASS_ID.wanted, label: "Wanted list", description: "Items it is trying to acquire." },
  { id: EVENT_CLASS_ID.jobs, label: "Jobs", description: "Scheduled work, failures and unusual attempts." },
  { id: EVENT_CLASS_ID.library, label: "Library", description: "Scans, adoption, metadata and organising." },
  { id: EVENT_CLASS_ID.imports, label: "Imports", description: "Finished downloads entering the library." },
  { id: EVENT_CLASS_ID.downloads, label: "Downloads", description: "Releases sent to download clients." },
  { id: EVENT_CLASS_ID.settings, label: "Settings", description: "Configuration changes." },
  { id: EVENT_CLASS_ID.providers, label: "Providers", description: "Indexer and download-client records." },
  { id: EVENT_CLASS_ID.access, label: "Access", description: "Tokens and request guards." },
  { id: EVENT_CLASS_ID.taste, label: "Taste", description: "Preferred genres and artists." },
  { id: EVENT_CLASS_ID.notifications, label: "Notifications", description: "Webhook delivery." },
  { id: EVENT_CLASS_ID.plugins, label: "Plugins", description: "Plugin lifecycle." },
  SYSTEM_CLASS,
] as const;

export type EventClassId = (typeof EVENT_CLASSES)[number]["id"];
export type EventClass = (typeof EVENT_CLASSES)[number];

const CLASS_BY_ID = new Map<string, EventClass>(
  EVENT_CLASSES.map((entry) => [entry.id, entry]),
);

const CLASS_BY_AREA: Readonly<Record<string, EventClassId>> = {
  [EVENT_AREA.decision]: EVENT_CLASS_ID.decisions,
  [EVENT_AREA.discover]: EVENT_CLASS_ID.decisions,
  [EVENT_AREA.wanted]: EVENT_CLASS_ID.wanted,
  [EVENT_AREA.job]: EVENT_CLASS_ID.jobs,
  [EVENT_AREA.library]: EVENT_CLASS_ID.library,
  [EVENT_AREA.media]: EVENT_CLASS_ID.library,
  [EVENT_AREA.import]: EVENT_CLASS_ID.imports,
  [EVENT_AREA.grab]: EVENT_CLASS_ID.downloads,
  [EVENT_AREA.acquisition]: EVENT_CLASS_ID.downloads,
  [EVENT_AREA.settings]: EVENT_CLASS_ID.settings,
  [EVENT_AREA.provider]: EVENT_CLASS_ID.providers,
  [EVENT_AREA.auth]: EVENT_CLASS_ID.access,
  [EVENT_AREA.compat]: EVENT_CLASS_ID.access,
  [EVENT_AREA.taste]: EVENT_CLASS_ID.taste,
  [EVENT_AREA.notifications]: EVENT_CLASS_ID.notifications,
  [EVENT_AREA.plugin]: EVENT_CLASS_ID.plugins,
  [EVENT_AREA.plugins]: EVENT_CLASS_ID.plugins,
};

export function eventClassOf(type: string): EventClassId {
  const area = type.split(".", 1)[0] ?? "";
  return CLASS_BY_AREA[area] ?? EVENT_CLASS_ID.system;
}

export function eventClassOfType(type: string): EventClass {
  return CLASS_BY_ID.get(eventClassOf(type)) ?? SYSTEM_CLASS;
}

/** One home for a class's display label, for cards and form options alike. */
export function eventClassLabel(id: string): string {
  return CLASS_BY_ID.get(id)?.label ?? id;
}
