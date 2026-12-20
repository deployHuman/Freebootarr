"use client";

/**
 * One directory at a time, so a folder with hundreds of children stays a list
 * a person can read rather than a `<select>` they have to scroll blind.
 *
 * The server answers one level per request, filtering before it caps. This
 * control keeps that shape: a breadcrumb to go back up, a row per child, and a
 * filter that narrows the server's answer instead of hiding rows locally. When
 * the cap bites, the line that says so is always rendered — a list that ends
 * without saying why is the failure this control exists to prevent.
 *
 * The location and the chosen folder are independent. An unlisted manual path
 * can still be chosen, but only through an explicit confirmation.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, errorText } from "../../lib/api";
import type { FolderListingResponse, FolderListingView, PathEntryView } from "../../lib/types";
import { Button, ErrorNote } from "../ui";

const DEBOUNCE_MS = 250;

export interface PathBrowserProps {
  value?: string;
  onChange?: (path: string) => void;
  initialPath?: string;
  disabled?: boolean;
  id?: string;
  savedPath?: string | undefined;
  selectionStatus?: ReactNode;
}

/** A trailing slash is the same folder; `/` is the one path that keeps it. */
function normalisePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "";
  const withoutSlash = trimmed.replace(/\/+$/, "");
  return withoutSlash.length === 0 ? "/" : withoutSlash;
}

/** The directory a typed path sits in; null for something that is not absolute. */
function parentOf(value: string): string | null {
  const target = normalisePath(value);
  if (target.length === 0 || !target.startsWith("/")) return null;
  if (target === "/") return "/";
  const cut = target.lastIndexOf("/");
  return cut <= 0 ? "/" : target.slice(0, cut);
}

function prefixesOf(target: string): { name: string; path: string }[] {
  const parts = target.split("/").filter((part) => part.length > 0);
  const prefixes: { name: string; path: string }[] = [];
  let prefix = "";
  for (const part of parts) {
    prefix = `${prefix}/${part}`;
    prefixes.push({ name: part, path: prefix });
  }
  return prefixes;
}

function FolderRow({
  entry,
  shortcut,
  disabled,
  onOpen,
}: {
  entry: PathEntryView;
  shortcut?: boolean;
  disabled: boolean;
  onOpen: () => void;
}) {
  const id = useId();
  const details = [
    shortcut ? entry.share?.protocol.toUpperCase() : null,
    !entry.writable ? "Read-only" : null,
    entry.ephemeral ? "Container only" : null,
    shortcut ? entry.source : null,
  ].filter(Boolean).join(" · ");

  return (
    <li>
      <button
        type="button"
        className="button ghost folder-browser-open"
        title={entry.path}
        aria-labelledby={`${id}-name`}
        aria-describedby={details ? `${id}-details` : undefined}
        disabled={disabled}
        onClick={onOpen}
      >
        <svg className="folder-browser-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M2 5h6l2 2h8v9H2z" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
        <span className="folder-browser-entry">
          <span id={`${id}-name`}>{entry.name}</span>
          {details && <span className="small muted" id={`${id}-details`}>{details}</span>}
        </span>
        <span aria-hidden="true">›</span>
      </button>
    </li>
  );
}

