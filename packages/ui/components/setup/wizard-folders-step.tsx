"use client";

import { mediaLabel } from "../../lib/media-quality";
import { Button, ErrorNote } from "../ui";
import { RootPicker } from "../controls";
import { MediaLabel } from "../media-switcher/MediaSwitcher";
import { NetworkStoragePane } from "./NetworkStoragePane";
import { StorageHints } from "../storage/StorageHints";
import { mediaRootKey } from "./LibraryConnect";
import {
  DOWNLOAD_ROOT,
  LIBRARY_ROOT,
  MEDIA_NAMES,
  storedRoot,
  type FolderPane,
} from "./wizard-model";
import type { SetupWizardState } from "./wizard-state";

export function FoldersStep({ state }: { state: SetupWizardState }) {
  const {
    stage,
    folderTabsId,
    settings,
    media,
    storage,
    inventory,
    scanBusy,
    mediaBusy,
    mediaError,
    toggleMedia,
    enabledTypes,
    panes,
    pane,
    setFolderPane,
    busy,
    sharedLayout,
    chooseLayout,
    roots,
    downloadRoot,
    libraryRoot,
    changeRoot,
    rootValue,
    configuredRoots,
    pickStorage,
    saveRoots,
    message,
    rootWarnings,
    error,
  } = state;

  function paneLabel(target: FolderPane) {
    if (target === "download") return "Downloads";
    if (target === "library") return "Shared folder";
    if (target === "network") return "Network storage";
    return <MediaLabel scope={target} label={MEDIA_NAMES[target]} />;
  }

  return (
    <div hidden={stage !== "folders"} className="setup-folders">
      {settings.error !== null && <ErrorNote>{settings.error}</ErrorNote>}
      {media.error !== null && <ErrorNote>{media.error}</ErrorNote>}

      <div className="setup-media">
        <p className="field-label" id={`${folderTabsId}-media-title`}>What do you collect?</p>
        {media.data === null ? (
          <p role="status">
            {media.loading ? "Loading media types…" : "Media types are unavailable."}
          </p>
        ) : (
          <div
            className="setup-media-grid"
            role="group"
            aria-labelledby={`${folderTabsId}-media-title`}
          >
            {media.data.media.map((row) => (
              <label key={row.mediaType} className="setup-media-choice" data-enabled={row.enabled}>
                <span>
                  <strong>{MEDIA_NAMES[row.mediaType]}</strong>
                  {(row.library > 0 || row.wanted > 0) && (
                    <span className="setup-media-count">{row.library} in library · {row.wanted} wanted</span>
                  )}
                </span>
                <input
                  type="checkbox"
                  checked={row.enabled}
                  disabled={mediaBusy !== null || media.loading}
                  aria-label={`${mediaLabel(row.mediaType)} enabled`}
                  onChange={(event) => void toggleMedia(row.mediaType, event.target.checked)}
                />
              </label>
            ))}
          </div>
        )}
        {media.data !== null && enabledTypes.length === 0 && (
          <p className="setup-hint">
            Only downloads will be managed. Turn a type back on in Settings → Music / Movies / TV → Library & quality.
          </p>
        )}
        <p className="setup-hint">
          Changes are saved as you make them. Turning a type off hides it without deleting
          anything.
        </p>
        {mediaError !== null && <ErrorNote>{mediaError}</ErrorNote>}
      </div>

      <div role="tablist" aria-label="Folder destinations" className="tabs"
        onKeyDown={(event) => {
          if (busy) return;
          const index = panes.indexOf(pane);
          const next =
            event.key === "ArrowRight" ? (index + 1) % panes.length :
            event.key === "ArrowLeft" ? (index - 1 + panes.length) % panes.length :
            event.key === "Home" ? 0 :
            event.key === "End" ? panes.length - 1 : null;
          if (next === null) return;
          const target = panes[next];
          if (target === undefined) return;
          event.preventDefault();
          setFolderPane(target);
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}
      >
        {panes.map((target) => (
          <button
            key={target}
            type="button"
            role="tab"
            id={`${folderTabsId}-${target}`}
            aria-controls={`${folderTabsId}-panel`}
            aria-selected={pane === target}
            tabIndex={pane === target ? 0 : -1}
            className={`tab${pane === target ? " active" : ""}`}
            disabled={busy}
            onClick={() => setFolderPane(target)}
          >
            {paneLabel(target)}
          </button>
        ))}
      </div>

      {pane !== "network" && (
        <label className="row small muted" style={{ gap: 6, marginTop: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={sharedLayout}
            disabled={busy}
            onChange={(event) => chooseLayout(event.target.checked ? "shared" : "separate")}
          />
          Use one folder for all media
        </label>
      )}

      <div role="tabpanel" id={`${folderTabsId}-panel`} aria-labelledby={`${folderTabsId}-${pane}`} style={{ marginTop: 12 }}>
        {pane === "network" && <NetworkStoragePane storage={storage} inventory={inventory} scanning={scanBusy} />}

        {pane === "download" && (
          <RootPicker
            label="Download folder"
            keyName={DOWNLOAD_ROOT}
            hint="Where finished downloads land, as this server sees them."
            value={downloadRoot}
            savedValue={storedRoot(settings.data, DOWNLOAD_ROOT)}
            candidates={roots.data?.roots ?? null}
            disabled={busy}
            onChange={(value) => changeRoot(DOWNLOAD_ROOT, value)}
          />
        )}

        {pane === "library" && (
          <RootPicker
            label="Library folder"
            keyName={LIBRARY_ROOT}
            hint="One folder for every media type. A per-type folder is offered when you turn the box above off."
            value={libraryRoot}
            savedValue={storedRoot(settings.data, LIBRARY_ROOT)}
            candidates={roots.data?.roots ?? null}
            disabled={busy}
            onChange={(value) => changeRoot(LIBRARY_ROOT, value)}
          />
        )}

        {pane !== "download" && pane !== "library" && pane !== "network" && (
          <div className="stack" style={{ gap: 8 }}>
            <RootPicker
              key={pane}
              label={`${MEDIA_NAMES[pane]} folder`}
              keyName={mediaRootKey(pane)}
              hint={`Where ${MEDIA_NAMES[pane].toLowerCase()} files are placed.`}
              value={rootValue(mediaRootKey(pane))}
              savedValue={storedRoot(settings.data, mediaRootKey(pane))}
              candidates={roots.data?.roots ?? null}
              disabled={busy}
              onChange={(value) => changeRoot(mediaRootKey(pane), value)}
            />
            {rootValue(mediaRootKey(pane)).trim() !== "" && libraryRoot.trim() !== "" && (
              <Button
                small
                variant="ghost"
                disabled={busy}
                onClick={() => changeRoot(mediaRootKey(pane), "")}
              >
                Use the shared folder instead
              </Button>
            )}
          </div>
        )}

        {pane !== "library" && pane !== "network" && (
          <StorageHints
            purpose={pane}
            configured={configuredRoots()}
            onPick={pickStorage}
            disabled={busy}
            compact
          />
        )}
      </div>

      {pane !== "network" && (
        <>
          <p className="setup-hint">
            Use full paths as seen by Freebootarr. If you run it in Docker, choose mounted
            folders so your files outlive the container.
          </p>

          <Button
            variant="primary"
            onClick={() => void saveRoots()}
            disabled={busy || settings.data === null || settings.loading}
          >
            {busy ? "Saving…" : "Save folders"}
          </Button>
          {message !== null && <p className="setup-success" role="status">{message}</p>}
          <div className="setup-root-warnings" role="status" aria-label="Folder warnings">
            {rootWarnings.map(({ key, path, reason }) => (
              <p key={key}><strong>{path}:</strong> {reason}</p>
            ))}
          </div>
          {error !== null && <ErrorNote>{error}</ErrorNote>}
        </>
      )}
    </div>
  );
}
