"use client";

import { useEffect, useRef, useState } from "react";
import { apiJson, ApiError, errorText } from "../../lib/api";
import type { MediaType } from "../../lib/types";
import { mediaLabel } from "../../lib/media-quality";
import { Button, ErrorNote, Field } from "../ui";
import { CredentialPageLink, ServiceAddressField } from "../controls";
import {
  SERVICE_ADDRESS_URL,
  ServiceAddressValueKind,
  serviceAddressValueOf,
  serviceAddressWire,
  type ServiceAddressValue,
} from "../../lib/serviceAddress";

/**
 * Turning "we found your Jellyfin" into "these are the folders it serves".
 *
 * The media server is the one process that already knows where a person keeps
 * their media, so the wizard reads its libraries instead of asking them to type
 * a path they have never seen. The read is a suggestion, never a write: the
 * person still chooses, and the chosen path goes into the ordinary setting the
 * importer already reads.
 */

const MEDIA_TYPES: readonly MediaType[] = ["music", "movie", "tv"];

/** The setting each choice writes; the server's `suggestions` use the same key. */
export function mediaRootKey(type: MediaType): string {
  return `media.${type}.library_root`;
}

export interface SetupLibrary {
  name: string;
  collectionType: string;
  mediaType: MediaType | null;
  locations: string[];
  id?: string;
}

export interface LibrarySuggestion {
  key: string;
  mediaType: MediaType;
  path: string;
  library: string;
}

export interface LibrariesAnswer {
  app: string;
  libraries: SetupLibrary[];
  suggestions: LibrarySuggestion[];
  hint: string | null;
}

/**
 * Read the media server's libraries.
 *
 * `announceUnauthorized: false` is the whole reason this is not a bare `api()`
 * call: a 401 here is the *media server* refusing the key the person just typed,
 * and raising the dashboard's token gate over it would sign them out of the wrong
 * system. The same refusal still reaches this panel as an `ApiError`.
 */
async function postLibraries(
  kind: string,
  baseUrl: string,
  apiKey: string,
): Promise<LibrariesAnswer> {
  return apiJson<LibrariesAnswer>(
    "/api/setup/libraries",
    "POST",
    { kind, baseUrl, apiKey },
    { announceUnauthorized: false },
  );
}

/** A person-facing sentence per expected refusal, rather than the raw envelope. */
function refusalText(failure: unknown): string {
  if (failure instanceof ApiError) {
    if (failure.status === 401) {
      return (
        "The media server refused that credential. Create or copy the right one " +
        "in its dashboard and paste it again."
      );
    }
    if (failure.status === 503) {
      return (
        "Could not reach the media server at that address. Check the host, the port, " +
        "and that this container can route to it."
      );
    }
  }
  return errorText(failure);
}

interface Choice {
  readonly library: SetupLibrary;
  readonly path: string;
}

/** Every library location a select may offer; a library with no path cannot be one. */
function choicesOf(libraries: readonly SetupLibrary[]): readonly Choice[] {
  const out: Choice[] = [];
  for (const library of libraries) {
    for (const path of library.locations) out.push({ library, path });
  }
  return out;
}

/**
 * The suggestions become the starting selection, but only where that path is
 * really on offer: a select whose value matches no option renders nothing.
 */
function defaultsOf(answer: LibrariesAnswer): Record<MediaType, string> {
  const offered = new Set(choicesOf(answer.libraries).map((choice) => choice.path));
  const picks: Record<MediaType, string> = { music: "", movie: "", tv: "" };
  for (const suggestion of answer.suggestions) {
    if (offered.has(suggestion.path)) picks[suggestion.mediaType] = suggestion.path;
  }
  return picks;
}

export interface LibraryConnectProps {
  /** The implementation id, so the preflight asks the right adapter. */
  kind: string;
  /** The product name, for labels: "Jellyfin", "Emby", "Plex". */
  label: string;
  /** `http://host:port` from the scan, or whatever was typed in the manual path. */
  initialBaseUrl: string;
  onClose: () => void;
  /** The roots the person wrote, so the page can show the same values. */
  onApplied?: ((roots: Partial<Record<MediaType, string>>) => void) | undefined;
  /**
   * The key the add panel just used. In this mode the integration is already
   * stored, the key is never rendered, and the read starts on its own.
   */
  readonly apiKey?: string;
  readonly saved?: boolean;
}

