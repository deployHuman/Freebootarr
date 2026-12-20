"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useSharedApi } from "../lib/useApi";
import type { Feature, FeatureStatus, MediaResponse, MediaType, Overview } from "../lib/types";
import { AuthGate } from "./AuthGate";
import { BrandLockup } from "./Brand";

interface NavItem {
  href: string;
  label: string;
  /**
   * The matrix row this screen is the entry point for. A screen with no row
   * gets no marker: inventing one would be the same dishonesty the matrix
   * exists to prevent, only in the other direction.
   */
  feature?: string;
  /**
   * The one media type this screen belongs to. Entries with no `media` field
   * are shared and never gate: a wrong gate hides a page a person needs, which
   * is worse than an ungated page. Taste used to be music-only, but its
   * Favourites view spans every media type, so it is shared now too.
   */
  media?: MediaType;
  /** A short sub-label shown beside the link (Discover → New). */
  sublabel?: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

/**
 * Grouped by the job a person is doing, not by the entity they touch.
 *
 * Media puts the user's collection, discovery and preferences together.
 * Library leads because it is the page a returning person starts from.
 * Activity is what is happening, Settings is how it behaves, and System is
 * where the dashboard answers questions about the engine.
 */
const NAV: NavGroup[] = [
  {
    label: "Media",
    items: [
      { href: "/library", label: "Library", feature: "library.catalog" },
      { href: "/discover", label: "Discover", feature: "discover" },
      // Taste is shared because its Favourites view accepts media-server hearts
      // for every media type; its Preferences view shows the music editor.
      { href: "/taste", label: "Taste", feature: "taste" },
    ],
  },
  {
    label: "Activity",
    items: [
      { href: "/downloads", label: "Downloads", feature: "downloads.queue" },
      { href: "/events", label: "Events", feature: "events.feed" },
    ],
  },
  {
    label: "Settings",
    items: [
      { href: "/settings", label: "Settings", feature: "settings.scoring" },
      { href: "/storage", label: "Storage", feature: "storage" },
    ],
  },
  {
    label: "System",
    items: [
      { href: "/dashboard", label: "Dashboard", feature: "overview" },
      { href: "/logs", label: "Logs", feature: "logs.viewer" },
      { href: "/plugins", label: "Plugins", feature: "plugins.manifest" },
      { href: "/diagnostics", label: "Diagnostics", feature: "diagnostics" },
    ],
  },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The one entry a path belongs to. For example, a nested path is inside its parent by
 * prefix, so without this both would claim `aria-current="page"`.
 */
function activeHref(pathname: string): string | null {
  let best: string | null = null;
  for (const group of NAV) {
    for (const item of group.items) {
      if (isActive(pathname, item.href) && (best === null || item.href.length > best.length)) {
        best = item.href;
      }
    }
  }
  return best;
}

export function Shell({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "/";
  const current = activeHref(pathname);
  const [menuOpen, setMenuOpen] = useState(false);
  const overview = useSharedApi<Overview>("/api/overview");
  // The matrix is the authority on whether an area is missing. A failed or
  // in-flight load leaves every status unknown, and an unknown state shows no
  // marker rather than a stale "soon" the server has already disproved.
  const features = useSharedApi<{ counts: unknown; features: Feature[] }>("/api/features", {
    // The matrix changes on deploy, not between two clicks.
    ttlMs: 60_000,
  });
  const media = useSharedApi<MediaResponse>("/api/media", { ttlMs: 60_000 });
  const schema = overview.data?.schema;

  const statusOf = (id: string | undefined): FeatureStatus | undefined =>
    id === undefined ? undefined : features.data?.features.find((item) => item.id === id)?.status;

  /**
   * One read per mount, and an absent entry means shared. A failed, in-flight
   * or malformed `/api/media` renders everything: a nav that empties itself on
   * a failed read is a worse failure than a stale link, and unknown is not
   * disabled. Shared entries never gate.
   */
  const mediaData = media.data;
  const enabledTypes =
    mediaData !== null && Array.isArray(mediaData.enabled) ? mediaData.enabled : null;
  const mediaOn = (type: MediaType | undefined): boolean =>
    type === undefined || enabledTypes === null || enabledTypes.includes(type);

  const counts: Record<string, number | undefined> = {
    "/events": overview.data?.events.total,
  };

  // The shell is built first and handed to the gate, so the gate can replace it
  // wholesale when the server asks for a credential. Indenting the whole tree
  // one level deeper would make every future edit of this file a conflict for no
  // gain.
  const shell = (
    <div className="shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <aside className="sidebar" data-menu-open={menuOpen}>
        <div className="sidebar-heading">
          <BrandLockup href="/" />
          <button
            className="button sidebar-toggle"
            type="button"
            aria-controls="primary-navigation"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            Menu
          </button>
        </div>

        <nav id="primary-navigation" aria-label="Primary">
          {NAV.map((group) => {
            const visible = group.items.filter((item) => mediaOn(item.media));
            // A group whose every entry is hidden has no label either; a bare
            // heading over nothing reads like a bug.
            if (visible.length === 0) return null;
            const labelId = `nav-${group.label.toLowerCase()}`;
            return (
              <div className="nav-group" role="group" aria-labelledby={labelId} key={group.label}>
                <h2 className="nav-label" id={labelId}>{group.label}</h2>
                <ul className="nav-items" role="list">
                  {visible.map((item) => {
                    const status = statusOf(item.feature);
                    const active = item.href === current;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          // Prefetching every route behind the menu issued a
                          // HEAD (and often an RSC GET) for each of ~25 links at
                          // once, which is a request storm for a page a person
                          // has not asked for. The static export answers in
                          // milliseconds when they do ask.
                          prefetch={false}
                          className={`nav-link${active ? " active" : ""}`}
                          aria-current={active ? "page" : undefined}
                          onNavigate={() => setMenuOpen(false)}
                          data-feature={item.feature ?? ""}
                          data-status={status ?? "unknown"}
                          data-scope={item.media ?? ""}
                        >
                          <span>{item.label}</span>
                          {item.sublabel !== undefined && (
                            <span className="nav-sublabel">{item.sublabel}</span>
                          )}
                          {item.media !== undefined && (
                            <span className="nav-scope">{item.media}</span>
                          )}
                          {status === "planned" ? (
                            <span className="nav-count">soon</span>
                          ) : counts[item.href] !== undefined ? (
                            <span className="nav-count">{counts[item.href]}</span>
                          ) : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        <div className="sidebar-schema">
          <div className="small faint">schema</div>
          <div className="mono small" style={{ color: "var(--muted)" }}>
            v{schema ?? "…"}
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div>
            <h1 className="topbar-title">{title}</h1>
            {subtitle !== undefined && <div className="topbar-sub">{subtitle}</div>}
          </div>
          <div className="topbar-spacer" />
          {actions}
        </header>
        <main className="content" id="main-content" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );

  return <AuthGate>{shell}</AuthGate>;
}
