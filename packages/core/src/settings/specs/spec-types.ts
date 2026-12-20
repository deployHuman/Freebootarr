/** Spec typing: what a settings client renders and what metadata a leaf exposes. */

import type { SettingSpec, SettingUnit } from "../../config/index.js";

/** The control a settings client should render for one leaf. */
export type SettingScope = "shared" | "music" | "movie" | "tv";

export type SettingKind =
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

export type SettingItemKind = "number" | "integer" | "string" | "mbid" | "genre" | "category" | "language";

export interface SettingSpecEntry
  extends Omit<SettingSpec, "key" | "default" | "kind" | "help" | "scope" | "group"> {
  readonly kind: SettingKind;
  readonly group: string;
  /** Which media type the value affects; shared when it affects all. */
  readonly scope?: SettingScope;
  readonly itemKind?: SettingItemKind;
  /** The value is replaced whole, never merged key by key. */
  readonly opaque?: boolean;
  /** Clients can replace or clear this setting, but cannot read its value. */
  readonly writeOnly?: true;
  /**
   * The generic Settings page leaves this leaf out: it has a dedicated editor
   * where it is consumed, and still travels through the same validated store.
   */
  readonly hidden?: true;
  readonly help?: string;
}

export interface SettingMetadata {
  readonly kind: SettingKind;
  readonly values: readonly string[] | null;
  readonly min: number | null;
  readonly max: number | null;
  readonly itemKind: SettingItemKind | null;
  readonly opaque: boolean;
  readonly group: string;
  readonly scope: SettingScope;
  readonly unit: SettingUnit | null;
  readonly allowEmpty: boolean;
  readonly minItems: number | null;
  /** Text only: `url` means an absolute http(s) address (or blank if `allowEmpty`). */
  readonly format?: "url" | "path";
  readonly writeOnly?: true;
  readonly hidden?: true;
  readonly help: string | null;
}
