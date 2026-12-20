"use client";

import type { RefObject } from "react";
import { Toggle } from "../../controls";
import { Button, Field } from "../../ui";
import styles from "../settings.module.css";

export function SettingsToolbar({
  searchInput,
  filter,
  onFilterChange,
  changedOnly,
  onChangedOnlyChange,
  changedCount,
  scopeLabel,
  filtering,
  onClearFilters,
}: {
  searchInput: RefObject<HTMLInputElement | null>;
  filter: string;
  onFilterChange: (value: string) => void;
  changedOnly: boolean;
  onChangedOnlyChange: (value: boolean) => void;
  changedCount: number;
  scopeLabel: string;
  filtering: boolean;
  onClearFilters: () => void;
}) {
  return (
    <div className={`${styles.filters} toolbar`}>
      <Field label="Find a setting">
        <input
          className="input"
          type="search"
          ref={searchInput}
          value={filter}
          placeholder="output, retention, seeders…"
          onChange={(event) => onFilterChange(event.target.value)}
        />
      </Field>
      <Toggle
        label="Changed only"
        checked={changedOnly}
        onChange={onChangedOnlyChange}
        hint={`${changedCount} changed in ${scopeLabel}`}
      />
      {filtering && (
        <Button small variant="ghost" onClick={onClearFilters}>
          Clear filters
        </Button>
      )}
    </div>
  );
}
