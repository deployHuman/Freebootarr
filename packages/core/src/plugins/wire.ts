/**
 * The plugin wire: newline-delimited JSON over a plugin's stdin and stdout.
 *
 * One line is one message, and every message carries an `id` and a `type`, so
 * neither side ever has to guess what it is reading. The envelope is strict in
 * the same way the manifest is strict: an unknown type, an unknown field or a
 * missing field is an error naming its path, never a message that is silently
 * ignored. A plugin that speaks a dialect the host does not know is broken, not
 * merely newer.
 *
 * Size is checked before parsing. A line over `MAX_MESSAGE_BYTES` is refused by
 * byte count, so a hostile or runaway plugin cannot make the host allocate a
 * document it will then reject. The reader enforces the same cap while it is
 * still accumulating an unterminated line, so the cap holds even when the
 * newline never arrives.
 *
 * This module is the contract, not the policy: it validates shapes. Identity,
 * declared media types and component ownership are checked by the host against
 * the manifest, because only the host holds the manifest.
 */

import { isGate, isMediaType, type MediaType } from "../domain.js";
import type { RaterResult, ReasonInput, Severity } from "../engine/types.js";
import { PLUGIN_LOG_LEVELS, type PluginLogLevel } from "./context.js";
import {
  PLUGIN_CAPABILITY_KEYS,
  POLICY_KINDS,
  isPluginId,
  type PluginCapabilities,
  type PolicyKind,
} from "./manifest.js";
import { recordField, rejectUnknownFields } from "./fields.js";
import { isPositiveInteger } from "../validators.js";

/** The largest single message either side may send, in UTF-8 bytes. */
export const MAX_MESSAGE_BYTES = 256 * 1024;

export const MESSAGE_TYPES = [
  "hello",
  "ready",
  "register",
  "request",
  "response",
  "event",
  "log",
  "error",
] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

/** Messages only a plugin may send. */
export const PLUGIN_MESSAGE_TYPES: readonly MessageType[] = [
  "ready",
  "register",
  "response",
  "log",
  "error",
];

export type PolicyOperation = "rate" | "score" | "validate";

export const POLICY_OPERATIONS = ["rate", "score", "validate"] as const;

export interface RaterDescriptor {
  readonly kind: "rater";
  /** Must equal the manifest id: identity comes from the manifest, not the code. */
  readonly id: string;
  /** Registration version, a positive integer; a stored rank names it. */
  readonly version: number;
  readonly mediaType: MediaType;
  readonly priority?: number | undefined;
  /** Ordinal ladder, best first; rank 0 is the top step. */
  readonly ladder: readonly string[];
}

export interface ScorerDescriptor {
  readonly kind: "scorer";
  readonly id: string;
  readonly version: number;
  readonly mediaType: MediaType;
  readonly priority?: number | undefined;
  /** The one component this scorer owns, declared in the manifest. */
  readonly component: string;
}

export interface ValidatorDescriptor {
  readonly kind: "validator";
  readonly id: string;
  readonly version: number;
  readonly mediaType: MediaType;
  readonly priority?: number | undefined;
}

export type PolicyDescriptor = RaterDescriptor | ScorerDescriptor | ValidatorDescriptor;

export interface HelloMessage {
  readonly id: string;
  readonly type: "hello";
  readonly manifestId: string;
  readonly coreApi: number;
  readonly grants: PluginCapabilities;
}

export interface ReadyMessage {
  readonly id: string;
  readonly type: "ready";
}

export interface RegisterMessage {
  readonly id: string;
  readonly type: "register";
  readonly contributions: readonly PolicyDescriptor[];
}

export interface RequestMessage {
  readonly id: string;
  readonly type: "request";
  readonly operation: PolicyOperation;
  readonly mediaType: MediaType;
  /** Present for `score`, absent for `rate` and `validate`. */
  readonly component?: string;
  readonly candidate: unknown;
}

export interface ResponseOkMessage {
  readonly id: string;
  readonly type: "response";
  readonly replyTo: string;
  readonly ok: true;
  readonly result: unknown;
}

export interface ResponseErrorMessage {
  readonly id: string;
  readonly type: "response";
  readonly replyTo: string;
  readonly ok: false;
  readonly error: {
    readonly message: string;
    readonly code?: string;
  };
}

export type ResponseMessage = ResponseOkMessage | ResponseErrorMessage;

