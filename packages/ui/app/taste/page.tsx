"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { useSharedApi } from "../../lib/useApi";
import type { MediaResponse } from "../../lib/types";
import { Shell } from "../../components/Shell";
import { QualityGateBar } from "../../components/MediaQualityBar";
import { Loading } from "../../components/ui";
import { TastePreferences } from "../../components/taste/TastePreferences";
import { TasteFavourites } from "../../components/taste/TasteFavourites";
import { mediaRowOf } from "../../lib/media-quality";

type TasteTab = "preferences" | "favourites";

function requestedTab(): TasteTab {
  const raw = new URLSearchParams(window.location.search).get("tab");
  return raw === "favourites" || raw === "hearts" || raw === "inbox"
    ? "favourites"
    : "preferences";
}

function TasteTabs({
  active,
  onChoose,
}: {
  active: TasteTab;
  onChoose: (tab: TasteTab) => void;
}) {
  const tabs: readonly { id: TasteTab; label: string }[] = [
    { id: "preferences", label: "Profile" },
    { id: "favourites", label: "Favourites" },
  ];

  function move(event: KeyboardEvent<HTMLDivElement>): void {
    const index = tabs.findIndex((entry) => entry.id === active);
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (index - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const target = tabs[next];
    if (target === undefined) return;
    onChoose(target.id);
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons[next]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Taste views"
      className="tabs"
      onKeyDown={move}
    >
      {tabs.map((entry) => (
        <button
          key={entry.id}
          type="button"
          role="tab"
          id={`taste-tab-${entry.id}`}
          aria-controls="taste-panel"
          aria-selected={active === entry.id}
          tabIndex={active === entry.id ? 0 : -1}
          className={`tab${active === entry.id ? " active" : ""}`}
          onClick={() => onChoose(entry.id)}
        >
          {entry.label}
        </button>
      ))}
    </div>
  );
}

export default function TastePage() {
  const [tab, setTab] = useState<TasteTab | null>(null);
  const media = useSharedApi<MediaResponse>("/api/media", { ttlMs: 60_000 });

  useEffect(() => {
    const apply = (): void => setTab(requestedTab());
    apply();
    window.addEventListener("popstate", apply);
    return () => window.removeEventListener("popstate", apply);
  }, []);

  const enabledTypes =
    media.data !== null && Array.isArray(media.data.enabled) ? media.data.enabled : null;
  const musicEnabled = enabledTypes === null || enabledTypes.includes("music");
  const activeTab: TasteTab | null =
    tab === null ? null : tab === "preferences" && !musicEnabled ? "favourites" : tab;

  function choose(next: TasteTab): void {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === "preferences") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }

  if (activeTab === null) {
    return (
      <Shell title="Taste" subtitle="Shape what music discovery recommends.">
        <Loading label="Opening taste" />
      </Shell>
    );
  }

  const tabs = musicEnabled ? (
    <TasteTabs active={activeTab} onChoose={choose} />
  ) : null;

  const musicRow = mediaRowOf(media.data, "music");
  const qualityBar = <QualityGateBar mediaType="music" quality={musicRow?.quality} />;

  if (activeTab === "preferences") {
    return <TastePreferences tabs={tabs} qualityBar={qualityBar} />;
  }

  return <TasteFavourites tabs={tabs} qualityBar={qualityBar} />;
}
