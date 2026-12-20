"use client";

import { useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  KeyValue,
  Loading,
  ShowMore,
  formatDate,
  formatRelative,
} from "../ui";
import {
  Collection,
  MediaArtwork,
  SelectionCheck,
  TitleDrawer,
  type Layout,
} from "../media-collection/MediaCollection";
import styles from "./discover.module.css";
import { ScreenDetails, WantedReason } from "./TitleDetails";
import {
  STATE_TONE,
  STATUS_LABEL,
  STATUS_TONE,
  WANTED_STATE_LABEL,
  wantedEntrySummary,
  wantedReasonText,
  wantedTiles,
} from "./wanted-model";
import { WantedItemSearch } from "./wanted-item-search";
import {
  WANTED_QUALITY_BEST,
  WANTED_QUALITY_DEFAULT,
  type WantedItem,
  type WantedItemsResponse,
  type WantedQualityChoice,
  type WantedState,
} from "./wanted-types";

export function WantedItemsCard({
  title,
  subtitle,
  tableLabel,
  items,
  loading,
  error,
  states,
  stateFilter,
  onStateFilter,
  busy,
  actionError,
  onChangeState,
  onSetQuality,
  onRemove,
  onChanged,
  onMore,
  empty,
  showContext,
  selection,
  bulkBar,
  layout,
  rows,
  sort,
  focus,
}: {
  title: string;
  subtitle: string;
  tableLabel: string;
  items: WantedItemsResponse | null;
  loading: boolean;
  error: string | null;
  states: readonly WantedState[];
  stateFilter: string;
  onStateFilter: (value: string) => void;
  busy: string | null;
  actionError: string | null;
  onChangeState: (item: WantedItem, next: WantedState) => void;
  onSetQuality: (item: WantedItem, quality: WantedQualityChoice) => void;
  onRemove: (item: WantedItem) => void;
  onChanged: () => void;
  onMore: () => void;
  empty: ReactNode;
  showContext: boolean;
  selection: {
    isSelected: (item: WantedItem) => boolean;
    disabled: boolean;
    pageAllSelected: boolean;
    pageHasRows: boolean;
    onToggleRows: (items: readonly WantedItem[]) => void;
    onTogglePage: () => void;
  } | undefined;
  bulkBar?: ReactNode;
  layout: Layout;
  rows: readonly WantedItem[];
  sort: string;
  focus: string | null;
}) {
  const [detailId, setDetailId] = useState<string | null>(focus);
  const tiles = wantedTiles(rows, showContext, sort);
  const detail = detailId === null ? undefined : tiles.find((tile) => tile.id === detailId
    || tile.items.some((item) => item.catalogKey === detailId));
  return (
    <Card
      title={title}
      subtitle={subtitle}
      actions={
        <Field label="State">
          <select
            className="select"
            value={stateFilter}
            onChange={(event) => onStateFilter(event.target.value)}
          >
            <option value="active">In progress</option>
            <option value="history">History</option>
            {states.map((state) => (
              <option key={state} value={state}>{WANTED_STATE_LABEL[state]}</option>
            ))}
            <option value="">All states</option>
          </select>
        </Field>
      }
    >
      {selection !== undefined && rows.length > 0 && (
        <label className={`${styles.selectPage} small`}>
          <SelectionCheck
            checked={selection.pageAllSelected}
            partial={!selection.pageAllSelected && rows.some(selection.isSelected)}
            disabled={selection.disabled || !selection.pageHasRows}
            onToggle={selection.onTogglePage}
          />
          Select shown
        </label>
      )}
      {bulkBar}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {loading && rows.length === 0 ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty title="Nothing wanted here">{empty}</Empty>
      ) : (
        <>
          <Collection
            label={tableLabel}
            tiles={tiles}
            layout={layout}
            onOpen={(tile) => setDetailId(tile.id)}
            select={selection === undefined ? undefined : (tile) => {
              const checked = tile.items.every(selection.isSelected);
              return {
                checked,
                partial: !checked && tile.items.some(selection.isSelected),
                disabled: selection.disabled,
                onToggle: () => selection.onToggleRows(tile.items),
              };
            }}
          />
        </>
      )}
      <ShowMore page={items?.page} onMore={onMore} />
      {detail !== undefined && (
        <TitleDrawer tile={detail} onClose={() => setDetailId(null)}>
          {actionError !== null && <ErrorNote>{actionError}</ErrorNote>}
          <section className={styles.wantedEntries} aria-label="Wanted entries">
            <header className={styles.wantedEntriesHead}>
              <h3>
                {detail.media === "tv" ? "Wanted seasons" : "Wanted entry"}
                {detail.items.length > 1 ? ` (${detail.items.length})` : ""}
              </h3>
              {detail.media === "tv" && detail.items.length > 1 && (
                <p className="small muted">Each season is tracked and acquired on its own.</p>
              )}
            </header>
            {detail.items.map((item) => (
              <WantedDetailItem
                key={item.id}
                item={item}
                image={detail.image}
                busy={busy}
                loading={loading}
                onChangeState={onChangeState}
                onSetQuality={onSetQuality}
                onRemove={onRemove}
                onChanged={onChanged}
              />
            ))}
          </section>
          {detail.media !== "music" && detail.items[0]?.catalogKey !== undefined && (
            <ScreenDetails catalogKey={detail.items[0].catalogKey} />
          )}
        </TitleDrawer>
      )}
    </Card>
  );
}

