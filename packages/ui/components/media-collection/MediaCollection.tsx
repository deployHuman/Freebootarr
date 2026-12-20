"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { MediaType } from "../../lib/types";
import { ModalDialog } from "../controls/ModalDialog";
import { Badge, Button, ViewSwitcher } from "../ui";
import styles from "./media-collection.module.css";

export type Layout = "grid" | "list";

export interface MediaTile {
  id: string;
  title: string;
  media: MediaType;
  image: string | null;
  description?: string | undefined;
  badge?: { label: string; tone: string } | undefined;
}

export function coverImage(id: string | null): string | null {
  return id !== null && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
    ? `https://coverartarchive.org/release/${id}/front-500`
    : null;
}

export function MediaArtwork({ tile }: { tile: MediaTile }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const initials = tile.title.split(/\s+/).slice(0, 2).map((word) => word.charAt(0)).join("");
  return (
    <span className={styles.art} data-media={tile.media}>
      {tile.image !== null && tile.image !== failedUrl ? (
        <img src={tile.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(tile.image)} />
      ) : <span aria-hidden="true">{initials.toUpperCase()}</span>}
    </span>
  );
}

export function LayoutControl({ layout, onChange }: { layout: Layout; onChange: (layout: Layout) => void }) {
  return (
    <ViewSwitcher label="Layout">
      {(["grid", "list"] as const).map((value) => (
        <button key={value} type="button" className={`tab${layout === value ? " active" : ""}`}
          aria-pressed={layout === value} onClick={() => onChange(value)}>
          {value === "grid" ? "Grid" : "List"}
        </button>
      ))}
    </ViewSwitcher>
  );
}

export function SelectionCheck({
  label, checked, partial = false, disabled, onToggle,
}: {
  label?: string;
  checked: boolean;
  partial?: boolean;
  disabled?: boolean | undefined;
  onToggle: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current !== null) ref.current.indeterminate = partial;
  }, [partial]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={onToggle} />;
}

export function SelectionBar({ children, label = "Selection actions", sticky = false }: {
  children: ReactNode;
  label?: string;
  sticky?: boolean;
}) {
  return <div className={`${styles.selection} toolbar${sticky ? ` ${styles.sticky}` : ""}`} role="group" aria-label={label}>{children}</div>;
}

export function Collection<T extends MediaTile>({
  label, tiles, layout, onOpen, select, action,
}: {
  label: string;
  tiles: readonly T[];
  layout: Layout;
  onOpen: (tile: T) => void;
  select?: ((tile: T) => { checked: boolean; partial?: boolean; disabled?: boolean; onToggle: () => void } | null) | undefined;
  action?: ((tile: T) => ReactNode) | undefined;
}) {
  return (
    <section className={`${styles.collection} ${styles[layout]}`} aria-label={label}>
      {tiles.map((tile) => {
        const selection = select?.(tile) ?? null;
        return (
          <article className={styles.tile} key={tile.id} data-selected={selection?.checked ?? false}>
            <button type="button" className={styles.open} aria-label={`Open ${tile.title}`} onClick={() => onOpen(tile)}>
              <MediaArtwork tile={tile} />
              <span className={styles.caption}>
                <strong>{tile.title}</strong>
                {tile.description && <span className="small muted">{tile.description}</span>}
                {tile.badge && <Badge tone={tile.badge.tone}>{tile.badge.label}</Badge>}
              </span>
            </button>
            {selection !== null && (
              <label className={styles.check}>
                <SelectionCheck label={`Select ${tile.title}`} {...selection} />
              </label>
            )}
            {action && <div className={styles.tileAction}>{action(tile)}</div>}
          </article>
        );
      })}
    </section>
  );
}

export function TitleDrawer({
  tile, onClose, children,
}: {
  tile: MediaTile;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <DetailDrawer title={tile.title} onClose={onClose}>
      <div className={styles.drawerSummary}>
        <MediaArtwork tile={tile} />
        <div className="stack">
          {tile.badge && <Badge tone={tile.badge.tone}>{tile.badge.label}</Badge>}
          {tile.description && <p className="muted">{tile.description}</p>}
        </div>
      </div>
      {children}
    </DetailDrawer>
  );
}

export function DetailDrawer({
  title, onClose, children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <ModalDialog className={`drawer ${styles.drawer}`} labelledBy={heading} onClose={onClose}>
      <header className="drawer-head">
        <h2 id={heading}>{title}</h2>
        <Button small onClick={onClose}>Close</Button>
      </header>
      <div className={`${styles.drawerBody} stack`}>
        {children}
      </div>
    </ModalDialog>
  );
}
