"use client";

import { useId, useState } from "react";
import type { ReactNode } from "react";
import type { CategoryOptionView, SitesResponse } from "../../../lib/types";
import { useApi } from "../../../lib/useApi";
import { ErrorNote } from "../../ui";
import { describedBy, FieldFrame } from "../FieldFrame";
import styles from "./category-list.module.css";

export interface CategoryListEditorProps {
  label: ReactNode;
  /** Canonical category ids; an empty list means each indexer's default. */
  ids: readonly number[];
  /** The media type whose category family is shown first. */
  scope?: string | null;
  onChange: (ids: number[]) => void;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

interface CategoryNodeRowProps {
  category: CategoryOptionView;
  depth: number;
  ids: readonly number[];
  childrenOf: ReadonlyMap<number, readonly CategoryOptionView[]>;
  disabled: boolean;
  onToggle: (id: number, checked: boolean) => void;
}

function CategoryNodeRow({
  category,
  depth,
  ids,
  childrenOf,
  disabled,
  onToggle,
}: CategoryNodeRowProps) {
  const children = childrenOf.get(category.id) ?? [];
  return (
    <li>
      <label className={depth === 0 ? styles.rootRow : styles.childRow}>
        <input
          type="checkbox"
          aria-label={category.label}
          checked={ids.includes(category.id)}
          disabled={disabled}
          onChange={(event) => onToggle(category.id, event.target.checked)}
        />
        <span>{category.label}</span>
        <span className="small mono faint" aria-hidden="true">{category.id}</span>
        {depth === 0 && children.length > 0 && (
          <span className="small faint" aria-hidden="true">includes subcategories</span>
        )}
      </label>
      {children.length > 0 && (
        <ul className={styles.children}>
          {children.map((child) => (
            <CategoryNodeRow
              key={child.id}
              category={child}
              depth={depth + 1}
              ids={ids}
              childrenOf={childrenOf}
              disabled={disabled}
              onToggle={onToggle}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * A media type's search categories, chosen by name from the canonical tree.
 *
 * The stored value stays the canonical id list, but the user picks labels from
 * the catalogue `GET /api/sites` publishes from the core tree. No category id
 * or label lives in this file, so the validator, Newznab projection and picker
 * cannot drift apart. An empty list is a mode — each indexer's default — not an
 * accidental clear, and a stored id this build does not know stays visible so a
 * provider change never silently rewrites the setting.
 */
export function CategoryListEditor({
  label,
  ids,
  scope = null,
  onChange,
  disabled = false,
  error = null,
  hint = null,
}: CategoryListEditorProps) {
  const id = useId();
  const [localError, setLocalError] = useState<string | null>(null);
  const [otherOpen, setOtherOpen] = useState(false);
  const sites = useApi<SitesResponse>("/api/sites");
  const catalogue = sites.data?.categories ?? [];
  const restricted = ids.length > 0;
  const shownError = error ?? localError;
  const catalogueById = new Map(catalogue.map((category) => [category.id, category]));
  const roots = catalogue.filter((category) => category.parent === null);
  const primaryRoots = roots.filter((category) => category.mediaType === scope);
  const otherRoots = roots.filter((category) => category.mediaType !== scope);
  const otherIds = new Set(
    catalogue.filter((category) => category.mediaType !== scope).map((category) => category.id),
  );
  const otherSelectedCount = ids.filter((categoryId) => otherIds.has(categoryId)).length;
  const unknown = sites.data === null ? [] : ids.filter((categoryId) => !catalogueById.has(categoryId));
  const childrenOf = new Map<number, CategoryOptionView[]>();
  for (const category of catalogue) {
    if (category.parent === null) continue;
    const list = childrenOf.get(category.parent);
    if (list === undefined) childrenOf.set(category.parent, [category]);
    else list.push(category);
  }

  function chooseDefault(): void {
    setLocalError(null);
    onChange([]);
  }

  function chooseSelected(): void {
    if (restricted) return;
    const root = catalogue.find((category) => category.parent === null && category.mediaType === scope);
    if (root === undefined) {
      setLocalError("Categories could not be loaded yet.");
      return;
    }
    setLocalError(null);
    onChange([root.id]);
  }

  function toggle(categoryId: number, checked: boolean): void {
    if (checked) {
      setLocalError(null);
      onChange(ids.includes(categoryId) ? [...ids] : [...ids, categoryId]);
      return;
    }
    const next = ids.filter((existing) => existing !== categoryId);
    if (next.length === 0) {
      setLocalError("Keep at least one category selected, or choose Use each indexer's default.");
      return;
    }
    setLocalError(null);
    onChange(next);
  }

  return (
    <FieldFrame id={id} label={label} hint={hint} error={shownError} group>
      {sites.error !== null && <ErrorNote>Categories could not be loaded: {sites.error}</ErrorNote>}
      <div className="stack" role="radiogroup" aria-labelledby={`${id}-label`}>
        <label className={styles.mode}>
          <input
            type="radio"
            name={`${id}-mode`}
            checked={!restricted}
            disabled={disabled}
            onChange={chooseDefault}
          />
          <span>Use each indexer's default</span>
        </label>
        <label className={styles.mode}>
          <input
            type="radio"
            name={`${id}-mode`}
            checked={restricted}
            disabled={disabled || (sites.data === null && !restricted)}
            onChange={chooseSelected}
          />
          <span>Only selected categories</span>
        </label>
        {restricted ? (
          <div
            className={styles.picker}
            role="group"
            aria-label="Selected categories"
            aria-describedby={describedBy(id, hint, shownError)}
          >
            {sites.data === null && sites.error === null ? (
              <span className="small faint">Loading categories…</span>
            ) : null}
            {sites.data === null && sites.error !== null ? (
              <p className="small muted">
                Saved category ids: <span className="mono">{ids.join(", ")}</span>
              </p>
            ) : null}
            {sites.data !== null && catalogue.length === 0 ? (
              <span className="small faint">The server did not publish a category list.</span>
            ) : null}
            {primaryRoots.length > 0 && (
              <ul className={styles.tree} aria-label="Categories for this media type">
                {primaryRoots.map((root) => (
                  <CategoryNodeRow
                    key={root.id}
                    category={root}
                    depth={0}
                    ids={ids}
                    childrenOf={childrenOf}
                    disabled={disabled}
                    onToggle={toggle}
                  />
                ))}
              </ul>
            )}
            {otherRoots.length > 0 && (
              <details
                className={styles.other}
                open={otherSelectedCount > 0 || otherOpen}
                onToggle={(event) => setOtherOpen(event.currentTarget.open)}
              >
                <summary className={styles.summary}>
                  Other media categories{otherSelectedCount > 0 ? ` (${otherSelectedCount} selected)` : ""}
                </summary>
                <ul className={styles.tree} aria-label="Other media categories">
                  {otherRoots.map((root) => (
                    <CategoryNodeRow
                      key={root.id}
                      category={root}
                      depth={0}
                      ids={ids}
                      childrenOf={childrenOf}
                      disabled={disabled}
                      onToggle={toggle}
                    />
                  ))}
                </ul>
              </details>
            )}
            {unknown.length > 0 && (
              <div className={styles.unknown}>
                <div className={styles.groupTitle}>Saved ids not in this build</div>
                <ul className={styles.tree}>
                  {unknown.map((categoryId) => (
                    <li key={categoryId}>
                      <label className={styles.childRow}>
                        <input
                          type="checkbox"
                          aria-label={`Unknown category ${categoryId}`}
                          checked
                          disabled={disabled}
                          onChange={() => toggle(categoryId, false)}
                        />
                        <span className="mono">#{categoryId}</span>
                        <span className="small faint">unknown category</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </FieldFrame>
  );
}