export interface EventMessage {
  readonly id: string;
  readonly type: "event";
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

export interface LogMessage {
  readonly id: string;
  readonly type: "log";
  readonly level: PluginLogLevel;
  readonly message: string;
}

export interface ErrorMessage {
  readonly id: string;
  readonly type: "error";
  readonly message: string;
  readonly code?: string;
  readonly path?: string;
}

export type PluginMessage =
  | HelloMessage
  | ReadyMessage
  | RegisterMessage
  | RequestMessage
  | ResponseMessage
  | EventMessage
  | LogMessage
  | ErrorMessage;

export class PluginWireError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "PluginWireError";
    this.path = path;
  }
}

function fail(path: string, message: string): never {
  throw new PluginWireError(path, message);
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(path, "must be a non-empty string");
  }
  return value;
}

function present(
  value: Record<string, unknown>,
  key: string,
  path: string,
): unknown {
  if (!Object.hasOwn(value, key)) fail(`${path}.${key}`, "is required");
  return value[key];
}

function positiveInteger(value: unknown, path: string): number {
  if (!isPositiveInteger(value)) {
    fail(path, "must be a positive integer");
  }
  return value;
}

function priority(value: unknown, path: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(path, "must be a finite number");
  }
  return value;
}

function stringList(value: unknown, path: string): readonly string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(path, "must be an array of strings");
  return value.map((entry, index) => text(entry, `${path}[${index}]`));
}

function grants(value: unknown, path: string): PluginCapabilities {
  const root = recordField(value, path, fail);
  rejectUnknownFields(root, PLUGIN_CAPABILITY_KEYS, path, fail);
  return {
    network: stringList(root.network, `${path}.network`),
    readPaths: stringList(root.readPaths, `${path}.readPaths`),
    writePaths: stringList(root.writePaths, `${path}.writePaths`),
    secrets: stringList(root.secrets, `${path}.secrets`),
    events: stringList(root.events, `${path}.events`),
  };
}

const BASE_KEYS = ["id", "type"] as const;

function envelope(value: Record<string, unknown>, keys: readonly string[], path: string): string {
  rejectUnknownFields(value, [...BASE_KEYS, ...keys], path, fail);
  return text(value.id, `${path}.id`);
}

function descriptorType(value: unknown): PolicyKind {
  if (!POLICY_KINDS.includes(value as PolicyKind)) {
    fail("kind", `must be one of ${POLICY_KINDS.join(", ")}`);
  }
  return value as PolicyKind;
}

function descriptorBase(
  root: Record<string, unknown>,
  path: string,
): { kind: PolicyKind; id: string; version: number; mediaType: MediaType; priority?: number | undefined } {
  const kind = descriptorType(present(root, "kind", path));
  const id = text(present(root, "id", path), `${path}.id`);
  if (!isPluginId(id)) {
    fail(`${path}.id`, "must be a namespaced lowercase id, e.g. org.example.scorer");
  }
  const mediaType = present(root, "mediaType", path);
  if (!isMediaType(mediaType)) {
    fail(`${path}.mediaType`, "must be one of music, movie, tv");
  }
  return {
    kind,
    id,
    version: positiveInteger(present(root, "version", path), `${path}.version`),
    mediaType,
    priority: priority(root.priority, `${path}.priority`),
  };
}

function descriptor(value: unknown, path: string): PolicyDescriptor {
  const root = recordField(value, path, fail);
  const kind = descriptorType(present(root, "kind", path));

  if (kind === "rater") {
    rejectUnknownFields(
      root,
      ["kind", "id", "version", "mediaType", "priority", "ladder"],
      path,
      fail,
    );
    const base = descriptorBase(root, path);
    const ladder = stringList(present(root, "ladder", path), `${path}.ladder`);
    if (ladder.length === 0) fail(`${path}.ladder`, "must name at least one step");
    if (new Set(ladder).size !== ladder.length) {
      fail(`${path}.ladder`, "must not repeat a step label");
    }
    return { ...base, kind: "rater", ladder };
  }

  if (kind === "scorer") {
    rejectUnknownFields(
      root,
      ["kind", "id", "version", "mediaType", "priority", "component"],
      path,
      fail,
    );
    const base = descriptorBase(root, path);
    return {
      ...base,
      kind: "scorer",
      component: text(present(root, "component", path), `${path}.component`),
    };
  }

  rejectUnknownFields(root, ["kind", "id", "version", "mediaType", "priority"], path, fail);
  return { ...descriptorBase(root, path), kind: "validator" };
}

function parseHello(root: Record<string, unknown>, path: string): HelloMessage {
  const id = envelope(root, ["manifestId", "coreApi", "grants"], path);
  const manifestId = text(present(root, "manifestId", path), `${path}.manifestId`);
  if (!isPluginId(manifestId)) {
    fail(`${path}.manifestId`, "must be a namespaced lowercase plugin id");
  }
  return {
    id,
    type: "hello",
    manifestId,
    coreApi: positiveInteger(present(root, "coreApi", path), `${path}.coreApi`),
    grants: grants(present(root, "grants", path), `${path}.grants`),
  };
}