function WantedDetailItem({
  item,
  image,
  busy,
  loading,
  onChangeState,
  onSetQuality,
  onRemove,
  onChanged,
}: {
  item: WantedItem;
  image: string | null;
  busy: string | null;
  loading: boolean;
  onChangeState: (item: WantedItem, next: WantedState) => void;
  onSetQuality: (item: WantedItem, quality: WantedQualityChoice) => void;
  onRemove: (item: WantedItem) => void;
  onChanged: () => void;
}) {
  const reason = item.mediaType === "music" ? null : wantedReasonText(item);
  const status = item.status ?? null;
  const summary = wantedEntrySummary(item.state, status, reason);
  const technical: [string, ReactNode][] = [
    ["Wanted ID", item.id],
    ["Subject", item.subjectId],
    ...(item.runId === null ? [] : [["Run", item.runId] as [string, ReactNode]]),
  ];
  return (
    <article className={styles.wantedEntry} aria-label={`Wanted entry for ${item.subjectName}`}>
      <header className={styles.wantedEntryHeader}>
        <div className={styles.wantedEntryArt}>
          <MediaArtwork
            tile={{ id: item.id, title: item.subjectName, media: item.mediaType, image }}
          />
        </div>
        <div className={styles.wantedEntryMain}>
          <div className={styles.wantedEntryTitleRow}>
            <h3>{item.subjectName}</h3>
            <div className={styles.wantedEntryBadges}>
              {item.quality === WANTED_QUALITY_BEST && <Badge tone="ready">best quality</Badge>}
              <Badge tone={STATE_TONE[item.state]}>{WANTED_STATE_LABEL[item.state]}</Badge>
            </div>
          </div>
          {summary !== "" && <p className={styles.wantedEntrySummary}>{summary}</p>}
          <p className={styles.wantedEntryMeta}>Updated {formatDate(item.updatedAt)}</p>
        </div>
      </header>
      {status !== null && (
        <div className={styles.wantedEntryStatusInfo} role="status" aria-label="Acquisition status">
          <div className={styles.wantedEntryStatusLine}>
            <Badge tone={STATUS_TONE[status.phase]}>{STATUS_LABEL[status.phase]}</Badge>
            <span>{status.summary}</span>
          </div>
          {(status.lastSearchedAt !== null || status.considered > 0) && (
            <p className="small faint">
              {[
                status.lastSearchedAt === null ? null : `Last searched ${formatRelative(status.lastSearchedAt)}`,
                status.considered > 0
                  ? `${status.considered} release${status.considered === 1 ? "" : "s"} checked`
                  : null,
                status.nextRetryAt === null
                  ? null
                  : `next automatic attempt after ${formatDate(status.nextRetryAt)}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {status.detail !== null && <p className="small muted">{status.detail}</p>}
          {status.reasons.length > 0 && (
            <ul className={styles.wantedReasonList} aria-label="Why releases were rejected">
              {status.reasons.map((entry) => (
                <li key={`${entry.gate}:${entry.message}`}>
                  {entry.message}
                  {entry.count > 1 ? ` (×${entry.count})` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {item.mediaType === "music" && (
        <div className={styles.wantedEntryWhy}>
          <WantedReason item={item} />
        </div>
      )}
      <div className={styles.wantedEntryActions}>
        <WantedItemSearch item={item} onChanged={onChanged} />
        <Button
          small
          title={
            item.quality === WANTED_QUALITY_BEST
              ? "Use this media type's normal quality floor and ceiling"
              : "Ignore the media quality gate and take the highest-ranked release"
          }
          onClick={() =>
            onSetQuality(
              item,
              item.quality === WANTED_QUALITY_BEST
                ? WANTED_QUALITY_DEFAULT
                : WANTED_QUALITY_BEST,
            )
          }
          disabled={busy !== null || loading}
        >
          {item.quality === WANTED_QUALITY_BEST
            ? "Use media quality gate"
            : "Fetch best quality"}
        </Button>
        <div className={styles.wantedEntryRemove}>
          <Button
            small
            title={
              item.state === "ignored"
                ? "Resume automatic searching and downloading for this item"
                : "Stop automatic searching and downloading for this item"
            }
            onClick={() => onChangeState(item, item.state === "ignored" ? "wanted" : "ignored")}
            disabled={busy !== null || loading}
          >
            {item.state === "ignored" ? "Resume" : "Pause"}
          </Button>
          <Button small variant="danger" onClick={() => onRemove(item)}
            disabled={busy !== null || loading}>Remove</Button>
        </div>
      </div>
      <details className={styles.wantedEntryTechnical}>
        <summary>Technical details</summary>
        <KeyValue items={technical} />
      </details>
    </article>
  );
}
