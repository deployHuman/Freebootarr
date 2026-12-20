/** Lookup over the merged spec homes: `config/` first, then `SETTING_SPECS`. */

import { configSpecForKey } from "../../config/index.js";
import type { SettingMetadata } from "./spec-types.js";
import { SETTING_SPECS } from "./table.js";

/**
 * The merged view of the two homes: `config/` for the operator-editable specs
 * it owns, `SETTING_SPECS` for the leaves it does not. A config-backed key
 * derives its group from its own prefix, never from the `CONFIG` object name,
 * unless its spec declares an explicit group for a leaf whose consumers moved
 * on from the prefix.
 */
export function settingMetadata(key: string): SettingMetadata | null {
  const configSpec = configSpecForKey(key);
  if (configSpec !== null) {
    const dot = key.indexOf(".");
    return {
      kind:
        configSpec.kind === "number" && configSpec.integer === true
          ? "integer"
          : configSpec.kind,
      values: configSpec.values === undefined ? null : [...configSpec.values],
      min: configSpec.min ?? null,
      max: configSpec.max ?? null,
      itemKind: null,
      opaque: false,
      group: configSpec.group ?? (dot === -1 ? key : key.slice(0, dot)),
      scope: configSpec.scope ?? "shared",
      unit: configSpec.unit ?? null,
      allowEmpty: configSpec.allowEmpty === true,
      minItems: configSpec.minItems ?? null,
      ...(configSpec.format === undefined ? {} : { format: configSpec.format }),
      ...(configSpec.hidden === true ? { hidden: configSpec.hidden } : {}),
      help: configSpec.help,
    };
  }

  const entry = SETTING_SPECS[key];
  if (entry === undefined) return null;
  return {
    kind: entry.kind,
    values: entry.values === undefined ? null : [...entry.values],
    min: entry.min ?? null,
    max: entry.max ?? null,
    itemKind: entry.itemKind ?? null,
    opaque: entry.opaque === true,
    group: entry.group,
    scope: entry.scope ?? "shared",
    unit: entry.unit ?? null,
    allowEmpty: entry.allowEmpty === true,
    minItems: entry.minItems ?? null,
    ...(entry.format === undefined ? {} : { format: entry.format }),
    ...(entry.writeOnly === true ? { writeOnly: entry.writeOnly } : {}),
    ...(entry.hidden === true ? { hidden: entry.hidden } : {}),
    help: entry.help ?? null,
  };
}

/** A leaf without metadata is a programming error; fail loudly, not silently. */

export function specOf(key: string): SettingMetadata {
  const metadata = settingMetadata(key);
  if (metadata === null) throw new TypeError(`no setting spec for ${key}`);
  return metadata;
}
