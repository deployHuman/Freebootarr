/**
 * Request validation and store refusals for the storage routes: the JSON body
 * checks this route owns, the path id decoder, and the one mapping from a store
 * refusal to an HTTP answer.
 */

import { isIP } from "node:net";

import {
  StorageDeviceInvalidError,
  StorageStoreError,
  type StorageDeviceInput,
  type StorageDeviceRecord,
} from "@freebootarr/core";
import {
  BODY_OBJECT_MESSAGE,
  HttpError,
  isRecord,
  objectBody,
} from "../http.js";
import type { StorageBackend } from "./types.js";

/**
 * The one mapping from a store refusal to an HTTP answer. `invalid` keeps the
 * field because the point of the refusal is that a form can highlight it; the
 * store's message already names a field rather than a value.
 */
export function storageFailure(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof StorageDeviceInvalidError) {
    return new HttpError(400, error.message, { field: error.field });
  }
  if (StorageStoreError.is(error)) {
    switch (error.code) {
      case "not-found":
        return new HttpError(404, error.message);
      case "archived":
        return new HttpError(409, error.message);
      case "invalid":
        return new HttpError(400, error.message);
      default:
        return new HttpError(500, "internal error");
    }
  }
  if (error instanceof TypeError || error instanceof RangeError) {
    return new HttpError(400, error.message);
  }
  // An unknown error's message is not ours to publish: it can echo a request.
  return new HttpError(500, "internal error");
}

export function guarded<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw storageFailure(error);
  }
}

export function deviceId(segment: string | undefined): string {
  if (segment === undefined || segment.length === 0) {
    throw new HttpError(400, "a storage device id is required", { field: "id" });
  }
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "the storage device id is not valid percent-encoding", {
      field: "id",
    });
  }
  if (id.length === 0) throw new HttpError(400, "a storage device id is required", { field: "id" });
  return id;
}

export function knownDevice(store: StorageBackend, id: string): StorageDeviceRecord {
  const device = guarded(() => store.get(id));
  if (device === null) {
    throw new HttpError(404, `storage device ${id} does not exist`, { deviceId: id });
  }
  return device;
}

export function requireLive(device: StorageDeviceRecord): void {
  if (device.archivedAt !== undefined) {
    throw new HttpError(409, `storage device ${device.id} is archived`, { deviceId: device.id });
  }
}

// ------------------------------------------------------------------ validation

/**
 * RFC 1918 only. A public address is not a storage device the operator owns,
 * and a route that probes one on request is a scanner with an open door.
 */
function isPrivateIpv4(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
  const [first, second] = octets as [number, number, number, number];
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function isHostname(value: string): boolean {
  const trimmed = value.endsWith(".") ? value.slice(0, -1) : value;
  if (trimmed.length === 0 || trimmed.length > 253) return false;
  return trimmed.split(".").every((label) => HOST_LABEL.test(label));
}

/** `host` is the one field the store cannot judge: it has no notion of "private". */
function hostField(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(400, "host must be a non-empty string", { field: "host" });
  }
  const host = value.trim();
  if (isIP(host) === 4) {
    if (!isPrivateIpv4(host)) {
      throw new HttpError(400, "host must be a private IPv4 address or a hostname", {
        field: "host",
      });
    }
    return host;
  }
  if (isIP(host) === 6 || !isHostname(host)) {
    throw new HttpError(400, "host must be a private IPv4 address or a hostname", {
      field: "host",
    });
  }
  return host;
}

function optionalText(value: unknown, field: string): void {
  // `null` is the store's "absent": an empty string clears a label, and a
  // caller may spell the same thing as null.
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new HttpError(400, `${field} must be a string`, { field });
  }
}

/**
 * The four checks this route owns; everything else about the record is the
 * store's validation, whose refusals already name a dotted field.
 */
export function bodyInput(raw: unknown): StorageDeviceInput {
  const body = objectBody(raw, BODY_OBJECT_MESSAGE, { field: "body" });
  hostField(body.host);
  if (body.confidence !== "confirmed" && body.confidence !== "possible") {
    throw new HttpError(400, "confidence must be confirmed or possible", {
      field: "confidence",
    });
  }
  for (const field of ["addresses", "protocols", "shares", "evidence"] as const) {
    if (body[field] !== undefined && !Array.isArray(body[field])) {
      throw new HttpError(400, `${field} must be an array`, { field });
    }
  }
  for (const field of ["mount"] as const) {
    if (body[field] !== undefined && !isRecord(body[field])) {
      throw new HttpError(400, `${field} must be an object`, { field });
    }
  }
  for (const field of ["id", "name", "vendor", "product", "model", "serverGuid"] as const) {
    optionalText(body[field], field);
  }
  // The store narrows the arrays' elements; this cast only bridges the body's
  // `unknown` to the shape that validator already owns.
  return body as unknown as StorageDeviceInput;
}

export function credentialText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, `${field} must be a string`, { field });
  }
  return value;
}