export function LibraryConnect({
  kind,
  label,
  initialBaseUrl,
  onClose,
  onApplied,
  apiKey,
  saved = false,
}: LibraryConnectProps) {
  const [baseUrl, setBaseUrl] = useState<ServiceAddressValue>(() =>
    serviceAddressValueOf(initialBaseUrl, SERVICE_ADDRESS_URL),
  );
  // Uncontrolled on purpose: a controlled input makes React write the typed key
  // back as a `value` attribute, and this secret may not appear in the markup at
  // all — not even masked. It is read once, at the moment the request is built.
  const apiKeyRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<LibrariesAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [picks, setPicks] = useState<Record<MediaType, string>>({
    music: "",
    movie: "",
    tv: "",
  });

  async function read(): Promise<void> {
    setBusy(true);
    setError(null);
    setAnswer(null);
    setResult(null);
    try {
      const body = await postLibraries(
        kind,
        serviceAddressWire(baseUrl),
        apiKey ?? apiKeyRef.current?.value ?? "",
      );
      setAnswer(body);
      setPicks(defaultsOf(body));
    } catch (failure) {
      setError(refusalText(failure));
    } finally {
      setBusy(false);
    }
  }

  // The integration is already saved when this mode is used, so the library
  // read is the next step, not another choice. The key never reaches the DOM.
  const autoRead = useRef(false);
  useEffect(() => {
    if (!saved || apiKey === undefined || autoRead.current) return;
    autoRead.current = true;
    void read();
  }, [saved, apiKey, read]);

  function pick(type: MediaType, path: string): void {
    setPicks((current) => ({ ...current, [type]: path }));
  }

  const chosen = MEDIA_TYPES.filter((type) => picks[type].length > 0);

  async function apply(): Promise<void> {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      // One PATCH for every type the person picked, shaped exactly like the
      // media switch above: `{ updates }` in, `{ changed }` out.
      const written = await apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
        updates: chosen.map((type) => ({
          key: mediaRootKey(type),
          value: picks[type],
          note: "set from /setup libraries",
        })),
      });
      setResult(
        written.changed.length === 0
          ? "Those roots already held those values."
          : `Changed ${written.changed.join(", ")}.`,
      );
      const roots: Partial<Record<MediaType, string>> = {};
      for (const type of chosen) roots[type] = picks[type];
      onApplied?.(roots);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const choices = answer === null ? [] : choicesOf(answer.libraries);

  return (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
      <div className="toolbar" style={{ justifyContent: "space-between" }}>
        <div className="small muted">
          {saved ? (
            <>
              Saved at <span className="mono">{serviceAddressWire(baseUrl)}</span>. {label} knows
              where your media lives, so pick a library root instead of typing a path.
            </>
          ) : (
            <>
              Connect to {label}: it already knows where your media lives, so read its libraries
              and pick one instead of typing a path.
            </>
          )}
        </div>
        <Button small variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>

      {!saved && (
        <>
          <div className="toolbar" style={{ marginTop: 8 }}>
            <ServiceAddressField
              label="Address"
              ariaLabel={`${label} base URL`}
              schemeLabel={`${label} base URL scheme`}
              portLabel={`${label} base URL port`}
              pathLabel={`${label} base URL path`}
              hint="change it when a reverse proxy sits in front of the server"
              value={baseUrl}
              mode={SERVICE_ADDRESS_URL}
              allowEmpty
              placeholder="192.168.1.50 or jellyfin.lan"
              onChange={setBaseUrl}
            />
            <Field label="API key" hint="used for this read only, never stored or echoed">
              <input
                className="input"
                type="password"
                autoComplete="off"
                ref={apiKeyRef}
                aria-label={`${label} library API key`}
              />
            </Field>
            <Button
              variant="primary"
              onClick={() => void read()}
              disabled={
                busy ||
                baseUrl.kind === ServiceAddressValueKind.Empty ||
                baseUrl.kind === ServiceAddressValueKind.Invalid
              }
            >
              {busy ? "Reading…" : "Read libraries"}
            </Button>
          </div>
          <CredentialPageLink kind={kind} baseUrl={serviceAddressWire(baseUrl)} label={label} />
        </>
      )}

      {saved && busy && <p className="small muted">Reading libraries…</p>}
      {saved && error !== null && (
        <div className="toolbar" style={{ marginTop: 8 }}>
          <Button small onClick={() => void read()}>
            Try again
          </Button>
        </div>
      )}

      <div aria-live="polite">
        {error !== null && <ErrorNote>{error}</ErrorNote>}
        {result !== null && (
          <div className="small" style={{ marginTop: 8, color: "var(--green)" }}>
            {result}
          </div>
        )}
      </div>

      {answer !== null && (
        <div style={{ marginTop: 10 }}>
          <div className="small muted">
            {`${answer.libraries.length} ${answer.libraries.length === 1 ? "library" : "libraries"} on ${label}:`}
          </div>
          <ul style={{ margin: "6px 0 0 18px" }}>
            {answer.libraries.map((library, index) => (
              <li key={library.id ?? `${library.name}:${index}`} className="small">
                <strong>{library.name}</strong>{" "}
                <span className="faint">
                  {library.collectionType.length > 0 ? library.collectionType : "mixed"}
                </span>
                {library.locations.map((path) => (
                  <div key={path} className="mono small">
                    {path}
                  </div>
                ))}
              </li>
            ))}
          </ul>

          {answer.hint !== null && (
            <div className="small muted" style={{ marginTop: 8 }}>
              {answer.hint}
            </div>
          )}

          {choices.length > 0 && (
            <>
              <div className="toolbar" style={{ marginTop: 10 }}>
                {MEDIA_TYPES.map((type) => (
                  <Field
                    key={type}
                    label={`${mediaLabel(type)} library`}
                    hint="leave alone keeps whatever is stored today"
                  >
                    <select
                      className="select"
                      value={picks[type]}
                      aria-label={`${mediaLabel(type)} library`}
                      onChange={(event) => pick(type, event.target.value)}
                    >
                      <option value="">Leave alone</option>
                      {choices.map(({ library, path }) => (
                        <option key={`${library.name}:${path}`} value={path}>
                          {`${library.name} — ${path}`}
                        </option>
                      ))}
                    </select>
                  </Field>
                ))}
              </div>

              <div className="toolbar" style={{ marginTop: 10 }}>
                <Button
                  variant="primary"
                  onClick={() => void apply()}
                  disabled={busy || chosen.length === 0}
                >
                  {busy ? "Saving…" : "Use these paths"}
                </Button>
                <span className="field-hint">
                  Saves{" "}
                  <span className="mono">media.&lt;type&gt;.library_root</span> for each type
                  you chose. Nothing else on this page changes.
                </span>
              </div>
            </>
          )}

          {choices.length === 0 && (
            <div className="small muted" style={{ marginTop: 8 }}>
              None of these libraries carries a folder path, so there is nothing to offer;
              set the root in the Roots card instead.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
