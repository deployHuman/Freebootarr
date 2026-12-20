"use client";

import { useApi, type ApiState } from "../../../lib/useApi";
import type { PluginHostListResponse } from "../../../lib/types";
import {
  PLUGIN_HOST_PATH,
  PLUGINS_PATH,
  buildHostRows,
  type PluginHostRow,
  type PluginsResponse,
} from "./pluginModel";

export interface PluginsDataState {
  plugins: ApiState<PluginsResponse>;
  hostStatus: ApiState<PluginHostListResponse>;
  discovered: PluginsResponse["plugins"];
  valid: number;
  active: number;
  hostStatuses: PluginHostListResponse["plugins"];
  hostRows: PluginHostRow[];
  ready: number;
}

export function usePluginsData(): PluginsDataState {
  const plugins = useApi<PluginsResponse>(PLUGINS_PATH);
  const hostStatus = useApi<PluginHostListResponse>(PLUGIN_HOST_PATH);

  const discovered = plugins.data?.plugins ?? [];
  const valid = discovered.filter((plugin) => plugin.status === "valid").length;
  const active = discovered.filter((plugin) => plugin.enabled).length;
  const hostStatuses = hostStatus.data?.plugins ?? [];
  const hostRows = buildHostRows(discovered, hostStatuses);
  const ready = hostStatuses.filter((status) => status.state === "ready").length;

  return { plugins, hostStatus, discovered, valid, active, hostStatuses, hostRows, ready };
}
