"use client";

import { useId, useState } from "react";
import type { DragEvent, ReactNode } from "react";
import type { SitesResponse } from "../../../lib/types";
import { useApi } from "../../../lib/useApi";
import { Button } from "../../ui";
import { describedBy, FieldFrame } from "../FieldFrame";
import { SitePool } from "./SitePool";
import { TierCard } from "./TierCard";
import {
  appendTier,
  assignSite,
  moveTier,
  removeTier,
  seedTiersFromSites,
  tierProblems,
  type SiteTiers,
} from "./order";
import type { DragItem, SiteChoice } from "./types";
import styles from "./tier-list.module.css";

export interface TierListEditorProps {
  label: ReactNode;
  tiers: SiteTiers;
  onChange: (tiers: string[][]) => void;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

/**
 * A media type's search order: either every enabled site in one implicit
 * parallel tier, or an ordered list of tiers searched one after another.
 */
export function TierListEditor({
  label,
  tiers,
  onChange,
  disabled = false,
  error = null,
  hint = null,
}: TierListEditorProps) {
  const id = useId();
  const [localError, setLocalError] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragItem | null>(null);
  const sites = useApi<SitesResponse>("/api/sites");
  const rows = sites.data?.sites ?? [];
  const sitesReady = sites.data !== null;
  const ordered = tiers.length > 0;
  const shownError = error ?? localError ?? tierProblems(tiers)[0] ?? null;

  const choices = new Map<string, SiteChoice>(
    rows.map((row) => [
      row.id,
      { id: row.id, name: row.name, enabled: row.enabled, configured: true },
    ]),
  );
  const assigned = new Set<string>();
  for (const tier of tiers) {
    for (const siteId of tier) assigned.add(siteId);
  }
  const poolSites = rows
    .filter((row) => !assigned.has(row.id))
    .map((row) => ({
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      configured: true,
    }));

  function emit(next: string[][]): void {
    setLocalError(null);
    onChange(next);
  }

  function chooseAll(): void {
    setDrag(null);
    setLocalError(null);
    onChange([]);
  }

  function chooseOrdered(): void {
    if (tiers.length > 0) return;
    if (rows.length === 0) {
      setLocalError("No sites are configured yet.");
      return;
    }
    const enabled = rows.filter((row) => row.enabled).map((row) => row.id);
    setLocalError(null);
    onChange(seedTiersFromSites(enabled.length > 0 ? enabled : rows.map((row) => row.id)));
  }

  function startSiteDrag(event: DragEvent<HTMLLIElement>, siteId: string): void {
    setDrag({ kind: "site", siteId });
    event.dataTransfer?.setData("text/plain", siteId);
  }

  function startTierDrag(event: DragEvent<HTMLElement>, index: number): void {
    setDrag({ kind: "tier", index });
    event.dataTransfer?.setData("text/plain", `tier:${index}`);
  }

  function dragOver(event: DragEvent<HTMLElement>): void {
    if (disabled) return;
    event.preventDefault();
  }

  function dragFromTransfer(event: DragEvent<HTMLElement>): DragItem | null {
    const raw = event.dataTransfer?.getData("text/plain") ?? "";
    if (raw === "") return null;
    if (raw.startsWith("tier:")) {
      const index = Number(raw.slice("tier:".length));
      if (Number.isInteger(index)) return { kind: "tier", index };
    }
    return { kind: "site", siteId: raw };
  }

  function dropOnTier(event: DragEvent<HTMLElement>, tierIndex: number): void {
    if (disabled) return;
    event.preventDefault();
    const item = drag ?? dragFromTransfer(event);
    setDrag(null);
    if (item === null) return;
    if (item.kind === "site") emit(assignSite(tiers, item.siteId, tierIndex));
    else emit(moveTier(tiers, item.index, tierIndex));
  }

  function dropOnPool(event: DragEvent<HTMLElement>): void {
    if (disabled) return;
    event.preventDefault();
    const item = drag ?? dragFromTransfer(event);
    setDrag(null);
    if (item?.kind === "site") emit(assignSite(tiers, item.siteId, null));
  }

  return (
    <FieldFrame id={id} label={label} hint={hint} error={shownError} group>
      {sites.error !== null ? (
        <div className="small" style={{ color: "var(--red)" }}>
          Sites could not be loaded: {sites.error}
        </div>
      ) : null}
      <div className="stack" role="radiogroup" aria-labelledby={`${id}-label`}>
        <label className={styles.mode}>
          <input
            type="radio"
            name={`${id}-mode`}
            checked={!ordered}
            onChange={chooseAll}
            disabled={disabled}
          />
          <span>All enabled sites</span>
        </label>
        <label className={styles.mode}>
          <input
            type="radio"
            name={`${id}-mode`}
            checked={ordered}
            onChange={chooseOrdered}
            disabled={disabled || (!sitesReady && !ordered)}
          />
          <span>Ordered tiers</span>
        </label>
        {ordered ? (
          <div
            className={styles.ordered}
            role="group"
            aria-label="Ordered search tiers"
            aria-describedby={describedBy(id, hint, shownError)}
          >
            {sites.loading && !sitesReady ? (
              <span className="small faint">Loading sites…</span>
            ) : null}
            <ol className={styles.tiers}>
              {tiers.map((siteIds, index) => (
                <TierCard
                  key={index}
                  tierIndex={index}
                  tierCount={tiers.length}
                  siteIds={siteIds}
                  sites={choices}
                  sitesReady={sitesReady}
                  disabled={disabled}
                  onStartSiteDrag={startSiteDrag}
                  onStartTierDrag={startTierDrag}
                  onDragEnd={() => setDrag(null)}
                  onDragOver={dragOver}
                  onDrop={dropOnTier}
                  onAssignSite={(siteId, toTierIndex) =>
                    emit(assignSite(tiers, siteId, toTierIndex))
                  }
                  onMoveTier={(from, to) => emit(moveTier(tiers, from, to))}
                  onRemoveTier={(index) => emit(removeTier(tiers, index))}
                />
              ))}
            </ol>
            <div className="row">
              <Button small disabled={disabled} onClick={() => emit(appendTier(tiers))}>
                Add tier
              </Button>
            </div>
            <SitePool
              sites={poolSites}
              tierCount={tiers.length}
              disabled={disabled}
              onStartSiteDrag={startSiteDrag}
              onDragEnd={() => setDrag(null)}
              onDragOver={dragOver}
              onDrop={dropOnPool}
              onAssignSite={(siteId, toTierIndex) =>
                emit(assignSite(tiers, siteId, toTierIndex))
              }
            />
          </div>
        ) : null}
      </div>
    </FieldFrame>
  );
}
