"use client";

import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { canonicalGenre } from "../../lib/taste";
import { Button } from "../ui";
import { FieldFrame } from "./FieldFrame";
import { isCanonicalMbid, normalizeMbid } from "./mbid";
import { parseNumeric } from "./NumberField";

export type MapItemKind = "number" | "integer" | "string" | "genre" | "mbid";

export interface MapEditorProps {
  label: ReactNode;
  value: Readonly<Record<string, unknown>>;
  itemKind?: MapItemKind;
  onChange: (value: Record<string, unknown>) => void;
  /** The JSON escape hatch is opt-in; the row grid is the default. */
  allowJson?: boolean;
  unit?: string | null;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

interface Row {
  id: number;
  key: string;
  text: string;
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "";
  return JSON.stringify(value);
}

function rowsOf(value: Readonly<Record<string, unknown>>, makeId: () => number): Row[] {
  return Object.entries(value).map(([key, entry]) => ({
    id: makeId(),
    key,
    text: textOf(entry),
  }));
}

function rowValue(
  row: Row,
  itemKind: MapItemKind,
): { included: boolean; value?: unknown; error: string | null } {
  if (itemKind === "number" || itemKind === "integer") {
    const parsed = parseNumeric(row.text, itemKind === "integer");
    if (parsed.ok) return { included: true, value: parsed.value, error: null };
    return {
      included: false,
      error:
        parsed.reason === "empty"
          ? "A value is required."
          : parsed.reason === "not-an-integer"
            ? "Enter a whole number."
            : "Enter a number.",
    };
  }
  if (itemKind === "genre") {
    const genre = canonicalGenre(row.text);
    return genre === ""
      ? { included: false, error: "A value is required." }
      : { included: true, value: genre, error: null };
  }
  if (itemKind === "mbid") {
    const candidate = normalizeMbid(row.text);
    if (candidate === "") return { included: false, error: "A value is required." };
    if (!isCanonicalMbid(candidate)) {
      return { included: false, error: "Not a canonical MusicBrainz id." };
    }
    return { included: true, value: candidate, error: null };
  }
  return { included: true, value: row.text, error: null };
}

function mapOf(rows: readonly Row[], itemKind: MapItemKind): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key === "") continue;
    const parsed = rowValue(row, itemKind);
    if (!parsed.included) continue;
    map[key] = parsed.value;
  }
  return map;
}

function sameMap(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
): boolean {
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every(
    (key) => Object.prototype.hasOwnProperty.call(right, key) && Object.is(left[key], right[key]),
  );
}

/**
 * A key/value grid for an opaque map.
 *
 * Every edit returns the whole object, so a removed row disappears from the
 * payload. A duplicate key is warned about and the last row wins, matching how
 * an object literal behaves. JSON is available only when the caller asks for
 * it and is never the default.
 */
