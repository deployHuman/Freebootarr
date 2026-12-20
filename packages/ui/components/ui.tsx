"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { PageWindow } from "../lib/page";
import type { Feature, FeatureStatus, Outcome } from "../lib/types";

export function Card({
  id,
  title,
  subtitle,
  actions,
  children,
  tight,
  collapsed = false,
}: {
  /** An anchor a group rail can scroll to. */
  id?: string;
  title?: ReactNode;
  subtitle?: ReactNode | undefined;
  actions?: ReactNode;
  children: ReactNode;
  tight?: boolean;
  /** The body is hidden, the header and its counts stay. */
  collapsed?: boolean;
}) {
  return (
    <section className={collapsed ? "card card-collapsed" : "card"} id={id}>
      {title !== undefined && (
        <header className="card-head">
          <div>
            <h2 className="card-title">{title}</h2>
            {subtitle !== undefined && <div className="card-sub">{subtitle}</div>}
          </div>
          {actions !== undefined && <div className="card-actions">{actions}</div>}
        </header>
      )}
      <div className={tight === true ? "card-body tight" : "card-body"}>{children}</div>
    </section>
  );
}

export function Table({ label, children, style }: { label: string; children: ReactNode; style?: CSSProperties }) {
  return (
    <div className="table-scroll" role="region" aria-label={label} tabIndex={0} style={style}>
      <table className="table">{children}</table>
    </div>
  );
}

export function ViewSwitcher({ label, children }: { label: string; children: ReactNode }) {
  return <div className="tabs" role="group" aria-label={label}>{children}</div>;
}

