"use client";

/**
 * A filterable list of implementations, always visible.
 *
 * The old control was a `<select>` with 216 options, 195 of them disabled. With
 * the shipped site definitions the list is longer still, and a menu is the wrong
 * shape for it: a person knows the name they want and should type three letters,
 * not hunt. The list stays on screen so the catalogue is still discoverable —
 * the input filters it, it does not hide it.
 *
 * The combobox is the ARIA pattern the platform expects: one text input owning
 * `aria-controls`/`aria-activedescendant`, and a `listbox` whose `option`s are
 * what the arrow keys move through. Selecting is `mousedown`, because `click`
 * would arrive after the input's blur and close the list first.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { FieldFrame } from "./FieldFrame";

export interface TypeChoice {
  readonly id: string;
  readonly name: string;
  /** One short word for what the form will ask for: "API key", "Login", … */
  readonly note?: string | undefined;
}

/** Prefix matches first, then contains; a case-insensitive match on id or name. */
function rank(choices: readonly TypeChoice[], query: string): readonly TypeChoice[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return choices;
  const starts: TypeChoice[] = [];
  const contains: TypeChoice[] = [];
  for (const choice of choices) {
    const name = choice.name.toLowerCase();
    const id = choice.id.toLowerCase();
    if (name.startsWith(needle) || id.startsWith(needle)) starts.push(choice);
    else if (name.includes(needle) || id.includes(needle)) contains.push(choice);
  }
  return [...starts, ...contains];
}

export function TypePicker({
  label,
  hint,
  placeholder,
  value,
  choices,
  onChange,
}: {
  label: string;
  hint?: string | undefined;
  placeholder: string;
  /** The chosen implementation id, or "" for none. */
  value: string;
  choices: readonly TypeChoice[];
  onChange: (id: string) => void;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const selected = choices.find((choice) => choice.id === value) ?? null;
  const [query, setQuery] = useState(selected?.name ?? "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  // Choosing from outside (a reset, a different row) rewrites the box.
  useEffect(() => {
    setQuery(selected?.name ?? "");
  }, [selected?.id, selected?.name]);

  const matches = useMemo(() => rank(choices, query), [choices, query]);
  const shown = matches.slice(0, 120);
  const activeChoice = shown[Math.min(active, Math.max(shown.length - 1, 0))];

  function choose(choice: TypeChoice): void {
    setQuery(choice.name);
    setOpen(false);
    onChange(choice.id);
    input.current?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActive((current) => Math.min(current + 1, shown.length - 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActive((current) => Math.max(current - 1, 0));
      return;
    }
    if (event.key === "Enter" && open && activeChoice !== undefined) {
      event.preventDefault();
      choose(activeChoice);
      return;
    }
    if (event.key === "Escape") {
      setOpen(false);
      setQuery(selected?.name ?? "");
      return;
    }
  }

  return (
    <FieldFrame id={id} label={label} {...(hint === undefined ? {} : { hint })}>
      <input
        ref={input}
        id={id}
        className="input"
        type="text"
        role="combobox"
        // The list is visible, not a popup: it stays open and the input narrows it.
        aria-expanded={true}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={
          open && activeChoice !== undefined ? `${id}-${activeChoice.id}` : undefined
        }
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        autoComplete="off"
        spellCheck={false}
        value={query}
        placeholder={placeholder}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          setActive(0);
          // A box that no longer shows the chosen name is no longer a choice.
          if (value !== "" && event.target.value !== selected?.name) onChange("");
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          // Leaving the box restores the selection rather than keeping a filter
          // the form did not apply.
          setOpen(false);
          setQuery(selected?.name ?? "");
        }}
        onKeyDown={onKeyDown}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={`${label} options`}
        className="type-picker-list"
      >
        {shown.map((choice, index) => (
          <li
            key={choice.id}
            id={`${id}-${choice.id}`}
            role="option"
            aria-selected={choice.id === value}
            data-active={index === active}
            onMouseDown={(event) => {
              event.preventDefault();
              choose(choice);
            }}
          >
            <span>{choice.name}</span>
            {choice.note !== undefined && (
              // Decorative: the option's name is the site, and the form shows the
              // credential fields right after the choice.
              <span className="type-picker-note" aria-hidden="true">
                {choice.note}
              </span>
            )}
          </li>
        ))}
        {shown.length === 0 && (
          <li role="presentation" className="type-picker-empty">
            Nothing matches “{query.trim()}”.
          </li>
        )}
        {matches.length > shown.length && (
          <li role="presentation" className="type-picker-empty">
            {matches.length - shown.length} more — type to narrow it.
          </li>
        )}
      </ul>
    </FieldFrame>
  );
}