function parseRegister(root: Record<string, unknown>, path: string): RegisterMessage {
  const id = envelope(root, ["contributions"], path);
  const contributions = present(root, "contributions", path);
  if (!Array.isArray(contributions)) fail(`${path}.contributions`, "must be an array");
  if (contributions.length === 0) {
    fail(`${path}.contributions`, "must name at least one contribution");
  }
  return {
    id,
    type: "register",
    contributions: contributions.map((entry, index) =>
      descriptor(entry, `${path}.contributions[${index}]`),
    ),
  };
}

function parseRequest(root: Record<string, unknown>, path: string): RequestMessage {
  const id = envelope(root, ["operation", "mediaType", "component", "candidate"], path);
  const operation = present(root, "operation", path);
  if (typeof operation !== "string" || !POLICY_OPERATIONS.includes(operation as PolicyOperation)) {
    fail(`${path}.operation`, `must be one of ${POLICY_OPERATIONS.join(", ")}`);
  }
  const mediaType = present(root, "mediaType", path);
  if (!isMediaType(mediaType)) {
    fail(`${path}.mediaType`, "must be one of music, movie, tv");
  }
  const candidate = present(root, "candidate", path);

  if (operation === "score") {
    return {
      id,
      type: "request",
      operation,
      mediaType,
      component: text(present(root, "component", path), `${path}.component`),
      candidate,
    };
  }
  if (root.component !== undefined) {
    fail(`${path}.component`, `is only valid on a score request, not ${operation}`);
  }
  return { id, type: "request", operation: operation as PolicyOperation, mediaType, candidate };
}

function parseResponse(root: Record<string, unknown>, path: string): ResponseMessage {
  const id = envelope(root, ["replyTo", "ok", "result", "error"], path);
  const replyTo = text(present(root, "replyTo", path), `${path}.replyTo`);
  if (typeof root.ok !== "boolean") fail(`${path}.ok`, "must be a boolean");

  if (root.ok) {
    if (root.error !== undefined) fail(`${path}.error`, "is only valid when ok is false");
    return {
      id,
      type: "response",
      replyTo,
      ok: true,
      result: present(root, "result", path),
    };
  }

  if (root.result !== undefined) fail(`${path}.result`, "is only valid when ok is true");
  const error = recordField(present(root, "error", path), `${path}.error`, fail);
  rejectUnknownFields(error, ["message", "code"], `${path}.error`, fail);
  return {
    id,
    type: "response",
    replyTo,
    ok: false,
    error: {
      message: text(present(error, "message", `${path}.error`), `${path}.error.message`),
      ...(error.code === undefined
        ? {}
        : { code: text(error.code, `${path}.error.code`) }),
    },
  };
}

function parseEvent(root: Record<string, unknown>, path: string): EventMessage {
  const id = envelope(root, ["event", "payload"], path);
  const payload = recordField(present(root, "payload", path), `${path}.payload`, fail);
  return {
    id,
    type: "event",
    event: text(present(root, "event", path), `${path}.event`),
    payload,
  };
}

function parseLog(root: Record<string, unknown>, path: string): LogMessage {
  const id = envelope(root, ["level", "message"], path);
  const level = present(root, "level", path);
  if (!(PLUGIN_LOG_LEVELS as readonly unknown[]).includes(level)) {
    fail(`${path}.level`, `must be one of ${PLUGIN_LOG_LEVELS.join(", ")}`);
  }
  return {
    id,
    type: "log",
    level: level as PluginLogLevel,
    message: text(present(root, "message", path), `${path}.message`),
  };
}

function parseError(root: Record<string, unknown>, path: string): ErrorMessage {
  const id = envelope(root, ["message", "code", "path"], path);
  return {
    id,
    type: "error",
    message: text(present(root, "message", path), `${path}.message`),
    ...(root.code === undefined ? {} : { code: text(root.code, `${path}.code`) }),
    ...(root.path === undefined ? {} : { path: text(root.path, `${path}.path`) }),
  };
}

/** Validates a decoded message. Unknown types and fields are errors. */
export function parseMessage(value: unknown, path = "message"): PluginMessage {
  const root = recordField(value, path, fail);
  const type = present(root, "type", path);
  if (typeof type !== "string") fail(`${path}.type`, "must be a string");
  if (!(MESSAGE_TYPES as readonly string[]).includes(type)) {
    fail(`${path}.type`, `must be one of ${MESSAGE_TYPES.join(", ")}`);
  }

  switch (type as MessageType) {
    case "hello":
      return parseHello(root, path);
    case "ready":
      envelope(root, [], path);
      return { id: text(root.id, `${path}.id`), type: "ready" };
    case "register":
      return parseRegister(root, path);
    case "request":
      return parseRequest(root, path);
    case "response":
      return parseResponse(root, path);
    case "event":
      return parseEvent(root, path);
    case "log":
      return parseLog(root, path);
    case "error":
      return parseError(root, path);
  }
}

