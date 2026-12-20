"use client";

import { useId } from "react";
import type { DragEvent } from "react";
import { Button } from "../../ui";
import type { SiteChoice } from "./types";
import styles from "./tier-list.module.css";

export interface TierCardProps {
  tierIndex: number;
  tierCount: number;
  siteIds: readonly string[];
  sites: ReadonlyMap<string, SiteChoice>;
  sitesReady: boolean;
  disabled: boolean;
  onStartSiteDrag: (event: DragEvent<HTMLLIElement>, siteId: string) => void;
  onStartTierDrag: (event: DragEvent<HTMLElement>, tierIndex: number) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>, tierIndex: number) => void;
  onAssignSite: (siteId: string, toTierIndex: number | null) => void;
  onMoveTier: (from: number, to: number) => void;
  onRemoveTier: (index: number) => void;
}

/**
 * One numbered tier: a drop target for sites and for other tiers, with a
 * select per site so every move is possible without dragging.
 */
export function TierCard({
  tierIndex,
  tierCount,
  siteIds,
  sites,
  sitesReady,
  disabled,
  onStartSiteDrag,
  onStartTierDrag,
  onDragEnd,
  onDragOver,
  onDrop,
  onAssignSite,
  onMoveTier,
  onRemoveTier,
}: TierCardProps) {
  const titleId = useId();
  const tierNumber = tierIndex + 1;
  const onlyTier = tierCount <= 1;

  return (
    <li
      className={styles.tierCard}
      aria-labelledby={titleId}
      onDragOver={onDragOver}
      onDrop={(event) => onDrop(event, tierIndex)}
    >
      <div className={styles.tierHeader}>
        <span
          className={styles.tierHandle}
          draggable={!disabled}
          aria-hidden="true"
          title={disabled ? undefined : `Drag Tier ${tierNumber} to reorder`}
          onDragStart={(event) => onStartTierDrag(event, tierIndex)}
          onDragEnd={onDragEnd}
        >
          ⋮⋮
        </span>
        <h4 className={styles.tierTitle} id={titleId}>
          Tier {tierNumber}
        </h4>
        <div className={styles.tierActions}>
          <Button
            small
            ariaLabel={`Move Tier ${tierNumber} up`}
            title={`Move Tier ${tierNumber} up`}
            disabled={disabled || tierIndex === 0}
            onClick={() => onMoveTier(tierIndex, tierIndex - 1)}
          >
            ↑
          </Button>
          <Button
            small
            ariaLabel={`Move Tier ${tierNumber} down`}
            title={`Move Tier ${tierNumber} down`}
            disabled={disabled || tierIndex === tierCount - 1}
            onClick={() => onMoveTier(tierIndex, tierIndex + 1)}
          >
            ↓
          </Button>
          <Button
            small
            variant="danger"
            ariaLabel={`Remove Tier ${tierNumber}`}
            title={onlyTier ? "Keep at least one tier" : `Remove Tier ${tierNumber}`}
            disabled={disabled || onlyTier}
            onClick={() => onRemoveTier(tierIndex)}
          >
            Remove
          </Button>
        </div>
      </div>

      <ul className={styles.siteList}>
        {siteIds.length === 0 ? (
          <li className={styles.placeholder}>
            No sites in this tier yet. Drag a site here or add one from the pool below.
          </li>
        ) : null}
        {siteIds.map((siteId, position) => {
          const known = sites.get(siteId);
          const name = known?.name ?? siteId;
          const missing = sitesReady && (known === undefined || !known.configured);
          const disabledSite =
            known !== undefined && known.configured && !known.enabled;
          return (
            <li
              key={`${siteId}-${position}`}
              className={styles.siteRow}
              draggable={!disabled}
              onDragStart={(event) => onStartSiteDrag(event, siteId)}
              onDragEnd={onDragEnd}
            >
              <span className={styles.siteDrag} aria-hidden="true">
                ⋮⋮
              </span>
              <span className={styles.siteInfo}>
                <span className={styles.siteName}>{name}</span>
                <span className="small faint"> · {siteId}</span>
                {disabledSite ? <span className="small faint"> · disabled</span> : null}
                {missing ? (
                  <span className="small faint"> · not a configured site</span>
                ) : null}
              </span>
              <select
                className={`select ${styles.siteSelect}`}
                aria-label={`Tier for ${name}`}
                value={String(tierIndex)}
                disabled={disabled}
                onChange={(event) => {
                  const target = event.target.value;
                  onAssignSite(siteId, target === "" ? null : Number(target));
                }}
              >
                <option value="">Not searched</option>
                {Array.from({ length: tierCount }, (_, index) => (
                  <option key={index} value={String(index)}>
                    Tier {index + 1}
                  </option>
                ))}
              </select>
            </li>
          );
        })}
      </ul>
    </li>
  );
}
