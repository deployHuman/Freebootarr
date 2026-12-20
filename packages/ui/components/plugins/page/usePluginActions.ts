"use client";

import { useState } from "react";
import { api, ApiError, apiJson, errorText } from "../../../lib/api";
import type {
  PluginFinding,
  PluginInstallResult,
  PluginRemoval,
} from "../../../lib/types";
import { PLUGINS_PATH, type PluginLifecycleAction } from "./pluginModel";

export interface PluginActionsState {
  busy: string | null;
  notices: Record<string, string>;
  refusals: Record<string, PluginFinding[]>;
  forceOpen: Record<string, boolean>;
  act: (id: string, action: PluginLifecycleAction) => Promise<void>;
}

export function usePluginActions(onChanged: () => void): PluginActionsState {
  const [busy, setBusy] = useState<string | null>(null);
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [refusals, setRefusals] = useState<Record<string, PluginFinding[]>>({});
  const [forceOpen, setForceOpen] = useState<Record<string, boolean>>({});

  async function act(id: string, action: PluginLifecycleAction): Promise<void> {
    setBusy(id);
    setNotices((current) => ({ ...current, [id]: "" }));
    setRefusals((current) => ({ ...current, [id]: [] }));

    try {
      if (action === "activate") {
        const result = await apiJson<PluginInstallResult>(
          `${PLUGINS_PATH}/${encodeURIComponent(id)}/activate`,
          "POST",
          {},
        );
        setNotices((current) => ({ ...current, [id]: `${result.plugin.id} is active.` }));
        setForceOpen((current) => ({ ...current, [id]: false }));
      } else if (action === "deactivate") {
        await apiJson(`${PLUGINS_PATH}/${encodeURIComponent(id)}/deactivate`, "POST", {});
        setNotices((current) => ({ ...current, [id]: `${id} is deactivated.` }));
      } else {
        const forced = action === "force-remove";
        const removal = await api<PluginRemoval>(
          `${PLUGINS_PATH}/${encodeURIComponent(id)}${forced ? "?force=true" : ""}`,
          { method: "DELETE" },
        );
        setNotices((current) => ({
          ...current,
          [id]: `${removal.removed.id} removed${removal.removed.forced ? " (forced)" : ""}.`,
        }));
        setForceOpen((current) => ({ ...current, [id]: false }));
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const findings = (error.details as { findings?: PluginFinding[] } | undefined)?.findings;
        if (findings !== undefined && findings.length > 0) {
          setRefusals((current) => ({ ...current, [id]: findings }));
        }
        if (/active/i.test(error.message)) {
          setForceOpen((current) => ({ ...current, [id]: true }));
        }
        setNotices((current) => ({ ...current, [id]: error.message }));
      } else {
        setNotices((current) => ({ ...current, [id]: errorText(error) }));
      }
    } finally {
      setBusy(null);
      onChanged();
    }
  }

  return { busy, notices, refusals, forceOpen, act };
}
