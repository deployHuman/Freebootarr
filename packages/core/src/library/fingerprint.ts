/**
 * The opt-in fingerprint rung: Chromaprint (`fpcalc`) → AcoustID.
 *
 * A fingerprint is the last resort for a music file whose tags and folder say
 * nothing. It is expensive and it talks to a rate-limited service, so it is
 * opt-in twice — the `library.fingerprint` setting and a per-run request — and
 * every answer is cached against the file's own identity. An unchanged file is
 * not fingerprinted or looked up twice.
 *
 * The rung resolves an album, not one track: each track's AcoustID recording is
 * expanded to the releases that contain it, and a release must be supported by
 * a majority of the tracks before it is `confirmed`. A tie, or a single track,
 * is named rather than guessed.
 *
 * Without `fpcalc` or the AcoustID key the provider answers `available: false`
 * with the reason, and the scan records it. The rung is never skipped silently.
 */

import { execFile } from "node:child_process";
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";
import { createHttpClient, HttpError, type HttpClient } from "../http/index.js";
import { CONFIG } from "../config/index.js";
import type { ProviderProbeResult } from "../metadata/types.js";
import { effectiveSettings } from "../settings.js";
import { MS_PER_DAY } from "../time.js";
import {
  selectFingerprint,
  selectFingerprintByValue,
  upsertFingerprint,
} from "../persist/library-fingerprints.js";
import type { FingerprintAlbumResult } from "./identify.js";
import type { AcoustIdMatch, FingerprintResult } from "./scan-types.js";
import { messageOf } from "../errors.js";

/** The settings key that carries the AcoustID application key. */
export const ACOUSTID_KEY_SETTING = "lookups.acoustid_api_key";

/** The environment fallback for the same key, for a host that cannot use Setup. */
export const ACOUSTID_KEY_ENV = "FREEBOOTARR_ACOUSTID_API_KEY";

const ACOUSTID_BASE_URL = "https://api.acoustid.org/v2/";
const ACOUSTID_PROBE_TRACK_ID = "9ff43b6a-4f16-427c-93c2-92307ca505e0";
const FPCALC_MAX_OUTPUT = 1024 * 1024;

export interface AcoustIdProbeOptions {
  readonly fetch?: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * Test an AcoustID application key with one fixed public track lookup.
 *
 * AcoustID has no key-only endpoint; a valid key answers this lookup with 200,
 * while an unknown key is refused before the track is read. The key travels in
 * the documented header, never in the URL or a message.
 */
export async function probeAcoustIdKey(
  apiKey: string,
  options: AcoustIdProbeOptions = {},
): Promise<ProviderProbeResult> {
  const key = apiKey.trim();
  if (key === "") {
    return { status: null, reason: "AcoustID application key is empty" };
  }
  const http = createHttpClient({
    baseUrl: ACOUSTID_BASE_URL,
    userAgent: CONFIG.http.userAgentProduct.default,
    timeoutMs: options.timeoutMs ?? CONFIG.provider.requestTimeoutMs.default,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    retries: 0,
  });
  try {
    await http.getJson(
      `lookup?format=json&trackid=${encodeURIComponent(ACOUSTID_PROBE_TRACK_ID)}`,
      { headers: { "Acoustid-App-Key": key } },
    );
    return { status: 200, reason: null };
  } catch (error) {
    if (HttpError.is(error)) {
      if (error.status === 400 || error.status === 401 || error.status === 403) {
        return {
          status: error.status,
          reason: "AcoustID rejected the configured application key",
        };
      }
      if (error.kind === "rate-limited") {
        return { status: error.status, reason: "AcoustID rate limit reached" };
      }
      return { status: error.status, reason: "AcoustID is unavailable" };
    }
    return { status: null, reason: messageOf(error) };
  }
}

export interface FingerprintProvider {
  readonly identify: (
    files: readonly string[],
    signal?: AbortSignal,
  ) => Promise<FingerprintAlbumResult>;
  available(): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
}

export interface RecordingRelease {
  readonly id: string;
  readonly title: string;
}

export interface FingerprintProviderOptions {
  readonly command: string;
  readonly apiKey: string | null;
  readonly timeoutMs: number;
  readonly maxPerGroup: number;
  readonly minScore: number;
  readonly intervalMs: number;
  readonly cacheDays: number;
  /** MusicBrainz's recording→releases step; absent names the rung unavailable. */
  readonly recordingReleases?: ((recordingId: string) => Promise<readonly RecordingRelease[]>) | undefined;
  readonly userAgent?: string | undefined;
  readonly fetch?: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
  readonly clock?: (() => Date) | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly runCommand?: ((
    command: string,
    args: readonly string[],
    timeoutMs: number,
  ) => Promise<string>) | undefined;
}

function runFpcalc(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      { timeout: timeoutMs, maxBuffer: FPCALC_MAX_OUTPUT, encoding: "utf8" },
      (error, stdout) => {
        if (error !== null) reject(error instanceof Error ? error : new Error("fpcalc could not be started"));
        else resolve(stdout);
      },
    );
  });
}

