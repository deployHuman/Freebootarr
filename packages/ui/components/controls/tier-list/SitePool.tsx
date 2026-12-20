"use client";

import { useId } from "react";
import type { DragEvent } from "react";
import type { SiteChoice } from "./types";
import styles from "./tier-list.module.css";

export interface SitePoolProps {
  /** Configured sites that are not in any tier. */
  sites: readonly SiteChoice[];
  tierCount: number;
  disabled: boolean;
  onStartSiteDrag: (event: DragEvent<HTMLLIElement>, siteId: string) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
  onAssignSite: (siteId: string, toTierIndex: number | null) => void;
}

/**
 * Sites outside every tier are not searched for this media type. The pool is
 * also a drop target so a site can be dragged out of a tier as well as picked
 * from its select.
 */
export function SitePool({
  sites,
  tierCount,
  disabled,
  onStartSiteDrag,
  onDragEnd,
  onDragOver,
  onDrop,
  onAssignSite,
}: SitePoolProps) {
  const titleId = useId();
  return (
    <section
      className={styles.pool}
      aria-labelledby={titleId}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <h4 className={styles.poolTitle} id={titleId}>
        Not searched for this media type
      </h4>
      {sites.length === 0 ? (
        <div className={styles.placeholder}>Every configured site is in a tier.</div>
      ) : (
        <ul className={styles.poolList}>
          {sites.map((site) => (
            <li
              key={site.id}
              className={styles.poolRow}
              draggable={!disabled}
              onDragStart={(event) => onStartSiteDrag(event, site.id)}
              onDragEnd={onDragEnd}
            >
              <span className={styles.siteDrag} aria-hidden="true">
                ⋮⋮
              </span>
              <span className={styles.siteInfo}>
                <span className={styles.siteName}>{site.name}</span>
                <span className="small faint"> · {site.id}</span>
                {site.enabled ? null : <span className="small faint"> · disabled</span>}
              </span>
              <select
                className={`select ${styles.siteSelect}`}
                aria-label={`Add ${site.name} to a tier`}
                value=""
                disabled={disabled}
                onChange={(event) => {
                  const target = event.target.value;
                  if (target === "") return;
                  onAssignSite(site.id, Number(target));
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
          ))}
        </ul>
      )}
    </section>
  );
}
