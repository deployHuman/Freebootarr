/**
 * Options every command accepts, and the contract a caller scripts against.
 *
 * The registry renders these through `commands --json`; the dispatcher parses
 * them; `--help` prints them. One list, three consumers.
 */

import type { ArgSpec } from "./command.js";
import { DEFAULT_API_URL, DEFAULT_TIMEOUT_MS } from "./client.js";

/**
 * Every option that may carry a secret. The output redactor scans raw argv for
 * these, so a value is hidden even when parsing fails before the command runs.
 */
export const SECRET_OPTION_NAMES = ["--api-key", "--secret", "--source-key"] as const;

export const GLOBAL_OPTIONS: readonly ArgSpec[] = [
  {
    name: "--api-url",
    required: false,
    type: "string",
    description: `API base URL (default ${DEFAULT_API_URL})`,
  },
  {
    name: "--api-key",
    required: false,
    type: "string",
    description: "API key; defaults to FREEBOOTARR_API_KEY and is sent as ?apikey=",
  },
  {
    name: "--timeout",
    required: false,
    type: "number",
    description: `Request timeout in milliseconds (default ${DEFAULT_TIMEOUT_MS})`,
  },
  {
    name: "--json",
    required: false,
    type: "boolean",
    description: "Print the stable JSON envelope on stdout; errors as JSON on stderr",
  },
  {
    name: "--quiet",
    required: false,
    type: "boolean",
    description: "Suppress the table and print only identifiers",
  },
  {
    name: "--dry-run",
    required: false,
    type: "boolean",
    description: "Print the mutating request instead of sending it",
  },
  {
    name: "--help",
    required: false,
    type: "boolean",
    description: "Print help for the command",
  },
];

export interface ExitCodeDoc {
  code: number;
  meaning: string;
}

/** The exit-code table, documented in `--help` and discoverable as JSON. */
export const EXIT_CODES: readonly ExitCodeDoc[] = [
  { code: 0, meaning: "success" },
  { code: 1, meaning: "the request failed or the caller must act (HTTP 4xx/5xx)" },
  { code: 2, meaning: "usage error: unknown command, flag or value" },
  { code: 3, meaning: "the API server is unreachable or timed out" },
];