function firstLine(text: string): string | null {
  const line = text
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value.length > 0);
  return line ?? null;
}

async function runsAt(candidate: string): Promise<boolean> {
  try {
    await fs.access(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The absolute path the configured command names, or null. A command with a
 * separator is used as given; a bare name is looked up on `PATH`, because
 * diagnostics must report where the binary actually is.
 */
async function resolveCommandPath(command: string): Promise<string | null> {
  if (command.length === 0) return null;
  if (command.includes(path.sep)) {
    return (await runsAt(command)) ? path.resolve(command) : null;
  }
  const directories = (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter((value) => value.length > 0);
  for (const directory of directories) {
    const candidate = path.join(directory, command);
    if (await runsAt(candidate)) return path.resolve(candidate);
  }
  return null;
}

/**
 * The one wording for a binary that did not run. It names the setting rather
 * than only the command, because the command is what the setting holds and a
 * person cannot fix a value they were not told about.
 */
function commandFailureReason(command: string, error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  if (code === "ENOENT") {
    return `\`library.fingerprint_command\` is "${command}", which was not found`;
  }
  return `\`library.fingerprint_command\` "${command}" could not run (${code.length > 0 ? code : "unknown error"})`;
}

function parseFpcalc(stdout: string): FingerprintResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as { duration?: unknown; fingerprint?: unknown };
  if (
    typeof record.duration !== "number" ||
    !Number.isFinite(record.duration) ||
    record.duration <= 0 ||
    typeof record.fingerprint !== "string" ||
    record.fingerprint.length === 0
  ) {
    return null;
  }
  return { durationSeconds: record.duration, fingerprint: record.fingerprint };
}

function bestMatch(payload: unknown, minScore: number): AcoustIdMatch | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as { status?: unknown; results?: unknown };
  if (record.status !== "ok" || !Array.isArray(record.results)) return null;
  let best: AcoustIdMatch | null = null;
  for (const result of record.results) {
    if (typeof result !== "object" || result === null) continue;
    const entry = result as {
      score?: unknown;
      recordings?: unknown;
    };
    if (typeof entry.score !== "number" || entry.score < minScore) continue;
    if (!Array.isArray(entry.recordings)) continue;
    const recording = entry.recordings.find(
      (candidate): candidate is { id: string; title?: unknown; artists?: unknown; releasegroups?: unknown } =>
        typeof candidate === "object" &&
        candidate !== null &&
        typeof (candidate as { id?: unknown }).id === "string" &&
        (candidate as { id: string }).id.length > 0,
    );
    if (recording === undefined) continue;
    if (best !== null && entry.score <= best.score) continue;
    const artists = Array.isArray(recording.artists)
      ? recording.artists
          .map((artist) =>
            typeof artist === "object" && artist !== null
              ? (artist as { name?: unknown }).name
              : null,
          )
          .filter((name): name is string => typeof name === "string" && name.length > 0)
      : [];
    const groups = Array.isArray(recording.releasegroups)
      ? recording.releasegroups.filter(
          (group): group is { id: string; title?: unknown } =>
            typeof group === "object" &&
            group !== null &&
            typeof (group as { id?: unknown }).id === "string",
        )
      : [];
    best = {
      score: entry.score,
      recordingId: recording.id,
      title: typeof recording.title === "string" ? recording.title : null,
      artist: artists[0] ?? null,
      releaseGroupId: groups[0]?.id ?? null,
      releaseGroupTitle:
        typeof groups[0]?.title === "string" ? groups[0].title : null,
    };
  }
  return best;
}

function cacheFresh(fetchedAt: string, cacheDays: number, now: Date): boolean {
  if (cacheDays <= 0) return false;
  const fetched = Date.parse(fetchedAt);
  if (!Number.isFinite(fetched)) return false;
  return now.getTime() - fetched <= cacheDays * MS_PER_DAY;
}

interface CachedAnswer {
  readonly recordingId: string | null;
  readonly score: number | null;
}

function answerOf(row: {
  readonly recording_id: string | null;
  readonly score: number | null;
}): CachedAnswer {
  return { recordingId: row.recording_id, score: row.score };
}

/**
 * Build the provider. Every external edge — the binary, the HTTP transport, the
 * clock and the MusicBrainz resolver — is injectable, so a test proves the
 * ladder without shipping a fingerprint.
 */
export function createFingerprintProvider(
  options: FingerprintProviderOptions,
): FingerprintProvider {
  const clock = options.clock ?? (() => new Date());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const run = options.runCommand ?? runFpcalc;
  let availability: Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: string }
  > | null = null;

  const http: HttpClient = createHttpClient({
    baseUrl: ACOUSTID_BASE_URL,
    userAgent: options.userAgent ?? CONFIG.http.userAgentProduct.default,
    timeoutMs: options.timeoutMs,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    retries: 1,
  });

  async function checkAvailability(): Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: string }
  > {
    if (options.apiKey === null || options.apiKey.trim().length === 0) {
      return {
        ok: false,
        reason:
          `\`${ACOUSTID_KEY_SETTING}\` is not set in Setup → External lookups ` +
          `(or \`${ACOUSTID_KEY_ENV}\`)`,
      };
    }
    if (options.recordingReleases === undefined) {
      return { ok: false, reason: "no MusicBrainz recording-to-release resolver is configured" };
    }
    try {
      await run(options.command, ["-version"], options.timeoutMs);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: commandFailureReason(options.command, error) };
    }
  }

  async function lookup(
    fingerprint: string,
    durationSeconds: number,
    signal: AbortSignal | undefined,
  ): Promise<CachedAnswer> {
    const key = options.apiKey ?? "";
    const query = new URLSearchParams({
      client: key,
      meta: "recordings releasegroups",
      duration: String(Math.round(durationSeconds)),
      fingerprint,
    });
    const payload = await http.getJson(`lookup?${query.toString()}`, {
      ...(signal === undefined ? {} : { signal }),
      retryable: true,
    });
    const match = bestMatch(payload, options.minScore);
    return { recordingId: match?.recordingId ?? null, score: match?.score ?? null };
  }

  async function fingerprintOne(
    file: string,
    signal: AbortSignal | undefined,
  ): Promise<CachedAnswer> {
    const stat = await fs.stat(file);
    const now = clock();
    const cached = selectFingerprint({
      dev: stat.dev,
      ino: stat.ino,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
    });
    if (cached !== undefined && cacheFresh(cached.fetched_at, options.cacheDays, now)) {
      return answerOf(cached);
    }

    const stdout = await run(options.command, ["-json", file], options.timeoutMs);
    const fingerprint = parseFpcalc(stdout);
    if (fingerprint === null) return { recordingId: null, score: null };

    const byValue = selectFingerprintByValue(fingerprint.fingerprint);
    if (byValue !== undefined && cacheFresh(byValue.fetched_at, options.cacheDays, now)) {
      upsertFingerprint({
        dev: stat.dev,
        ino: stat.ino,
        size_bytes: stat.size,
        mtime_ms: stat.mtimeMs,
        duration_seconds: fingerprint.durationSeconds,
        fingerprint: fingerprint.fingerprint,
        recording_id: byValue.recording_id,
        score: byValue.score,
        fetched_at: byValue.fetched_at,
      });
      return answerOf(byValue);
    }

    const answer = await lookup(fingerprint.fingerprint, fingerprint.durationSeconds, signal);
    const fetchedAt = now.toISOString();
    upsertFingerprint({
      dev: stat.dev,
      ino: stat.ino,
      size_bytes: stat.size,
      mtime_ms: stat.mtimeMs,
      duration_seconds: fingerprint.durationSeconds,
      fingerprint: fingerprint.fingerprint,
      recording_id: answer.recordingId,
      score: answer.score,
      fetched_at: fetchedAt,
    });
    return answer;
  }

  async function identifyAlbum(
    files: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<FingerprintAlbumResult> {
    const available = await (availability ??= checkAvailability());
    if (!available.ok) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: `fingerprint-unavailable: ${available.reason}`,
      };
    }
    if (files.length > options.maxPerGroup) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: "fingerprint-too-many-tracks",
      };
    }

    const recordings = new Set<string>();
    for (const [index, file] of files.entries()) {
      if (signal?.aborted) throw new DOMException("scan cancelled", "AbortError");
      if (index > 0) await sleep(options.intervalMs);
      const answer = await fingerprintOne(file, signal);
      if (answer.recordingId !== null) recordings.add(answer.recordingId);
    }
    if (recordings.size === 0) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: "fingerprint-no-match",
      };
    }

    const resolver = options.recordingReleases;
    if (resolver === undefined) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: `fingerprint-unavailable: no MusicBrainz recording-to-release resolver is configured`,
      };
    }

    const counts = new Map<string, { title: string; count: number }>();
    for (const recordingId of recordings) {
      let releases: readonly RecordingRelease[] = [];
      try {
        releases = await resolver(recordingId);
      } catch {
        continue;
      }
      for (const release of releases) {
        const existing = counts.get(release.id);
        if (existing === undefined) counts.set(release.id, { title: release.title, count: 1 });
        else existing.count += 1;
      }
    }
    if (counts.size === 0) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: "fingerprint-no-release",
      };
    }

    // An album is confirmed when a majority of its fingerprinted tracks name
    // the same release. One recording cannot distinguish two editions; a single
    // track is therefore possible, never confirmed.
    const required =
      recordings.size === 1 ? 1 : Math.max(2, Math.ceil(recordings.size / 2));
    const ordered = [...counts.entries()].sort((left, right) => right[1].count - left[1].count);
    const best = ordered[0];
    if (best === undefined || best[1].count < required) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: "fingerprint-ambiguous",
      };
    }
    const tie = ordered[1];
    if (tie !== undefined && tie[1].count === best[1].count) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: "fingerprint-ambiguous",
      };
    }
    return {
      confidence: recordings.size === 1 ? "possible" : "confirmed",
      rung: 5,
      subject: { kind: "release", id: best[0], name: best[1].title },
      reason: "acoustid-match",
    };
  }

  return {
    available: () => (availability ??= checkAvailability()),
    identify: identifyAlbum,
  };
}

