import { asNumber, asRecord, asText } from "../values";
import type { EventDecisionHint } from "./types";

export { asNumber, asRecord, asText } from "../values";

export function asNumberRecord(value: unknown): Record<string, number> | null {
  const record = asRecord(value);
  if (record === null) return null;
  const numbers: Record<string, number> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === "number" && Number.isFinite(entry)) numbers[key] = entry;
  }
  return Object.keys(numbers).length === 0 ? null : numbers;
}

export function capitalise(value: string): string {
  const first = value.charAt(0);
  return first.length === 0 ? value : `${first.toUpperCase()}${value.slice(1)}`;
}

export function humanise(value: string): string {
  return value.replace(/[._-]+/g, " ").trim();
}

export function wordList(value: string): string {
  return value
    .split(/[._-]+/)
    .filter((part) => part.length > 0)
    .map(capitalise)
    .join(" ");
}

export function formatScore(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

export function formatEventCount(count: number): string {
  return `${count} event${count === 1 ? "" : "s"}`;
}

export function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return "(empty)";
  if (typeof value === "string") return value.length === 0 ? "(blank)" : value;
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : formatScore(value);
  if (typeof value === "boolean") return value ? "on" : "off";
  if (Array.isArray(value)) return value.length === 0 ? "(none)" : value.map(formatScalar).join(", ");
  const record = asRecord(value);
  if (record !== null) {
    const entries = Object.entries(record);
    if (entries.length === 0) return "(none)";
    return entries.map(([key, entry]) => `${key}: ${formatScalar(entry)}`).join(", ");
  }
  if (typeof value === "bigint") return String(value);
  if (typeof value === "symbol") return value.toString();
  return "(unreadable)";
}

export function formatDurationMs(value: number): string {
  if (value < 1000) return `${Math.round(value)} ms`;
  const seconds = value / 1000;
  return `${Math.round(seconds * 10) / 10} s`;
}

export function reasonMessages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const messages: string[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const message = asText(record?.message);
    if (message !== null) messages.push(message);
  }
  return messages;
}

export function decisionHint(payload: Record<string, unknown>): EventDecisionHint | null {
  const id = asNumber(payload.decisionId);
  if (id === null || !Number.isInteger(id) || id < 1) return null;
  return {
    id,
    reason: asText(payload.reason),
    components: asNumberRecord(payload.components),
  };
}

export function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}