/**
 * Decodes one line, refusing an oversized message by byte count first: the cap
 * is applied before `JSON.parse`, so the limit is not a limit on what we keep
 * but on what we allocate.
 */
export function parseMessageLine(line: string, path = "message"): PluginMessage {
  const bytes = Buffer.byteLength(line, "utf8");
  if (bytes > MAX_MESSAGE_BYTES) {
    fail(path, `is ${bytes} bytes; the limit is ${MAX_MESSAGE_BYTES} bytes`);
  }

  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    fail(path, `is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseMessage(value, path);
}

/** Serialises a message and a newline, refusing to emit one over the cap. */
export function encodeMessage(message: PluginMessage): string {
  let line: string;
  try {
    line = JSON.stringify(message);
  } catch (error) {
    fail("message", `is not serialisable: ${error instanceof Error ? error.message : String(error)}`);
  }

  const bytes = Buffer.byteLength(line, "utf8");
  if (bytes > MAX_MESSAGE_BYTES) {
    fail("message", `is ${bytes} bytes; the limit is ${MAX_MESSAGE_BYTES} bytes`);
  }
  return `${line}\n`;
}

/**
 * Splits a byte stream into messages. A frame over the cap raises before it is
 * parsed, and an unterminated line that grows past the cap raises while it is
 * still buffered, so a missing newline cannot buy a hostile plugin more memory.
 */
export class PluginWireReader {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly maxBytes: number;

  constructor(maxBytes: number = MAX_MESSAGE_BYTES) {
    if (!Number.isInteger(maxBytes) || maxBytes < 1) {
      throw new TypeError("maxBytes must be a positive integer");
    }
    this.maxBytes = maxBytes;
  }

  get pendingBytes(): number {
    return this.buffer.length;
  }

  push(chunk: Buffer | string): PluginMessage[] {
    const incoming = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    this.buffer = this.buffer.length === 0 ? incoming : Buffer.concat([this.buffer, incoming]);

    const messages: PluginMessage[] = [];
    for (;;) {
      const newline = this.buffer.indexOf(0x0a);
      if (newline === -1) break;

      let frame = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      if (frame.length > 0 && frame[frame.length - 1] === 0x0d) {
        frame = frame.subarray(0, frame.length - 1);
      }

      const line = frame.toString("utf8");
      if (line.trim().length === 0) continue;
      messages.push(parseMessageLine(line));
    }

    if (this.buffer.length > this.maxBytes) {
      fail(
        "message",
        `exceeds ${this.maxBytes} bytes without a newline terminator`,
      );
    }
    return messages;
  }
}

/** A rater result as it arrives over the wire; mirrors the engine's own check. */
export function parseRateResult(value: unknown, path = "result"): RaterResult {
  const root = recordField(value, path, fail);
  rejectUnknownFields(root, ["rank", "label"], path, fail);
  const rank = present(root, "rank", path);
  if (typeof rank !== "number" || !Number.isInteger(rank) || rank < -1) {
    fail(`${path}.rank`, "must be -1 or a non-negative integer");
  }
  return { rank, label: text(present(root, "label", path), `${path}.label`) };
}

/** A scorer result: a finite number in 0..1, never coerced. */
export function parseScoreResult(value: unknown, path = "result"): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    fail(path, "must be a finite number in 0..1");
  }
  return value;
}

const SEVERITIES: readonly Severity[] = ["reject", "defer"];

/** A validator result. Attribution stays with the host, so `source` is refused. */
export function parseValidateResult(value: unknown, path = "result"): readonly ReasonInput[] {
  if (!Array.isArray(value)) fail(path, "must be an array of reasons");

  return value.map((entry, index) => {
    const at = `${path}[${index}]`;
    const root = recordField(entry, at, fail);
    rejectUnknownFields(root, ["code", "severity", "message"], at, fail);

    const code = present(root, "code", at);
    if (!isGate(code)) fail(`${at}.code`, "must be a known gate");
    const severity = present(root, "severity", at);
    if (!SEVERITIES.includes(severity as Severity)) {
      fail(`${at}.severity`, `must be one of ${SEVERITIES.join(", ")}`);
    }
    return {
      code: code,
      severity: severity as Severity,
      message: text(present(root, "message", at), `${at}.message`),
    };
  });
}