/** What diagnostics shows: the setting, the switch, the binary and its version. */
export interface FingerprintToolReport {
  /** The `library.fingerprint_command` value. */
  readonly configured: string;
  /** The `library.fingerprint` switch. */
  readonly enabled: boolean;
  /** The resolved binary path, null when absent. */
  readonly path: string | null;
  /** The first non-empty line of `fpcalc -version`, null when it did not run. */
  readonly version: string | null;
  /** Why the binary is absent, null when it ran. */
  readonly reason: string | null;
}

export interface FingerprintToolOptions {
  /** Defaults to `library.fingerprint_command`. */
  readonly command?: string | undefined;
  /** Defaults to `library.fingerprint`. */
  readonly enabled?: boolean | undefined;
  /** Defaults to `library.fingerprint_timeout_ms`. */
  readonly timeoutMs?: number | undefined;
  /** Test seam: the same runner the provider uses in production. */
  readonly runCommand?:
    | ((
        command: string,
        args: readonly string[],
        timeoutMs: number,
      ) => Promise<string>)
    | undefined;
}

/**
 * The fingerprint rung's prerequisites as facts: the configured command, the
 * switch, where the binary resolves to and the version it reports.
 *
 * A missing binary is something a person can install, not a generic 503, so the
 * reason names `library.fingerprint_command` and the value it holds. This only
 * reads settings, `PATH` and `fpcalc -version`: it writes nothing and never
 * reaches AcoustID.
 */
export async function describeFingerprintTool(
  options: FingerprintToolOptions = {},
): Promise<FingerprintToolReport> {
  const settings = effectiveSettings();
  const configured = options.command ?? settings.library.fingerprint_command;
  const enabled = options.enabled ?? settings.library.fingerprint;
  const timeoutMs = options.timeoutMs ?? settings.library.fingerprint_timeout_ms;
  const run = options.runCommand ?? runFpcalc;
  const resolved = await resolveCommandPath(configured);
  try {
    const stdout = await run(configured, ["-version"], timeoutMs);
    return { configured, enabled, path: resolved, version: firstLine(stdout), reason: null };
  } catch (error) {
    return {
      configured,
      enabled,
      path: resolved,
      version: null,
      reason: commandFailureReason(configured, error),
    };
  }
}