export function MapEditor({
  label,
  value,
  itemKind = "string",
  onChange,
  allowJson = false,
  unit = null,
  disabled = false,
  error = null,
  hint = null,
}: MapEditorProps) {
  const id = useId();
  const nextRowId = useRef(0);
  const makeId = (): number => {
    nextRowId.current += 1;
    return nextRowId.current;
  };

  const [seeded, setSeeded] = useState(value);
  const [rows, setRows] = useState<Row[]>(() => rowsOf(value, makeId));
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);

  // A payload from the page that differs from what these rows already mean is
  // a new value (a reset, or the first load); reseed. Our own emission is
  // equal, so the rows — and the focus inside them — survive the round trip.
  if (value !== seeded) {
    setSeeded(value);
    if (!sameMap(value, mapOf(rows, itemKind))) setRows(rowsOf(value, makeId));
  }

  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = row.key.trim();
    if (key !== "") counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const duplicates = [...counts.entries()].filter(([, count]) => count > 1).map(([key]) => key);
  const duplicateError =
    duplicates.length > 0
      ? `Duplicate key ${duplicates.map((key) => `“${key}”`).join(", ")}: the last row wins.`
      : null;
  const shownError = error ?? jsonError ?? duplicateError;

  function emit(next: readonly Row[]): void {
    onChange(mapOf(next, itemKind));
  }

  function update(rowId: number, patch: Partial<Omit<Row, "id">>): void {
    const next = rows.map((row) => (row.id === rowId ? { ...row, ...patch } : row));
    setRows(next);
    emit(next);
  }

  function addRow(): void {
    setRows([...rows, { id: makeId(), key: "", text: "" }]);
  }

  function removeRow(rowId: number): void {
    const next = rows.filter((row) => row.id !== rowId);
    setRows(next);
    emit(next);
  }

  function toggleJson(): void {
    if (!jsonMode) {
      setJsonText(JSON.stringify(value, null, 2));
      setJsonError(null);
      setJsonMode(true);
      return;
    }
    setJsonMode(false);
    setJsonError(null);
    setRows(rowsOf(value, makeId));
  }

  if (jsonMode) {
    return (
      <FieldFrame id={id} label={label} hint={hint} error={shownError} group>
        <textarea
          className="textarea"
          spellCheck={false}
          rows={6}
          aria-label={`${typeof label === "string" ? label : "Map"} as JSON`}
          value={jsonText}
          disabled={disabled}
          onChange={(event) => {
            const text = event.target.value;
            setJsonText(text);
            try {
              const parsed: unknown = JSON.parse(text);
              if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                setJsonError("Expected a JSON object.");
                return;
              }
              setJsonError(null);
              onChange(parsed as Record<string, unknown>);
            } catch {
              setJsonError("This is not valid JSON.");
            }
          }}
        />
        <div className="row">
          <Button small variant="ghost" onClick={toggleJson} disabled={disabled}>
            Back to rows
          </Button>
        </div>
      </FieldFrame>
    );
  }

  return (
    <FieldFrame id={id} label={label} hint={hint} error={shownError} group>
      <div className="map-editor">
        {rows.map((row, index) => {
          const parsed = rowValue(row, itemKind);
          const duplicate = row.key.trim() !== "" && duplicates.includes(row.key.trim());
          return (
            <div
              key={row.id}
              className={`map-row${duplicate ? " duplicate" : ""}`}
              data-duplicate={duplicate ? "true" : "false"}
            >
              <input
                className="input"
                type="text"
                aria-label={`Key ${index + 1}`}
                placeholder="key"
                value={row.key}
                disabled={disabled}
                aria-invalid={duplicate || undefined}
                onChange={(event) => update(row.id, { key: event.target.value })}
              />
              <div className="row" style={{ gap: 6 }}>
                <input
                  className="input"
                  type={itemKind === "number" || itemKind === "integer" ? "number" : "text"}
                  inputMode={
                    itemKind === "integer"
                      ? "numeric"
                      : itemKind === "number"
                        ? "decimal"
                        : undefined
                  }
                  step={itemKind === "integer" ? 1 : "any"}
                  aria-label={`Value for ${row.key.trim() === "" ? `row ${index + 1}` : row.key}`}
                  placeholder="value"
                  value={row.text}
                  disabled={disabled}
                  aria-invalid={parsed.error !== null || undefined}
                  onChange={(event) => update(row.id, { text: event.target.value })}
                />
                {unit !== null && unit.length > 0 && (
                  <span className="field-hint">{unit}</span>
                )}
              </div>
              <Button
                small
                variant="ghost"
                onClick={() => removeRow(row.id)}
                disabled={disabled}
                title={`Remove ${row.key.trim() === "" ? `row ${index + 1}` : row.key}`}
              >
                Remove
              </Button>
              {parsed.error !== null && row.key.trim() !== "" && (
                <span className="field-error" style={{ gridColumn: "1 / -1" }}>
                  {parsed.error}
                </span>
              )}
            </div>
          );
        })}

        <div className="row">
          <Button small onClick={addRow} disabled={disabled}>
            Add row
          </Button>
          {allowJson && (
            <Button small variant="ghost" onClick={toggleJson} disabled={disabled}>
              Edit as JSON
            </Button>
          )}
        </div>
      </div>
    </FieldFrame>
  );
}