export function PathBrowser({ value = "", onChange, initialPath, disabled = false, id, savedPath, selectionStatus }: PathBrowserProps) {
  const placesId = useId();
  const optionsId = useId();
  const addressErrorId = useId();
  const breadcrumb = useRef<HTMLElement>(null);
  const crumbList = useRef<HTMLOListElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const manualField = useRef<HTMLInputElement>(null);
  const addressButton = useRef<HTMLButtonElement>(null);
  const focusBreadcrumb = useRef(false);
  // `null` is the origin list; a string is that directory's children.
  const [path, setPath] = useState<string | null>(initialPath ?? null);
  const [history, setHistory] = useState<(string | null)[]>([]);
  const [origins, setOrigins] = useState<{ normal: PathEntryView[]; system?: PathEntryView[] }>({ normal: [] });
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [showSystem, setShowSystem] = useState(false);
  const [listing, setListing] = useState<FolderListingView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [typedTarget, setTypedTarget] = useState<string | null>(null);
  const [addressError, setAddressError] = useState(false);
  const [placesOpen, setPlacesOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (query === appliedQuery) return;
    const timer = setTimeout(() => setAppliedQuery(query), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, appliedQuery]);

  const requestedQuery = path === null ? "" : appliedQuery.trim();
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (path !== null) params.set("path", path);
    if (requestedQuery.length > 0) params.set("query", requestedQuery);
    if (showSystem) params.set("showSystem", "true");
    const search = params.toString();

    setLoading(true);
    setError(null);
    api<FolderListingResponse>(
      `/api/setup/folders${search.length === 0 ? "" : `?${search}`}`,
      { signal: controller.signal },
    ).then(
      (answer) => {
        if (controller.signal.aborted) return;
        setListing(answer.listing);
        if (answer.listing.origins && answer.listing.unreadable === null) {
          setOrigins((current) => ({ ...current, [showSystem ? "system" : "normal"]: answer.listing.entries }));
        }
        setLoading(false);
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setListing(null);
        setError(errorText(failure));
        setLoading(false);
      },
    );

    return () => controller.abort();
  }, [path, requestedQuery, showSystem, attempt]);

  useEffect(() => {
    if (focusBreadcrumb.current) {
      focusBreadcrumb.current = false;
      breadcrumb.current?.focus();
    }
  }, [attempt]);

  useEffect(() => {
    if (typing) manualField.current?.focus();
  }, [typing]);

  function navigate(next: string | null, manual = false): void {
    focusBreadcrumb.current = true;
    setPath(next);
    setTypedTarget(manual ? next : null);
    setTyping(false);
    setPlacesOpen(false);
    setQuery("");
    setAppliedQuery("");
    setError(null);
    setListing(null);
    setLoading(true);
    setAttempt((previous) => previous + 1);
  }

  function go(next: string | null, manual = false): void {
    if (next !== path) setHistory([...history, path]);
    navigate(next, manual);
  }

  function back(): void {
    const previous = history.at(-1);
    if (previous === undefined) return;
    setHistory(history.slice(0, -1));
    navigate(previous);
  }

  function retry(): void {
    focusBreadcrumb.current = true;
    setAttempt((previous) => previous + 1);
  }

  function clearQuery(): void {
    setQuery("");
    setAppliedQuery("");
    searchField.current?.focus();
  }

  const browsePath = listing !== null && !listing.origins ? listing.path : path;
  useEffect(() => {
    const list = crumbList.current;
    if (list !== null) list.scrollLeft = list.scrollWidth;
  }, [browsePath, typing]);

  const crumbs = [
    { name: "All places", path: null },
    ...(browsePath === null ? [] : [{ name: "/", path: "/" }, ...prefixesOf(browsePath)]),
  ];
  const parent = browsePath === null || browsePath === "/" ? null : listing?.parent ?? parentOf(browsePath);
  const originEntries = listing?.origins === true && listing.unreadable === null
    ? listing.entries
    : showSystem ? origins.system ?? origins.normal : origins.normal;
  const places = originEntries.filter((entry) => entry.path !== "/");
  const visiblePlaces = path === null
    ? places.filter(({ name }) => name.toLowerCase().includes(query.trim().toLowerCase()))
    : places;
  const emptySearch =
    listing !== null &&
    listing.unreadable === null &&
    (listing.origins
      ? query.trim().length > 0 && visiblePlaces.length === 0
      : requestedQuery.length > 0 && listing.entries.length === 0);

  const locked = disabled || loading;
  const unlisted = typedTarget !== null && (error !== null || listing?.unreadable != null);
  const choice = unlisted ? typedTarget : listing !== null && !listing.origins && listing.unreadable === null
    ? listing.path
    : null;
  const selected = choice !== null && normalisePath(choice) === normalisePath(value);

  function openAddress(): void {
    setTyped(browsePath ?? value);
    setAddressError(false);
    setTyping(true);
  }

  function closeAddress(): void {
    setTyping(false);
    addressButton.current?.focus();
  }

  return (
    <div className="folder-browser" id={id}>
      <div className="folder-browser-toolbar">
        <div className="row folder-browser-navigation">
          <button type="button" className="button ghost small" aria-label="Back" title="Back"
            disabled={disabled || history.length === 0} onClick={back}>
            <span aria-hidden="true">←</span>
          </button>
          <button type="button" className="button ghost small" aria-label="Up" title="Up"
            disabled={disabled || browsePath === null} onClick={() => go(parent)}>
            <span aria-hidden="true">↑</span>
          </button>
        </div>
        <nav ref={breadcrumb} className="folder-browser-address" tabIndex={-1} aria-label="Folder path">
          {typing ? (
            <form className="folder-browser-address-form" onSubmit={(event) => {
              event.preventDefault();
              const target = normalisePath(typed);
              if (!target.startsWith("/")) {
                setAddressError(true);
                return;
              }
              go(target, true);
            }}>
              <input
                ref={manualField}
                className="input"
                type="text"
                aria-label="Folder path"
                aria-invalid={addressError || undefined}
                aria-describedby={addressError ? addressErrorId : undefined}
                placeholder="/mnt/nas/movies"
                value={typed}
                disabled={disabled}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setAddressError(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    closeAddress();
                  }
                }}
              />
              <Button type="submit" small disabled={disabled}>Go</Button>
            </form>
          ) : (
            <ol ref={crumbList} className="folder-browser-crumbs">
              {crumbs.map((crumb, index) => (
                <li key={crumb.path ?? ""}>
                  {index > 0 && <span aria-hidden="true">›</span>}
                  {index === crumbs.length - 1 ? (
                    <button type="button" className="button ghost small" aria-current="location"
                      disabled={disabled} onClick={openAddress}>{crumb.name}</button>
                  ) : (
                    <Button small variant="ghost" disabled={disabled} onClick={() => go(crumb.path)}>
                      {crumb.name}
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          )}
          <button ref={addressButton} type="button" className="button ghost small folder-browser-edit"
            aria-label={typing ? "Cancel path edit" : "Edit folder path"}
            title={typing ? "Cancel path edit" : "Type or paste a server path"}
            disabled={disabled} onClick={typing ? closeAddress : openAddress}>
            <span aria-hidden="true">{typing ? "×" : "✎"}</span>
          </button>
        </nav>
        <input
          ref={searchField}
          className="input input-inline"
          type="search"
          aria-label="Filter folders by name"
          placeholder="Filter folders"
          value={query}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button
          type="button"
          className="button ghost small folder-browser-places-toggle"
          aria-expanded={placesOpen}
          aria-controls={placesId}
          disabled={disabled}
          onClick={() => setPlacesOpen(!placesOpen)}
        >
          Places
        </button>
        <button type="button" className="button ghost small folder-browser-options-toggle" aria-label="Folder options"
          aria-expanded={optionsOpen} aria-controls={optionsId} disabled={disabled}
          onClick={() => setOptionsOpen(!optionsOpen)}>
          <span aria-hidden="true">⋯</span>
        </button>
        <div className="folder-browser-options" id={optionsId} hidden={!optionsOpen}>
          <label className="row small">
            <input type="checkbox" checked={showSystem} disabled={disabled}
              onChange={(event) => setShowSystem(event.target.checked)} />
            Show system folders
          </label>
        </div>
        {typing && addressError && (
          <p className="folder-browser-address-error small" role="alert" id={addressErrorId}>
            Enter an absolute server path starting with /.
          </p>
        )}
      </div>

      <div className="folder-browser-body">
        <section className="folder-browser-places" id={placesId} data-open={placesOpen} aria-label="Quick access">
          <h3>Quick access</h3>
          <ul className="folder-browser-list" role="list">
            <li>
              <Button small variant="ghost" disabled={disabled || browsePath === null} onClick={() => go(null)}>
                All places
              </Button>
            </li>
            {savedPath && (
              <li><Button small variant="ghost" title={savedPath} disabled={disabled || browsePath === savedPath}
                onClick={() => go(savedPath)}>Saved folder</Button></li>
            )}
            {browsePath !== null && places.map((entry) => (
              <FolderRow
                key={entry.path}
                entry={entry}
                shortcut
                disabled={disabled}
                onOpen={() => go(entry.path)}
              />
            ))}
            <li>
              <Button small variant="ghost" disabled={disabled || browsePath === "/"} onClick={() => go("/")}>
                Filesystem root
              </Button>
            </li>
          </ul>
        </section>

        <div className="folder-browser-contents" aria-label="Folder contents" role="region">
          <div className="folder-browser-list-heading">Name</div>
          {loading && (
            <p className="small muted" role="status">Loading folders…</p>
          )}

          {(error !== null || (listing !== null && listing.unreadable !== null)) && (
            <ErrorNote>
              {error ?? listing?.unreadable}{" "}
              <Button small variant="ghost" disabled={locked} onClick={retry}>
                Try again
              </Button>
            </ErrorNote>
          )}

          {listing !== null && listing.truncated && (
            <p className="small muted">
              {`Showing the first ${listing.entries.length} of ${listing.total} folders — refine the search to reach the rest.`}
            </p>
          )}

          {emptySearch && (
            <div className="row">
              <span className="small muted">{`No folder name matches “${listing?.origins ? query.trim() : requestedQuery}”.`}</span>
              <Button small variant="ghost" disabled={locked} onClick={clearQuery}>
                Clear
              </Button>
            </div>
          )}

          {listing !== null && listing.unreadable === null && (listing.origins ? visiblePlaces : listing.entries).length > 0 && (
            <ul className="folder-browser-list" aria-label="Folders" role="list">
              {(listing.origins ? visiblePlaces : listing.entries).map((entry) => (
                <FolderRow key={entry.path} entry={entry} shortcut={listing.origins} disabled={locked} onOpen={() => go(entry.path)} />
              ))}
            </ul>
          )}

          {listing !== null && listing.unreadable === null && (listing.origins ? places.length === 0 : listing.entries.length === 0) && !emptySearch && (
            <p className="small muted">
              {listing.origins
                ? "No mounted folder to choose here. This install sees only folders mounted into its container — mount one (or a NAS share), restart it, and it appears here. Find “Show system folders” in Folder options to see the container’s own filesystem."
                : "No folders in this directory."}
            </p>
          )}
        </div>
      </div>
      <div className="folder-browser-footer">
        <div className="small folder-browser-footer-info">
          <p className="muted">{browsePath === null
            ? onChange === undefined ? "Open a location to view its folders." : "Open a location to choose a folder."
            : <>Browsing: <code>{browsePath}</code></>}</p>
          {unlisted && onChange !== undefined && <p className="muted">This path was not verified. Use it only if the server can access it.</p>}
          {selectionStatus}
        </div>
        {onChange !== undefined && <button
          type="button"
          className="button primary small"
          disabled={locked || typing || choice === null}
          aria-disabled={selected || undefined}
          onClick={() => { if (!selected && choice !== null) onChange(choice); }}
        >
          {selected ? "Folder selected" : unlisted ? "Use typed path" : "Use this folder"}
        </button>}
      </div>
    </div>
  );
}
