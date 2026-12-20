"use client";

import { useState } from "react";
import { ApiError, apiJson, errorText } from "../../../lib/api";
import type { PluginHostStatusResponse } from "../../../lib/types";
import { PLUGINS_PATH } from "./pluginModel";

export interface PluginHostActionsState {
  hostBusy: string | null;
  hostNotices: Record<string, string>;
  hostAction: (id: string, action: "run" | "stop") => Promise<void>;
}

export function usePluginHostActions(onChanged: () => void): PluginHostActionsState {
  const [hostBusy, setHostBusy] = useState<string | null>(null);
  const [hostNotices, setHostNotices] = useState<Record<string, string>>({});

  async function hostAction(id: string, action: "run" | "stop"): Promise<void> {
    setHostBusy(id);
    setHostNotices((current) => ({ ...current, [id]: "" }));

    try {
      const result = await apiJson<PluginHostStatusResponse>(
        `${PLUGINS_PATH}/${encodeURIComponent(id)}/${action}`,
        "POST",
        {},
      );
      setHostNotices((current) => ({
        ...current,
        [id]: `${result.status.id} is ${result.status.state}.`,
      }));
    } catch (error) {
      if (error instanceof ApiError) {
        // The route maps a host refusal to 409 with a code; showing the code is
        // what turns "it did not start" into something an operator can look up.
        const code = (error.details as { code?: string } | undefined)?.code;
        setHostNotices((current) => ({
          ...current,
          [id]: code === undefined ? error.message : `${error.message} [${code}]`,
        }));
      } else {
        setHostNotices((current) => ({ ...current, [id]: errorText(error) }));
      }
    } finally {
      setHostBusy(null);
      onChanged();
    }
  }

  return { hostBusy, hostNotices, hostAction };
}