export function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode | undefined;
  tone?: "amber" | "green" | "red" | "blue" | undefined;
}) {
  const color =
    tone === undefined
      ? undefined
      : { color: `var(--${tone})` };
  return (
    <div className="card stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={color}>
        {value}
      </div>
      {hint !== undefined && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export function Badge({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  return <Badge tone={outcome}>{outcome.replace("_", " ")}</Badge>;
}

export function StatusBadge({ status }: { status: FeatureStatus }) {
  return <Badge tone={status}>{status}</Badge>;
}

export function Button({
  children,
  onClick,
  variant,
  disabled,
  small,
  type,
  title,
  ariaLabel,
  ariaExpanded,
  ariaControls,
}: {
  children: ReactNode;
  onClick?: (() => void) | undefined;
  variant?: "primary" | "ghost" | "danger" | undefined;
  disabled?: boolean | undefined;
  small?: boolean | undefined;
  type?: "button" | "submit" | undefined;
  title?: string | undefined;
  ariaLabel?: string | undefined;
  ariaExpanded?: boolean | undefined;
  ariaControls?: string | undefined;
}) {
  const classes = ["button", variant ?? "", small === true ? "small" : ""]
    .filter((value) => value.length > 0)
    .join(" ");
  return (
    <button
      type={type ?? "button"}
      className={classes}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
    >
      {children}
    </button>
  );
}


export type IconName = "plus" | "check" | "heart" | "heart-filled" | "more" | "pencil";

const ICON_PATHS: Record<IconName, ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="m5 12.5 4.5 4.5L19 7" />,
  heart: <path d="M12 20.2S4.5 15.2 4.5 9.9A4.2 4.2 0 0 1 8.7 5.7c1.4 0 2.6.7 3.3 1.8.7-1.1 1.9-1.8 3.3-1.8a4.2 4.2 0 0 1 4.2 4.2c0 5.3-7.5 10.3-7.5 10.3Z" />,
  "heart-filled": <path fill="currentColor" d="M12 20.2S4.5 15.2 4.5 9.9A4.2 4.2 0 0 1 8.7 5.7c1.4 0 2.6.7 3.3 1.8.7-1.1 1.9-1.8 3.3-1.8a4.2 4.2 0 0 1 4.2 4.2c0 5.3-7.5 10.3-7.5 10.3Z" />,
  more: (
    <>
      <circle cx="12" cy="5.5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="18.5" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  pencil: <path d="M4 20h4L19.2 8.8a2.1 2.1 0 0 0 0-3l-1-1a2.1 2.1 0 0 0-3 0L4 16v4Z" />,
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICON_PATHS[name]}
    </svg>
  );
}

export function IconButton({
  label,
  icon,
  onClick,
  disabled,
  pressed,
  title,
  className,
}: {
  label: string;
  icon: IconName;
  onClick?: (() => void) | undefined;
  disabled?: boolean | undefined;
  pressed?: boolean | undefined;
  title?: string | undefined;
  className?: string | undefined;
}) {
  return (
    <button
      type="button"
      className={className === undefined ? "icon-button" : `icon-button ${className}`}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  );
}

export interface ActionMenuItem {
  readonly id: string;
  readonly label: string;
  readonly onSelect?: () => void;
  /** An external link rendered as a menu item anchor, opened in a new tab. */
  readonly href?: string;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}

/**
 * A compact menu beside a primary action. The trigger and every item are
 * keyboard-reachable, Escape closes the menu and returns focus to the trigger,
 * and a click outside closes it — enough for a card grid without a popover
 * library.
 */
export function ActionMenu({
  label,
  items,
  onOpen,
  icon,
  triggerClassName,
  placement = "below",
}: {
  label: string;
  items: readonly ActionMenuItem[];
  onOpen?: (() => void) | undefined;
  icon?: IconName | undefined;
  triggerClassName?: string | undefined;
  placement?: "below" | "above" | undefined;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent): void => {
      if (root.current !== null && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  if (items.length === 0) return null;
  const itemStyle: CSSProperties = {
    display: "block",
    width: "100%",
    padding: "5px 9px",
    border: 0,
    borderRadius: "5px",
    background: "transparent",
    color: "var(--text)",
    font: "inherit",
    fontSize: "12px",
    textAlign: "left",
    textDecoration: "none",
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
  return (
    <div ref={root} style={{ position: "relative", display: "inline-flex" }}>
      <button
        ref={trigger}
        type="button"
        className={icon === undefined
          ? "button small ghost"
          : triggerClassName === undefined ? "icon-button" : `icon-button ${triggerClassName}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        style={icon === undefined ? { padding: "4px 7px" } : undefined}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) onOpen?.();
        }}
      >
        {icon === undefined ? <span aria-hidden="true">▾</span> : <Icon name={icon} />}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={label}
          style={{
            position: "absolute",
            insetInlineEnd: 0,
            ...(placement === "above"
              ? { bottom: "100%", marginBottom: "4px" }
              : { top: "100%", marginTop: "4px" }),
            zIndex: 30,
            minWidth: "170px",
            padding: "4px",
            display: "grid",
            gap: "2px",
            background: "var(--surface)",
            border: "1px solid var(--border-strong)",
            borderRadius: "8px",
            boxShadow: "0 8px 24px rgb(0 0 0 / 35%)",
          }}
        >
          {items.map((item) => {
            const style: CSSProperties =
              item.danger === true
                ? { ...itemStyle, color: "var(--red)" }
                : itemStyle;
            if (item.href !== undefined) {
              return (
                <a
                  key={item.id}
                  role="menuitem"
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                  style={style}
                  onClick={() => setOpen(false)}
                >
                  {item.label}
                </a>
              );
            }
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className="button small ghost"
                disabled={item.disabled === true}
                style={style}
                onClick={() => {
                  setOpen(false);
                  item.onSelect?.();
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode | undefined;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint !== undefined && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-title">{title}</div>
      {children}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <div className="error-note" role="alert">{children}</div>;
}

/** A non-fatal warning the person should see before acting, not an error. */
export function WarningNote({
  title,
  children,
}: {
  title?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="warning-note" role="status">
      {title !== undefined && (
        <>
          <strong>{title}</strong>{" "}
        </>
      )}
      {children}
    </div>
  );
}

export function Loading({ label }: { label?: string }) {
  return (
    <div className="empty" role="status">
      <span className="spin" aria-hidden="true" /> <span style={{ marginLeft: 8 }}>{label ?? "Loading"}</span>
    </div>
  );
}

/**
 * A placeholder that names what is missing.
 *
 * `blockedBy` is required, because "coming soon" with no dependency is a
 * promise; naming the blocker is a plan. The status comes from the server's
 * feature matrix at the call site, so this panel cannot outlive the feature.
 */
export function Planned({
  title,
  children,
  blockedBy,
  doc,
  status = "planned",
}: {
  title: string;
  children: ReactNode;
  blockedBy?: string | undefined;
  doc?: string | undefined;
  status?: FeatureStatus | undefined;
}) {
  return (
    <div className="planned-panel">
      <div className="planned-head">
        <span className="planned-title">{title}</span>
        <StatusBadge status={status} />
      </div>
      <div className="planned-body">{children}</div>
      {(blockedBy !== undefined || doc !== undefined) && (
        <dl className="planned-meta">
          {blockedBy !== undefined && (
            <div>
              <dt>Blocked by</dt>
              <dd>{blockedBy}</dd>
            </div>
          )}
          {doc !== undefined && (
            <div>
              <dt>Design</dt>
              <dd className="mono">{doc}</dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}

/** Placeholder status taken from the feature matrix, so it cannot drift. */
export function featureOf(features: Feature[] | undefined, id: string): Feature | undefined {
  return features?.find((feature) => feature.id === id);
}

export function Meter({
  label,
  value,
  max,
  tone,
  suffix,
}: {
  label: string;
  value: number;
  max: number;
  tone?: "green" | "red" | "blue" | undefined;
  suffix?: ReactNode;
}) {
  const width = max <= 0 ? 0 : Math.max(2, Math.round((value / max) * 100));
  return (
    <div className="meter-row">
      <div className="meter-label" title={label}>
        {label}
      </div>
      <div className={`bar ${tone ?? ""}`}>
        <span style={{ width: `${width}%` }} />
      </div>
      <div className="meter-value">{suffix ?? value}</div>
    </div>
  );
}

export function KeyValue({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([key, value]) => (
        <div key={key} style={{ display: "contents" }}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PageIntro({ children }: { children: ReactNode }) {
  return <p className="page-intro">{children}</p>;
}

export function formatDate(iso: string | null): string {
  if (iso === null) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatRelative(iso: string | null): string {
  if (iso === null) return "never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

export function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export type { PageWindow } from "../lib/page";

/**
 * "Show more" for a list the server pages.
 *
 * One component for every collection view: the page sizes and the copy had
 * been spelled out per page, so a change to the step or the sentence needed
 * three edits.
 */

export function ShowMore({
  page,
  step = 100,
  onMore,
}: {
  page: PageWindow | undefined;
  step?: number;
  onMore: () => void;
}) {
  if (page === undefined || page.returned >= page.total) return null;
  return (
    <div className="toolbar" style={{ marginTop: 12 }}>
      <Button onClick={onMore}>Show {step} more</Button>
      <span className="small muted">
        showing {page.returned} of {page.total}
      </span>
    </div>
  );
}
