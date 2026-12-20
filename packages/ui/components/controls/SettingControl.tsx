"use client";

import type { ReactNode } from "react";
import { isDurationUnit } from "../../lib/duration";
import { asRecordOrEmpty, asString } from "../../lib/values";
import { ChipList, type ChipItemKind } from "./ChipList";
import { CategoryListEditor } from "./category-list";
import { DurationField } from "./DurationField";
import { MapEditor, type MapItemKind } from "./MapEditor";
import { LocaleField } from "./LocaleField";
import { MbidListEditor } from "./MbidListEditor";
import { NumberField } from "./NumberField";
import { PathSettingControl } from "./PathSettingControl";
import { Select } from "./Select";
import { TextField } from "./TextField";
import { TimeZoneField } from "./TimeZoneField";
import { Toggle } from "./Toggle";
import { asTiers, TierListEditor } from "./tier-list";

export type ControlKind =
  | "boolean"
  | "integer"
  | "number"
  | "enum"
  | "text"
  | "path"
  | "timezone"
  | "region"
  | "language"
  | "list"
  | "map"
  | "tiers";

/**
 * The setting metadata the control needs, independent of where it is stored.
 *
 * This is structural on purpose: the settings page can pass the wire
 * `SettingDescription` unchanged, and a test can pass a fixture without
 * importing the server's type.
 */
export interface ControlSetting {
  readonly key: string;
  readonly label?: ReactNode;
  readonly kind: ControlKind;
  readonly values?: readonly string[] | null;
  readonly min?: number | null;
  readonly max?: number | null;
  readonly itemKind?: string | null;
  /** The media scope the leaf belongs to, when it is not shared. */
  readonly scope?: string | null;
  readonly opaque?: boolean;
  readonly unit?: string | null;
  readonly allowEmpty?: boolean;
  readonly minItems?: number | null;
  readonly help?: string | null;
  readonly writeOnly?: true;
}

export interface SettingControlProps {
  readonly setting: ControlSetting;
  readonly value: unknown;
  /** The persisted value, so a path draft can be shown beside what is saved. */
  readonly savedValue?: unknown;
  /** Page-owned in-progress text for a numeric or duration field. */
  readonly text?: string | undefined;
  /** Page-owned unit for a duration field. */
  readonly durationUnit?: string | undefined;
  readonly onChange: (value: unknown, text?: string, durationUnit?: string) => void;
  readonly disabled?: boolean;
  readonly error?: string | null;
  /** Forwarded to the duration control so compact rows can hide its helpers. */
  readonly showHelpers?: boolean | undefined;
}

function labelOf(setting: ControlSetting): ReactNode {
  return setting.label ?? setting.key;
}

function asList(value: unknown): (string | number)[] {
  return Array.isArray(value)
    ? value.filter((item): item is string | number => typeof item === "string" || typeof item === "number")
    : [];
}

function asIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function asNumberIds(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === "number" && Number.isInteger(item))
    : [];
}

const CHIP_KINDS: ReadonlySet<string> = new Set(["string", "genre", "number", "integer"]);
const MAP_KINDS: ReadonlySet<string> = new Set(["number", "integer", "string", "genre", "mbid"]);

/**
 * One row by kind: a boolean is a switch, an enum is a select, an id list is a
 * lookup, a map is rows. JSON is never the default for a shape the server can
 * describe; it exists only behind the map editor's escape hatch.
 */
export function SettingControl({
  setting,
  value,
  savedValue,
  text,
  durationUnit,
  onChange,
  disabled = false,
  error = null,
  showHelpers = true,
}: SettingControlProps) {
  const label = labelOf(setting);
  const hint = setting.help ?? null;

  switch (setting.kind) {
    case "boolean":
      return (
        <Toggle
          label={label}
          checked={value === true}
          onChange={(checked) => onChange(checked)}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
    case "integer":
    case "number":
      if (isDurationUnit(setting.unit)) {
        return (
          <DurationField
            label={label}
            value={typeof value === "number" ? value : null}
            text={text}
            unit={setting.unit}
            displayUnit={isDurationUnit(durationUnit) ? durationUnit : undefined}
            min={setting.min ?? null}
            max={setting.max ?? null}
            integer={setting.kind === "integer"}
            onChange={(next, raw, unit) => onChange(next, raw, unit)}
            disabled={disabled}
            error={error}
            hint={hint}
            showHelpers={showHelpers}
          />
        );
      }
      return (
        <NumberField
          label={label}
          value={typeof value === "number" ? value : null}
          text={text}
          min={setting.min ?? null}
          max={setting.max ?? null}
          integer={setting.kind === "integer"}
          unit={setting.unit ?? null}
          allowEmpty={setting.allowEmpty ?? false}
          onChange={(next, raw) => onChange(next, raw)}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
    case "enum":
      return (
        <Select
          label={label}
          value={asString(value)}
          options={setting.values ?? []}
          onChange={(next) => onChange(next)}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
    case "path":
      return (
        <PathSettingControl
          label={label}
          settingKey={setting.key}
          value={asString(value)}
          savedValue={savedValue === undefined ? undefined : asString(savedValue)}
          hint={hint}
          onChange={(next) => onChange(next)}
          disabled={disabled}
          error={error}
        />
      );
    case "timezone":
      return (
        <TimeZoneField
          label={label}
          value={asString(value)}
          onChange={(next) => onChange(next)}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
    case "region":
    case "language":
      return (
        <LocaleField
          label={label}
          kind={setting.kind}
          value={asString(value)}
          allowEmpty={setting.allowEmpty ?? false}
          onChange={(next) => onChange(next)}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
    case "text": {
      const url = setting.key.endsWith("_url") || setting.key.endsWith("base_url");
      const type = setting.writeOnly === true ? "password" : url ? "url" : "text";
      return (
        <TextField
          label={label}
          value={asString(value)}
          type={type}
          allowEmpty={setting.allowEmpty ?? false}
          onChange={(next) => onChange(next)}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
    }
    case "list":
      if (setting.itemKind === "mbid") {
        return (
          <MbidListEditor
            label={label}
            ids={asIds(value)}
            onChange={(ids) => onChange(ids)}
            minItems={setting.minItems ?? null}
            disabled={disabled}
            error={error}
            hint={hint}
          />
        );
      }
      if (setting.itemKind === "category") {
        return (
          <CategoryListEditor
            label={label}
            ids={asNumberIds(value)}
            scope={setting.scope ?? null}
            onChange={(ids) => onChange(ids)}
            disabled={disabled}
            error={error}
            hint={hint}
          />
        );
      }
      return (
        <ChipList
          label={label}
          values={asList(value)}
          itemKind={
            (setting.itemKind !== null && setting.itemKind !== undefined && CHIP_KINDS.has(setting.itemKind)
              ? setting.itemKind
              : "string") as ChipItemKind
          }
          min={setting.min ?? null}
          max={setting.max ?? null}
          minItems={setting.minItems ?? null}
          unit={setting.unit ?? null}
          onChange={(next) => onChange(next)}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
    case "map":
      return (
        <MapEditor
          label={label}
          value={asRecordOrEmpty(value)}
          itemKind={
            (setting.itemKind !== null && setting.itemKind !== undefined && MAP_KINDS.has(setting.itemKind)
              ? setting.itemKind
              : "string") as MapItemKind
          }
          onChange={(next) => onChange(next)}
          allowJson
          unit={setting.unit ?? null}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
    case "tiers":
      return (
        <TierListEditor
          label={label}
          tiers={asTiers(value)}
          onChange={(tiers) => onChange(tiers)}
          disabled={disabled}
          error={error}
          hint={hint}
        />
      );
  }
}
