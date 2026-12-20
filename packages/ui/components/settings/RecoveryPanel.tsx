"use client";

/**
 * Settings → Recovery: the copies Freebootarr keeps before changing a library
 * file, their expiry, restore and prune previews, and the recovery action log.
 *
 * A restore is previewed first and applied explicitly; applying swaps the
 * backup into place and holds whatever was there before. A prune is likewise
 * previewed first and only removes copies whose library target still exists.
 */

import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { formatIecBytes } from "../../lib/bytes";
import { invalidateApi, useApi } from "../../lib/useApi";
import type {
  RecoveryAction,
  RecoveryItem,
  RecoveryListResponse,
  RecoveryPruneResponse,
  RecoveryRestoreResponse,
  SettingsDescription,
} from "../../lib/types";
import { Badge, Button, Empty, ErrorNote, Loading, Table, formatDate } from "../ui";
import { RetentionField } from "./RetentionField";
import styles from "./settings.module.css";

const RECOVERY_PATH = "/api/recovery";
const RESTORE_PATH = "/api/recovery/restore";
const PRUNE_PATH = "/api/recovery/prune";
const RETENTION_KEY = "recovery.retention_days";

function kindLabel(kind: RecoveryItem["kind"]): string {
  return kind === "tag-repair" ? "Tag repair backup" : "Upgrade hold";
}

function outcomeTone(outcome: RecoveryAction["outcome"]): string {
  if (outcome === "restored" || outcome === "pruned") return "ready";
  if (outcome === "failed") return "invalid";
  return "partial";
}

function itemStatus(item: RecoveryItem): string {
  if (!item.restorable) return item.reason ?? "not restorable";
  if (item.expired) return "expired";
  return item.expiresAt === null ? "kept until manual prune" : "within retention";
}

function restorePlanText(plan: RecoveryRestoreResponse): string {
  if (plan.outcome === "refused") {
    return `This copy cannot be restored: ${plan.reason ?? "refused"}.`;
  }
  const existing = plan.replacesExisting
    ? plan.displacedTo === null
      ? " The existing file will be replaced and held under .held."
      : ` The existing file will be held at ${plan.displacedTo}.`
    : " The target file is currently missing and will be recreated.";
  return `${plan.dryRun ? "Preview" : "Restored"}: ${plan.fromPath} → ${plan.toPath}.${existing}`;
}

