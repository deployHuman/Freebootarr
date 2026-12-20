"use client";

import type { ReactNode } from "react";
import { MEDIA_LABELS } from "../../lib/media-quality";
import type { MediaType } from "../../lib/types";
import { ViewSwitcher } from "../ui";
import styles from "./media-switcher.module.css";

export type MediaScope = MediaType | "all";
export const MEDIA_TAB_ORDER = ["movie", "tv", "music"] as const;

const ICON_PATHS: Record<MediaScope, string> = {
  all: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  movie: "M3 10h18v10H3z M3 10l-1-4 18-4 1 4z M7 5l3 3 M13 4l3 3",
  tv: "M3 6h18v13H3z M8 3l4 3 4-3 M8 22h8",
  music: "M9 18V5l12-3v13 M9 9l12-3 M9 18c0 1.7-1.6 3-3.5 3S2 20.2 2 19s1.6-2.5 3.5-2.5c1.4 0 2.7.6 3.5 1.5z M21 15c0 1.7-1.6 3-3.5 3S14 17.2 14 16s1.6-2.5 3.5-2.5c1.4 0 2.7.6 3.5 1.5z",
};

export function MediaLabel({ scope, label = scope === "all" ? "All media" : MEDIA_LABELS[scope] }: {
  scope: MediaScope;
  label?: string;
}) {
  return (
    <span className={styles.label}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d={ICON_PATHS[scope]} />
      </svg>
      {label}
    </span>
  );
}

export function MediaSwitcher({ label, scopes, active, onChange, counts }: {
  label: string;
  scopes: readonly MediaScope[];
  active: MediaScope | null;
  onChange: (scope: MediaScope) => void;
  counts?: Readonly<Partial<Record<MediaScope, number>>>;
}) {
  if (scopes.length === 0) return null;
  return (
    <div className={styles.media}>
      <ViewSwitcher label={label}>
        {scopes.map((scope) => (
          <button type="button" className={`tab${active === scope ? " active" : ""}`}
            key={scope} aria-pressed={active === scope} onClick={() => onChange(scope)}>
            <MediaLabel scope={scope} />
            {counts?.[scope] !== undefined && <> <span className="nav-count">{counts[scope]}</span></>}
          </button>
        ))}
      </ViewSwitcher>
    </div>
  );
}

export function MediaSwitcherBar({ children }: { children: ReactNode }) {
  return <div className={styles.bar}>{children}</div>;
}
