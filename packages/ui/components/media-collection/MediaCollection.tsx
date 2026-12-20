"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { MediaType } from "../../lib/types";
import { ModalDialog } from "../controls/ModalDialog";
import {
  ActionMenu,
  Badge,
  Button,
  Icon,
  IconButton,
  ViewSwitcher,
  type ActionMenuItem,
  type IconName,
} from "../ui";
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

/**
 * The actions a tile exposes. One descriptor renders as the poster overlay in
 * the grid and as an inline row in the list and detail drawer, so a card has
 * one definition of what it can do.
 */
export interface TileOverlayAction {
  readonly id: string;
  readonly icon: IconName;
  /** The accessible name; it names the title as well as the verb. */
  readonly label: string;
  readonly text?: string | undefined;
  readonly title?: string | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly href?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly pressed?: boolean | undefined;
}

export interface TileOverlay {
  readonly primary?: TileOverlayAction | undefined;
  readonly quick?: readonly TileOverlayAction[] | undefined;
  readonly menu?: {
    readonly label: string;
    readonly items: readonly ActionMenuItem[];
    readonly onOpen?: (() => void) | undefined;
  } | undefined;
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

function hasOverlayActions(overlay: TileOverlay): boolean {
  return overlay.primary !== undefined ||
    (overlay.quick?.length ?? 0) > 0 ||
    (overlay.menu !== undefined && overlay.menu.items.length > 0);
}

function ActionContent({ action, showText }: { action: TileOverlayAction; showText: boolean }) {
  return (
    <>
      <Icon name={action.icon} />
      {showText && action.text !== undefined && <span>{action.text}</span>}
    </>
  );
}

function TileActionLink({
  action, className, showText = false,
}: {
  action: TileOverlayAction;
  className?: string | undefined;
  showText?: boolean;
}) {
  const title = action.title ?? action.label;
  if (action.href !== undefined) {
    return (
      <a className={className} href={action.href} aria-label={action.label} title={title}>
        <ActionContent action={action} showText={showText} />
      </a>
    );
  }
  return (
    <button
      type="button"
      className={className}
      aria-label={action.label}
      title={title}
      aria-pressed={action.pressed}
      disabled={action.disabled}
      onClick={action.onClick}
    >
      <ActionContent action={action} showText={showText} />
    </button>
  );
}

function QuickAndMenu({
  overlay, actionClass, placement,
}: {
  overlay: TileOverlay;
  actionClass?: string | undefined;
  placement: "above" | "below";
}) {
  return (
    <>
      {overlay.quick?.map((action) => action.href !== undefined
        ? <TileActionLink key={action.id} action={action} className={actionClass} />
        : (
          <IconButton
            key={action.id}
            label={action.label}
            icon={action.icon}
            onClick={action.onClick}
            disabled={action.disabled}
            pressed={action.pressed}
            title={action.title}
            className={actionClass}
          />
        ))}
      {overlay.menu !== undefined && overlay.menu.items.length > 0 && (
        <ActionMenu
          label={overlay.menu.label}
          items={overlay.menu.items}
          onOpen={overlay.menu.onOpen}
          icon="more"
          triggerClassName={actionClass}
          placement={placement}
        />
      )}
    </>
  );
}

function CardOverlay({ overlay }: { overlay: TileOverlay }) {
  if (!hasOverlayActions(overlay)) return null;
  const hasCorner = (overlay.quick?.length ?? 0) > 0 ||
    (overlay.menu !== undefined && overlay.menu.items.length > 0);
  return (
    <div className={styles.overlay}>
      {overlay.primary !== undefined && (
        <TileActionLink action={overlay.primary} className={styles.primaryAction} showText />
      )}
      {hasCorner && (
        <div className={styles.quickActions}>
          <QuickAndMenu overlay={overlay} actionClass={styles.overlayAction} placement="above" />
        </div>
      )}
    </div>
  );
}

/** The same tile actions without the poster overlay, for lists and drawers. */
export function TileActions({ overlay }: { overlay: TileOverlay }) {
  if (!hasOverlayActions(overlay)) return null;
  return (
    <div className={styles.inlineActions}>
      {overlay.primary !== undefined && (
        <TileActionLink action={overlay.primary} className={styles.inlinePrimary} showText />
      )}
      <QuickAndMenu overlay={overlay} actionClass={styles.inlineAction} placement="below" />
    </div>
  );
}

export function Collection<T extends MediaTile>({
  label, tiles, layout, onOpen, select, overlay, action,
}: {
  label: string;
  tiles: readonly T[];
  layout: Layout;
  onOpen: (tile: T) => void;
  select?: ((tile: T) => { checked: boolean; partial?: boolean; disabled?: boolean; onToggle: () => void } | null) | undefined;
  overlay?: ((tile: T) => TileOverlay | undefined) | undefined;
  /** Legacy inline actions for callers that do not use the card overlay. */
  action?: ((tile: T) => ReactNode) | undefined;
}) {
  return (
    <section className={`${styles.collection} ${styles[layout]}`} aria-label={label}>
      {tiles.map((tile) => {
        const selection = select?.(tile) ?? null;
        const tileOverlay = overlay?.(tile);
        return (
          <article
            className={styles.tile}
            key={tile.id}
            data-media={tile.media}
            data-selected={selection?.checked ?? false}
          >
            <button type="button" className={styles.open} aria-label={`Open ${tile.title}`} onClick={() => onOpen(tile)}>
              <MediaArtwork tile={tile} />
              <span className={styles.caption}>
                <strong>{tile.title}</strong>
                {tile.description && <span className="small muted">{tile.description}</span>}
                {tile.badge && (
                  <span className={styles.badge}>
                    <Badge tone={tile.badge.tone}>{tile.badge.label}</Badge>
                  </span>
                )}
              </span>
            </button>
            {layout === "grid" && tileOverlay !== undefined && <CardOverlay overlay={tileOverlay} />}
            {selection !== null && (
              <label className={styles.check}>
                <SelectionCheck label={`Select ${tile.title}`} {...selection} />
              </label>
            )}
            {layout === "list" && tileOverlay !== undefined && (
              <div className={styles.tileAction}>
                <TileActions overlay={tileOverlay} />
              </div>
            )}
            {tileOverlay === undefined && action !== undefined && (
              <div className={styles.tileAction}>{action(tile)}</div>
            )}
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
