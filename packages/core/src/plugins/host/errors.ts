/** Host and request errors; their class identity and wire codes are public. */

import type { PluginFailureCode, PluginRequestFailure } from "./types.js";

export class PluginHostError extends Error {
  readonly pluginId: string;
  readonly code: PluginFailureCode;

  constructor(pluginId: string, code: PluginFailureCode, reason: string) {
    super(`${pluginId}: ${reason}`);
    this.name = "PluginHostError";
    this.pluginId = pluginId;
    this.code = code;
  }
}

export class PluginRequestError extends Error {
  readonly pluginId: string;
  readonly code: PluginRequestFailure;

  constructor(pluginId: string, code: PluginRequestFailure, message: string) {
    super(`${pluginId}: ${message}`);
    this.name = "PluginRequestError";
    this.pluginId = pluginId;
    this.code = code;
  }
}
