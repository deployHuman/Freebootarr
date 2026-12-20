/**
 * The activation gate: a static reading of a plugin against its manifest.
 *
 * This is a gate and a review aid, not a sandbox. The scan is deliberately
 * heuristic: it looks at lines of source text for known shapes, so a plugin can
 * evade it with string construction, an indirection through a dependency, or
 * minified code the patterns do not name. What it does buy is that a plugin
 * which plainly opens the database, evaluates code, spawns a process, or
 * reaches a host it did not declare is refused before it is ever activated.
 * Real enforcement belongs to the out-of-process host, which applies the same
 * grants at runtime.
 *
 * Evidence is a source line, trimmed and capped, so a reviewer can look at the
 * exact place the gate reacted to.
 */

import { CORE_API, type PluginManifest } from "./manifest.js";

export type FindingSeverity = "blocking" | "warning" | "info";
export type RiskLevel = "low" | "medium" | "high";

export interface Finding {
  id: string;
  severity: FindingSeverity;
  title: string;
  detail: string;
  evidence?: string;
}

export interface PluginAnalysis {
  findings: Finding[];
  risk: RiskLevel;
  blocking: boolean;
  /** Plain sentences describing what the manifest says the plugin does. */
  summary: string[];
}

interface SourceRule {
  id: string;
  severity: FindingSeverity;
  title: string;
  detail: string;
  patterns: readonly RegExp[];
}

const MAX_EVIDENCE_LINES = 3;
const MAX_EVIDENCE_CHARS = 200;
const LARGE_ENTRY_BYTES = 64 * 1024;

