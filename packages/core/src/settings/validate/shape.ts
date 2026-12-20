import { isRecord } from "../../json.js";
import type { ValidationError } from "./types.js";

export function validateShape(
  name: string,
  value: unknown,
  keys: readonly string[],
  errors: ValidationError[],
): boolean {
  if (!isRecord(value)) {
    errors.push({ path: name, message: "must be an object" });
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) errors.push({ path: `${name}.${key}`, message: "unknown setting" });
  }
  for (const key of keys) {
    if (!(key in value)) errors.push({ path: `${name}.${key}`, message: "is required" });
  }
  return true;
}