export function RecoveryPanel({
  settings,
  onSettingsSaved,
}: {
  /** The raw `/api/settings` rows, including hidden leaves such as retention. */
  readonly settings: readonly SettingsDescription[];
  /** Called after a retention save or reset so the page refreshes its settings rows. */
  readonly onSettingsSaved: (settings?: readonly SettingsDescription[]) => void;
}) {
  const list = useApi<RecoveryListResponse>(RECOVERY_PATH);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restorePlan, setRestorePlan] = useState<RecoveryRestoreResponse | null>(null);
  const [pruning, setPruning] = useState(false);
  const [prunePreview, setPrunePreview] = useState<RecoveryPruneResponse | null>(null);

  async function previewRestore(item: RecoveryItem): Promise<void> {
    if (restoring) return;
    setRestoring(true);
    setError(null);
    setMessage(null);
    try {
      setRestorePlan(
        await apiJson<RecoveryRestoreResponse>(RESTORE_PATH, "POST", { id: item.id, dryRun: true }),
      );
    } catch (failure) {
      setRestorePlan(null);
      setError(errorText(failure));
    } finally {
      setRestoring(false);
    }
  }

  async function applyRestore(): Promise<void> {
    if (restoring || restorePlan === null || restorePlan.outcome === "refused") return;
    setRestoring(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<RecoveryRestoreResponse>(RESTORE_PATH, "POST", {
        id: restorePlan.id,
        dryRun: false,
      });
      setMessage(restorePlanText(result));
      setRestorePlan(null);
      invalidateApi(RECOVERY_PATH);
    } catch (failure) {
      setError(errorText(failure));
      invalidateApi(RECOVERY_PATH);
    } finally {
      setRestoring(false);
    }
  }

  async function previewPrune(): Promise<void> {
    if (pruning) return;
    setPruning(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<RecoveryPruneResponse>(PRUNE_PATH, "POST", { dryRun: true });
      setPrunePreview(result);
      setMessage(
        result.removed.length === 0
          ? "Nothing is old enough to prune."
          : `A prune would remove ${result.removed.length} copy${result.removed.length === 1 ? "" : "s"} (${formatIecBytes(result.bytesFreed)}).`,
      );
    } catch (failure) {
      setPrunePreview(null);
      setError(errorText(failure));
    } finally {
      setPruning(false);
    }
  }

  async function applyPrune(): Promise<void> {
    if (pruning) return;
    setPruning(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<RecoveryPruneResponse>(PRUNE_PATH, "POST", { dryRun: false });
      setMessage(
        `Removed ${result.removed.length} expired copy${result.removed.length === 1 ? "" : "s"} (${formatIecBytes(result.bytesFreed)}); ${result.kept.length} kept, ${result.refused.length} refused.`,
      );
      setPrunePreview(null);
      invalidateApi(RECOVERY_PATH);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setPruning(false);
    }
  }

  const items = list.data?.items ?? [];
  const actions = list.data?.actions ?? [];
  const expiredCount = items.filter((item) => item.expired && item.restorable).length;

  return (
    <div className="stack">
      <section className={`stack ${styles.recoverySection}`} aria-label="Retention policy">
        <h3 className="card-title">Retention</h3>
        <RetentionField
          settings={settings}
          settingKey={RETENTION_KEY}
          label="Recovery retention"
          noun="recovery retention"
          note="edited on Settings → Recovery"
          reloadPath={RECOVERY_PATH}
          missingMessage="This server does not publish the recovery retention setting."
          onSettingsSaved={onSettingsSaved}
          onMessage={setMessage}
          onError={setError}
        />
        <p className="small muted">
          One window applies to tag-repair backups and upgrade holds. A copy whose library target is
          missing is never pruned, and <code>0</code> keeps every copy until you prune by hand.
        </p>
      </section>

      {message !== null && (
        <div className={`${styles.success} card`} role="status">
          <div className="card-body small">{message}</div>
        </div>
      )}
      {error !== null && <ErrorNote>{error}</ErrorNote>}

      <section className={`stack ${styles.recoverySection}`} aria-label="Recovery copies">
        <div className="toolbar" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h3 className="card-title">Copies kept before a write</h3>
            <div className="card-sub">
              {list.data === null
                ? "Reading the .held tree…"
                : `${list.data.total} recoverable cop${list.data.total === 1 ? "y" : "ies"} · ${expiredCount} expired`}
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Button small variant="ghost" onClick={() => list.reload()} disabled={list.loading}>
              Refresh
            </Button>
            <Button
              small
              variant="ghost"
              onClick={() => void previewPrune()}
              disabled={pruning || list.data === null}
            >
              {pruning && prunePreview === null ? "Checking…" : "Preview prune"}
            </Button>
          </div>
        </div>

        {restorePlan !== null && (
          <div className={`card ${styles.recoveryPlan}`} role="status">
            <div className="card-body stack">
              <div>{restorePlanText(restorePlan)}</div>
              <div className="row" style={{ gap: 8 }}>
                {restorePlan.outcome !== "refused" && (
                  <Button
                    small
                    variant="primary"
                    onClick={() => void applyRestore()}
                    disabled={restoring}
                  >
                    {restoring ? "Restoring…" : "Restore now"}
                  </Button>
                )}
                <Button small variant="ghost" onClick={() => setRestorePlan(null)} disabled={restoring}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        )}

        {prunePreview !== null && (
          <div className={`card ${styles.recoveryPlan}`} role="status">
            <div className="card-body stack">
              <div>
                {prunePreview.removed.length === 0
                  ? "A prune would remove nothing right now."
                  : `A prune would remove ${prunePreview.removed.length} expired copy${prunePreview.removed.length === 1 ? "" : "s"} (${formatIecBytes(prunePreview.bytesFreed)}); ${prunePreview.kept.length} kept, ${prunePreview.refused.length} refused.`}
              </div>
              {prunePreview.kept.some((entry) => entry.reason === "only-copy") && (
                <div className="small muted">
                  Copies whose library file is missing are kept as only copies.
                </div>
              )}
              <div className="row" style={{ gap: 8 }}>
                {prunePreview.removed.length > 0 && (
                  <Button
                    small
                    variant="primary"
                    onClick={() => void applyPrune()}
                    disabled={pruning}
                  >
                    {pruning
                      ? "Pruning…"
                      : `Prune ${prunePreview.removed.length} expired cop${prunePreview.removed.length === 1 ? "y" : "ies"}`}
                  </Button>
                )}
                <Button small variant="ghost" onClick={() => setPrunePreview(null)} disabled={pruning}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        )}

        {list.data === null ? (
          list.loading ? (
            <Loading label="Reading recovery copies" />
          ) : (
            <ErrorNote>{list.error ?? "Recovery is unavailable."}</ErrorNote>
          )
        ) : items.length === 0 ? (
          <Empty title="No kept copies yet">
            Tag-repair backups and upgrade holds appear here after a write is made.
          </Empty>
        ) : (
          <Table label="Recovery copies">
            <thead>
              <tr>
                <th>Kind</th>
                <th>Target</th>
                <th>Backup</th>
                <th>Size</th>
                <th>Kept since</th>
                <th>Expires</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="small">{kindLabel(item.kind)}</td>
                  <td className="mono small">{item.targetPath}</td>
                  <td className="mono small">
                    {item.backupPath}
                    {item.changes.length > 0 && (
                      <div className="small faint">
                        {item.changes.map((change) => change.field).join(", ")}
                      </div>
                    )}
                  </td>
                  <td className="small nowrap">{formatIecBytes(item.sizeBytes)}</td>
                  <td className="small nowrap">{formatDate(item.createdAt)}</td>
                  <td className="small nowrap">{item.expiresAt === null ? "never" : formatDate(item.expiresAt)}</td>
                  <td className="small">
                    <Badge tone={!item.restorable ? "invalid" : item.expired ? "partial" : "neutral"}>
                      {itemStatus(item)}
                    </Badge>
                  </td>
                  <td className="small nowrap">
                    <Button
                      small
                      variant="ghost"
                      onClick={() => void previewRestore(item)}
                      disabled={!item.restorable || restoring}
                    >
                      Preview restore
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <p className="small muted">
          Organise runs have their own journal and <code>library undo</code> on Scan &amp; import.
          Restore and prune actions are recorded below and in the event stream.
        </p>
      </section>

      <section className={`stack ${styles.recoverySection}`} aria-label="Recovery action log">
        <div>
          <h3 className="card-title">Recovery action log</h3>
          <div className="card-sub">Every restored, pruned or refused copy, newest first</div>
        </div>
        {list.data === null ? null : actions.length === 0 ? (
          <Empty title="No recovery actions yet" />
        ) : (
          <Table label="Recovery action log">
            <thead>
              <tr>
                <th>When</th>
                <th>Action</th>
                <th>Item</th>
                <th>Outcome</th>
                <th>By</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {actions.map((action) => (
                <tr key={action.id}>
                  <td className="small nowrap">{formatDate(action.at)}</td>
                  <td className="small">{action.action}</td>
                  <td className="mono small">
                    {action.kind}: {action.itemId}
                  </td>
                  <td className="small">
                    <Badge tone={outcomeTone(action.outcome)}>{action.outcome}</Badge>
                  </td>
                  <td className="mono small">{action.actor}</td>
                  <td className="small">
                    {action.detail ?? "—"}
                    {action.toPath !== null && <div className="mono faint">{action.toPath}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
    </div>
  );
}
