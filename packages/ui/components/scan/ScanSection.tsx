"use client";

import { useEffect, useRef, useState } from "react";
import { Badge, Button, Empty, Loading, Table } from "../ui";
import { formatGroupBytes } from "../../lib/bytes";
import type { LibraryScanItemView } from "../../lib/types";
import {
  SECTION_PAGE,
  TITLES_PAGE,
  groupBytes,
  groupLabel,
  groupQualities,
  groupRungs,
  groupScanItems,
  initials,
  mediaLabel,
  toneForKey,
  type ScanGroup,
  type SectionData,
} from "./scan-model";

function GroupCheckbox({
  group,
  selected,
  onToggle,
}: {
  group: ScanGroup;
  selected: ReadonlySet<number>;
  onToggle: (ids: readonly number[]) => void;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  const chosen = group.items.filter((item) => selected.has(item.id)).length;
  const all = chosen === group.items.length;
  // A partly selected group is `indeterminate`, which no attribute can set.
  useEffect(() => {
    if (ref.current !== null) ref.current.indeterminate = chosen > 0 && !all;
  }, [chosen, all]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={groupLabel(group)}
      checked={all}
      onChange={() => onToggle(group.items.map((item) => item.id))}
    />
  );
}

function ScanItems({
  items,
  selectable,
  selected,
  onToggle,
}: {
  items: readonly LibraryScanItemView[];
  selectable: boolean;
  selected: ReadonlySet<number>;
  onToggle: (id: number) => void;
}) {
  if (items.length === 0) {
    return <Empty title="Nothing in this section">
      A scan that found none is a real answer; rescan after the roots change.
    </Empty>;
  }
  return (
    <Table label="Scan items">
      <thead>
        <tr>
          {selectable && <th style={{ width: 34 }} />}
          <th>Item</th>
          <th>Rung</th>
          <th>Quality</th>
          <th>Path</th>
          <th>Why</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <tr key={item.id} className={selected.has(item.id) ? "selected" : undefined}>
            {selectable && (
              <td>
                {item.subject !== null && (
                  <input
                    type="checkbox"
                    aria-label={`select ${item.path}`}
                    checked={selected.has(item.id)}
                    onChange={() => onToggle(item.id)}
                  />
                )}
              </td>
            )}
            <td>
              <strong>{item.subject?.name ?? "No match"}</strong>
              <div className="mono small faint">
                {item.subject === null ? item.mediaType : `${item.subject.kind}:${item.subject.id}`}
              </div>
            </td>
            <td>
              <Badge tone="neutral">{item.rung === null ? "—" : `rung ${item.rung}`}</Badge>
            </td>
            <td className="small">{item.facts.quality?.label ?? "unrated"}</td>
            <td className="mono small">{item.path}</td>
            <td className="small muted">{item.reason}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

/** A bounded list of paths and the reason each has no subject. */
function PathList({ items }: { items: readonly LibraryScanItemView[] }) {
  return (
    <ul className="scan-unmatched-list">
      {items.map((item) => (
        <li key={item.id}>
          <span className="mono small">{item.path}</span>
          <span className="small faint">
            {mediaLabel(item.mediaType)} · {item.reason}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** "Showing 100 of 3 106 files · load more" for one section. */
function SectionFooter({
  showing,
  total,
  titles,
  showTitles,
  loadMore,
  loading,
}: {
  showing: number;
  total: number;
  titles: number | null;
  showTitles: { label: string; run: () => void } | null;
  loadMore: { label: string; run: () => void } | null;
  loading: boolean;
}) {
  return (
    <div className="toolbar scan-section-foot">
      <span className="small faint">
        showing {showing} of {total} file{total === 1 ? "" : "s"}
        {titles === null
          ? ""
          : ` · ${titles} title${titles === 1 ? "" : "s"}`}
      </span>
      {showTitles !== null && (
        <Button small onClick={showTitles.run}>
          {showTitles.label}
        </Button>
      )}
      {loadMore !== null && (
        <Button small disabled={loading} onClick={loadMore.run}>
          {loading ? "Loading…" : loadMore.label}
        </Button>
      )}
    </div>
  );
}

export function ScanSection({
  section,
  total,
  selected,
  onToggleItem,
  onToggleGroup,
  onLoadMore,
}: {
  section: SectionData;
  /** Every file the run counted for this confidence, not just the loaded page. */
  total: number;
  selected: ReadonlySet<number>;
  onToggleItem: (id: number) => void;
  onToggleGroup: (ids: readonly number[]) => void;
  onLoadMore: () => void;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [shownTitles, setShownTitles] = useState(TITLES_PAGE);
  const { groups, orphans } = groupScanItems(section.items);
  const visible = groups.slice(0, shownTitles);
  const remaining = groups.length - visible.length;
  const moreFiles = section.page !== null && section.page.returned >= section.page.limit;

  if (section.loading && section.items.length === 0) {
    return <Loading label="reading the preview" />;
  }
  if (total === 0) {
    return (
      <Empty title="Nothing in this section">
        A scan that found none is a real answer; rescan after the roots change.
      </Empty>
    );
  }

  return (
    <div>
      {groups.length > 0 && (
        <div className="scan-groups">
          {visible.map((group) => {
            const expanded = openKey === group.key;
            return (
              <article
                key={group.key}
                className="scan-group"
                data-media={group.mediaType}
                data-expanded={expanded ? "true" : "false"}
              >
                <div className="scan-group-check">
                  <GroupCheckbox group={group} selected={selected} onToggle={onToggleGroup} />
                </div>
                <button
                  type="button"
                  className="scan-group-open"
                  aria-expanded={expanded}
                  onClick={() => setOpenKey(expanded ? null : group.key)}
                >
                  <span
                    className="scan-group-initials"
                    style={{ color: toneForKey(group.key) }}
                    aria-hidden="true"
                  >
                    {initials(group.name)}
                  </span>
                  <span className="scan-group-body">
                    <span className="scan-group-name">{group.name}</span>
                    <span className="scan-group-badges">
                      <Badge tone="neutral">{mediaLabel(group.mediaType)}</Badge>
                      <Badge tone={group.confidence === "confirmed" ? "approved" : "deferred"}>
                        {group.confidence}
                      </Badge>
                      <span className="small muted">
                        {group.items.length} file{group.items.length === 1 ? "" : "s"} ·{" "}
                        {formatGroupBytes(groupBytes(group))}
                      </span>
                    </span>
                    <span className="scan-group-facts">
                      {groupRungs(group)} ·{" "}
                      {groupQualities(group).length === 0
                        ? "unrated"
                        : groupQualities(group).join(", ")}
                    </span>
                  </span>
                </button>
                {expanded && (
                  <div
                    className="scan-group-files"
                    role="region"
                    aria-label={`${group.name} files`}
                  >
                    <div className="toolbar" style={{ marginBottom: 6 }}>
                      <span className="field-label">{group.name}</span>
                      <span className="small faint">
                        {formatGroupBytes(groupBytes(group))} · {groupRungs(group)}
                      </span>
                      <span className="spacer" />
                      <Button small variant="ghost" onClick={() => setOpenKey(null)}>
                        Close files
                      </Button>
                    </div>
                    <ScanItems
                      items={group.items}
                      selectable={false}
                      selected={selected}
                      onToggle={() => undefined}
                    />
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <SectionFooter
        showing={section.items.length}
        total={total}
        titles={groups.length}
        showTitles={
          remaining > 0
            ? {
                label: `Show ${Math.min(TITLES_PAGE, remaining)} more title${remaining === 1 ? "" : "s"}`,
                run: () => setShownTitles((shown) => shown + TITLES_PAGE),
              }
            : null
        }
        loadMore={moreFiles ? { label: `Load ${SECTION_PAGE} more files`, run: onLoadMore } : null}
        loading={section.loading}
      />

      {orphans.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="small muted" style={{ marginBottom: 6 }}>
            {orphans.length} matched file{orphans.length === 1 ? " has" : "s have"} no subject and
            cannot be adopted. Fix the tag or the folder name, then rescan.
          </div>
          <PathList items={orphans} />
        </div>
      )}

      <details className="scan-all-files">
        <summary className="small">All loaded files ({section.items.length})</summary>
        <div style={{ marginTop: 8 }}>
          <ScanItems
            items={section.items}
            selectable
            selected={selected}
            onToggle={onToggleItem}
          />
        </div>
      </details>
    </div>
  );
}

/** Unmatched rows are evidence: a dense table, never a tick target. */
export function UnmatchedSection({
  section,
  total,
  onLoadMore,
}: {
  section: SectionData;
  total: number;
  onLoadMore: () => void;
}) {
  const moreFiles = section.page !== null && section.page.returned >= section.page.limit;
  if (section.loading && section.items.length === 0) {
    return <Loading label="reading the preview" />;
  }
  return (
    <div>
      <div className="small muted" style={{ marginBottom: 8 }}>
        No subject means no library row. These rows are evidence only and are not selectable;
        rescan after the tag or the folder name is fixed.
      </div>
      {section.items.length === 0 ? (
        <Empty title="Nothing needs attention">
          Every file in this scan was grouped under a subject.
        </Empty>
      ) : (
        <Table label="Unmatched scan files">
          <thead>
            <tr>
              <th>Path</th>
              <th>Media</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            {section.items.map((item) => (
              <tr key={item.id}>
                <td className="mono small ledger-path" title={item.path}>
                  {item.path}
                </td>
                <td>
                  <Badge tone="neutral">{mediaLabel(item.mediaType)}</Badge>
                </td>
                <td className="small muted">{item.reason}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <SectionFooter
        showing={section.items.length}
        total={total}
        titles={null}
        showTitles={null}
        loadMore={moreFiles ? { label: `Load ${SECTION_PAGE} more files`, run: onLoadMore } : null}
        loading={section.loading}
      />
    </div>
  );
}