const DATABASE_RULES: SourceRule = {
  id: "database-access",
  severity: "blocking",
  title: "Database access",
  detail:
    "A plugin may never open the store. Reading or writing the database outside the core's decision path would let it rewrite the record.",
  patterns: [/\bnode:sqlite\b/, /\bbetter-sqlite3\b/, /\bnew\s+DatabaseSync\s*\(/, /\.prepare\s*\(/],
};

const DYNAMIC_CODE_RULES: SourceRule = {
  id: "dynamic-code",
  severity: "blocking",
  title: "Dynamic code evaluation",
  detail:
    "eval and new Function turn data into code, which defeats both the manifest review and the runtime context.",
  patterns: [/\beval\s*\(/, /\bnew\s+Function\s*\(/],
};

const PROCESS_RULES: SourceRule = {
  id: "process-spawn",
  severity: "blocking",
  title: "Process spawning",
  detail:
    "A plugin that can start another process can leave the grants of its own process behind; the host does not allow it.",
  patterns: [
    /\bchild_process\b/,
    /\b(?:spawn|spawnSync|execFile|execFileSync|fork)\s*\(/,
    /(?<![\w.])exec\s*\(/,
    /\bexecSync\s*\(/,
  ],
};

const NETWORK_RULES: SourceRule = {
  id: "network-use",
  severity: "warning",
  title: "Network use",
  detail: "The entry point makes network calls.",
  patterns: [
    /\bfetch\s*\(/,
    /\bhttps?\s*\.\s*(?:request|get)\s*\(/,
    /\bnet\s*\.\s*connect\s*\(/,
    /\bWebSocket\b/,
  ],
};

const FILESYSTEM_RULES: SourceRule = {
  id: "filesystem-use",
  severity: "warning",
  title: "Filesystem use",
  detail: "The entry point touches the filesystem.",
  patterns: [
    /\bnode:fs\b/,
    /\brequire\s*\(\s*["'](?:node:)?fs["']\s*\)/,
    /\bfrom\s+["'](?:node:)?fs["']/,
    /\breadFile(?:Sync)?\s*\(/,
    /\bwriteFile(?:Sync)?\s*\(/,
  ],
};

const WRITE_RULES: SourceRule = {
  id: "filesystem-write",
  severity: "warning",
  title: "Filesystem write",
  detail: "The entry point writes to the filesystem.",
  patterns: [
    /\b(?:writeFile|appendFile|createWriteStream|mkdir|rm|rmdir|unlink|rename|copyFile|truncate)(?:Sync)?\s*\(/,
  ],
};

const READ_RULES: SourceRule = {
  id: "filesystem-read",
  severity: "warning",
  title: "Filesystem read",
  detail: "The entry point reads the filesystem.",
  patterns: [/\breadFile(?:Sync)?\s*\(/, /\bcreateReadStream\s*\(/, /\breaddir(?:Sync)?\s*\(/],
};

const ENV_RULES: SourceRule = {
  id: "env-access",
  severity: "warning",
  title: "Process environment access",
  detail:
    "process.env is ambient, not granted. Secrets must be named in the manifest and resolved by the host.",
  patterns: [/\bprocess\s*\.\s*env\b/],
};

const SECRET_LITERAL_RULES: SourceRule = {
  id: "secret-literal",
  severity: "warning",
  title: "Secret or token literal",
  detail:
    "A literal that looks like a credential belongs in the host's secret store, not in plugin source. The manifest names secrets, never values.",
  patterns: [
    /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*["'][^"']{3,}["']/i,
  ],
};

const SOURCE_RULES = [
  DATABASE_RULES,
  DYNAMIC_CODE_RULES,
  PROCESS_RULES,
  NETWORK_RULES,
  FILESYSTEM_RULES,
  WRITE_RULES,
  READ_RULES,
  ENV_RULES,
  SECRET_LITERAL_RULES,
];

interface Match {
  rule: SourceRule;
  lines: string[];
}

function redactCredentials(line: string): string {
  return line.replace(/(["'`])(?:(?!\1).)*\1/g, '"***"');
}

function evidenceFor(source: string, rule: SourceRule): string[] {
  const evidence: string[] = [];
  const lines = source.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!rule.patterns.some((pattern) => pattern.test(line))) continue;
    const trimmed = line.trim().slice(0, MAX_EVIDENCE_CHARS);
    const safe = rule === SECRET_LITERAL_RULES ? redactCredentials(trimmed) : trimmed;
    evidence.push(`line ${index + 1}: ${safe}`);
    if (evidence.length >= MAX_EVIDENCE_LINES) break;
  }

  return evidence;
}

function scan(source: string): Match[] {
  const matches: Match[] = [];
  for (const rule of SOURCE_RULES) {
    const lines = evidenceFor(source, rule);
    if (lines.length > 0) matches.push({ rule, lines });
  }
  return matches;
}

function finding(
  id: string,
  severity: FindingSeverity,
  title: string,
  detail: string,
  evidence?: string[],
): Finding {
  return {
    id,
    severity,
    title,
    detail,
    ...(evidence === undefined || evidence.length === 0
      ? {}
      : { evidence: evidence.join("\n") }),
  };
}

interface GrantParts {
  wildcard: boolean;
  host: string;
  port: number | null;
}

function grantParts(grant: string): GrantParts {
  const colon = grant.lastIndexOf(":");
  const hasPort = colon > 0 && /^\d+$/.test(grant.slice(colon + 1));
  const hostPart = hasPort ? grant.slice(0, colon) : grant;
  const wildcard = hostPart.startsWith("*.");
  return {
    wildcard,
    host: (wildcard ? hostPart.slice(2) : hostPart).toLowerCase(),
    port: hasPort ? Number(grant.slice(colon + 1)) : null,
  };
}

/**
 * A grant without a port covers the host on any port; a grant with a port
 * covers only that port. `*.example.com` covers subdomains, not the apex.
 */
export function hostGranted(
  grants: readonly string[],
  host: string,
  port: number | null = null,
): boolean {
  const target = host.toLowerCase().replace(/\.$/, "");
  for (const grant of grants) {
    const parts = grantParts(grant);
    const hostMatches = parts.wildcard
      ? target.length > parts.host.length && target.endsWith(`.${parts.host}`)
      : target === parts.host;
    if (!hostMatches) continue;
    if (parts.port === null) return true;
    if (port === null || port === parts.port) return true;
  }
  return false;
}

function defaultPort(protocol: string): number | null {
  if (protocol === "https:" || protocol === "wss:") return 443;
  if (protocol === "http:" || protocol === "ws:") return 80;
  return null;
}

/** The port a URL actually reaches, including the scheme's default. */
export function effectivePort(url: URL): number | null {
  if (url.port !== "") return Number(url.port);
  return defaultPort(url.protocol);
}

interface ExtractedHost {
  host: string;
  port: number | null;
}

const URL_HOST = /(https?|wss?):\/\/([A-Za-z0-9.-]+)(?::(\d{1,5}))?/g;
const QUOTED_HOST =
  /["'`]((?:\*\.)?[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}|localhost)(?::(\d{1,5}))?["'`]/g;
const OPTIONS_HOST = /\bhost(?:name)?\s*:\s*["']([A-Za-z0-9.-]+)["']/g;

/** Hosts an entry point names literally. Constructed hosts are invisible here. */
export function extractHosts(source: string): ExtractedHost[] {
  const found = new Map<string, ExtractedHost>();

  for (const match of source.matchAll(URL_HOST)) {
    const scheme = `${match[1] ?? "https"}:`;
    const host = match[2] ?? "";
    const port = match[3] === undefined ? defaultPort(scheme) : Number(match[3]);
    if (host.length > 0) found.set(`${host}:${port ?? "any"}`, { host, port });
  }

  const networkLine =
    /\bfetch\s*\(|\bhttps?\s*\.\s*(?:request|get)\s*\(|\bnet\s*\.\s*connect\s*\(|\bWebSocket\b/;
  for (const line of source.split(/\r?\n/)) {
    if (!networkLine.test(line)) continue;
    for (const match of line.matchAll(QUOTED_HOST)) {
      const host = match[1] ?? "";
      if (host.length === 0) continue;
      const port = match[2] === undefined ? null : Number(match[2]);
      found.set(`${host}:${port ?? "any"}`, { host, port });
    }
    for (const match of line.matchAll(OPTIONS_HOST)) {
      const host = match[1] ?? "";
      if (host.length === 0) continue;
      found.set(`${host}:any`, { host, port: null });
    }
  }

  return [...found.values()];
}

const SECRET_USE = /\bsecrets\s*\.\s*get\s*\(\s*["']([^"']+)["']/g;

function summaryOf(manifest: PluginManifest): string[] {
  const summary: string[] = [`Declares the ${manifest.kinds.join(", ")} kind.`];

  if (manifest.mediaTypes.length > 0) {
    summary.push(`Applies to ${manifest.mediaTypes.join(", ")}.`);
  }
  if (manifest.components.length > 0) {
    summary.push(`Owns the ${manifest.components.join(", ")} component.`);
  }
  if (manifest.protocol !== null) {
    summary.push(`Speaks the ${manifest.protocol} protocol.`);
  }

  const { network, readPaths, writePaths, secrets, events } = manifest.capabilities;
  for (const host of network) summary.push(`Reaches ${host}.`);
  for (const path of readPaths) summary.push(`Reads ${path}.`);
  for (const path of writePaths) summary.push(`Writes to ${path}.`);
  for (const name of secrets) summary.push(`Reads the secret ${name} by name.`);
  for (const type of events) summary.push(`Subscribes to ${type}.`);

  if (
    network.length === 0 &&
    readPaths.length === 0 &&
    writePaths.length === 0 &&
    secrets.length === 0 &&
    events.length === 0
  ) {
    summary.push("Declares no capability grants.");
  }

  return summary;
}

/** Reads the manifest and the entry source; the source is text from a bundle. */
export function analysePlugin(manifest: PluginManifest, source: string): PluginAnalysis {
  const findings: Finding[] = [];
  const matches = scan(source);

  if (manifest.coreApi !== CORE_API) {
    findings.push(
      finding(
        "core-api-mismatch",
        "blocking",
        "Core API mismatch",
        `The manifest targets core API ${manifest.coreApi}; this core speaks ${CORE_API}. A different contract is refused, never narrowed.`,
      ),
    );
  }

  for (const match of matches) {
    if (
      match.rule === FILESYSTEM_RULES ||
      match.rule === WRITE_RULES ||
      match.rule === READ_RULES
    ) {
      continue;
    }
    findings.push(
      finding(match.rule.id, match.rule.severity, match.rule.title, match.rule.detail, match.lines),
    );
  }

  const network = matches.find((match) => match.rule === NETWORK_RULES);
  if (network !== undefined) {
    if (manifest.capabilities.network.length === 0) {
      findings.push(
        finding(
          "network-ungranted",
          "blocking",
          "Network use without a network grant",
          "The manifest declares no `network` grant, so the plugin may not make outbound requests.",
          network.lines,
        ),
      );
    } else {
      const hosts = extractHosts(source);
      const ungranted = hosts.filter(
        (host) => !hostGranted(manifest.capabilities.network, host.host, host.port),
      );
      if (ungranted.length > 0) {
        findings.push(
          finding(
            "network-host-ungranted",
            "blocking",
            "Network host is not granted",
            `The source names ${ungranted.map((host) => host.host).join(", ")}, which the manifest's network grant does not cover.`,
            ungranted.map((host) => host.host),
          ),
        );
      } else if (hosts.length === 0) {
        findings.push(
          finding(
            "network-host-unknown",
            "warning",
            "Network use without a literal host",
            "Network calls were found but no host could be extracted, so the grant could not be checked statically. The host must enforce it at runtime.",
            network.lines,
          ),
        );
      }
    }
  }

  const write = matches.find((match) => match.rule === WRITE_RULES);
  if (write !== undefined) {
    if (manifest.capabilities.writePaths.length === 0) {
      findings.push(
        finding(
          "fs-write-ungranted",
          "blocking",
          "Filesystem write without a writePaths grant",
          "The manifest declares no `writePaths` grant, so the plugin may not write files.",
          write.lines,
        ),
      );
    } else {
      findings.push(
        finding(
          "fs-write-declared",
          "info",
          "Filesystem write is declared",
          `Writes are expected under: ${manifest.capabilities.writePaths.join(", ")}. The runtime context confines them.`,
          write.lines,
        ),
      );
    }
  }

  const read = matches.find((match) => match.rule === READ_RULES);
  if (read !== undefined) {
    if (manifest.capabilities.readPaths.length === 0) {
      findings.push(
        finding(
          "fs-read-ungranted",
          "warning",
          "Filesystem read without a readPaths grant",
          "The source reads files but the manifest declares no `readPaths` grant; the scoped context will refuse the read at runtime.",
          read.lines,
        ),
      );
    } else {
      findings.push(
        finding(
          "fs-read-declared",
          "info",
          "Filesystem read is declared",
          `Reads are expected under: ${manifest.capabilities.readPaths.join(", ")}.`,
          read.lines,
        ),
      );
    }
  }

  const secretsUsed = [...source.matchAll(SECRET_USE)].map((match) => match[1] ?? "");
  const undeclaredSecrets = secretsUsed.filter(
    (name) => !manifest.capabilities.secrets.includes(name),
  );
  if (undeclaredSecrets.length > 0) {
    findings.push(
      finding(
        "secret-undeclared",
        "warning",
        "Secret name is not declared",
        `The source asks for ${undeclaredSecrets.join(", ")}; the scoped context refuses any name the manifest does not list.`,
      ),
    );
  }

  if (manifest.capabilities.network.length > 0 && network === undefined) {
    findings.push(
      finding(
        "network-grant-unused",
        "warning",
        "Network grant is declared but unused",
        `The manifest grants ${manifest.capabilities.network.join(", ")} but the entry point shows no network call. A grant wider than the code needs is worth narrowing.`,
      ),
    );
  }
  if (manifest.capabilities.writePaths.length > 0 && write === undefined) {
    findings.push(
      finding(
        "fs-write-grant-unused",
        "warning",
        "Write grant is declared but unused",
        `The manifest grants writes to ${manifest.capabilities.writePaths.join(", ")} but the entry point shows no write call.`,
      ),
    );
  }
  if (manifest.capabilities.secrets.length > 0 && secretsUsed.length === 0) {
    findings.push(
      finding(
        "secrets-grant-unused",
        "warning",
        "Secret grant is declared but unused",
        "The manifest names secrets but the entry point never calls `secrets.get`.",
      ),
    );
  }

  const bytes = Buffer.byteLength(source, "utf8");
  if (bytes > LARGE_ENTRY_BYTES) {
    findings.push(
      finding(
        "large-entry",
        "warning",
        "Large entry point",
        `The entry point is ${Math.round(bytes / 1024)} KiB. Large files are harder to review and often contain dependencies the manifest cannot describe.`,
      ),
    );
  }

  const blocking = findings.some((entry) => entry.severity === "blocking");
  const warning = findings.some((entry) => entry.severity === "warning");

  return {
    findings,
    risk: blocking ? "high" : warning ? "medium" : "low",
    blocking,
    summary: summaryOf(manifest),
  };
}
