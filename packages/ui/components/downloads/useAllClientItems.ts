"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../../lib/api";
import type { ClientItemWithSource, ClientQueuePayload } from "./clientQueueModel";
import type { QbitTarget } from "./clientTargets";

export interface AllClientItems {
  items: ClientItemWithSource[];
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** Every torrent in every configured client, for matching grabs to live rows. */
export function useAllClientItems(targets: readonly QbitTarget[]): AllClientItems {
  const [items, setItems] = useState<ClientItemWithSource[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((previous) => previous + 1), []);
  const key = targets.map((target) => `${target.id}:${target.name}`).join("|");

  useEffect(() => {
    const controller = new AbortController();
    if (targets.length === 0) {
      setItems([]);
      setError(null);
      setLoading(false);
      return () => controller.abort();
    }
    setLoading(true);
    setError(null);
    void Promise.all(
      targets.map(async (target): Promise<ClientItemWithSource[]> => {
        const queue = await api<ClientQueuePayload>(
          `/api/qbit/${encodeURIComponent(target.id)}/queue?limit=500`,
          { signal: controller.signal },
        );
        return queue.items.map((item) => ({
          ...item,
          clientTargetId: target.id,
          clientName: target.name,
        }));
      }),
    ).then(
      (groups) => {
        if (controller.signal.aborted) return;
        setItems(groups.flat());
        setLoading(false);
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setItems([]);
        setError(errorText(failure));
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [key, revision]);

  return { items, error, loading, reload };
}
