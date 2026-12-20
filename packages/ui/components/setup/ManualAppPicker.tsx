"use client";

import { useState } from "react";
import type {
  DiscoverableApp,
  MediaServerImplementation,
  ProviderImplementation,
} from "../../lib/types";
import {
  SERVICE_ADDRESS_EMPTY,
  SERVICE_ADDRESS_URL,
  serviceAddressWire,
  type ServiceAddressValue,
} from "../../lib/serviceAddress";
import { Button } from "../ui";
import { serviceName } from "../../lib/services";
import { ServiceAddressField } from "../controls";
import { ArrImportPanel } from "./ArrImport";
import {
  PICKER_SECTIONS,
  addBlocker,
  isArrImportKind,
  manualTarget,
  unpickableReason,
  unpickableTitle,
} from "./catalogue";
import type { PendingPanel } from "./addPanels";

/**
 * The fallback when a scan cannot help: the apps this build knows, each asking
 * for the address this server can reach. A pick opens the same panel a scan hit
 * opens, so both paths store through one code path.
 *
 * A recognised app with no adapter is listed so a person can see it was found —
 * but picking it would produce a form that cannot work, so it stays unticked and
 * carries its reason.
 *
 * A picked manager's import panel opens **under its own row**: the panel is the
 * answer to a click at the bottom of a long card, and a panel rendered at the top
 * of the card was scrolled off-screen, which reads as a button that does nothing.
 */
export function ManualAppPicker({
  apps,
  picked,
  onToggle,
  adapters,
  adapterError,
  mediaServers,
  mediaServerError,
  onAdd,
  importing,
  onImport,
  onCloseImport,
  onImportApplied,
}: {
  apps: readonly DiscoverableApp[];
  picked: readonly string[];
  onToggle: (id: string) => void;
  adapters: readonly ProviderImplementation[] | null;
  adapterError: string | null;
  mediaServers: readonly MediaServerImplementation[] | null;
  mediaServerError: string | null;
  onAdd: (panel: PendingPanel) => void;
  /** The manager whose import panel is open, or null when none is. */
  importing: string | null;
  onImport: (app: DiscoverableApp) => void;
  onCloseImport: () => void;
  onImportApplied?: (() => void) | undefined;
}) {
  const [urls, setUrls] = useState<Record<string, ServiceAddressValue>>({});

  const mediaServerOf = (id: string): MediaServerImplementation | null =>
    mediaServers?.find((implementation) => implementation.id === id) ?? null;

  const pickedApps = picked
    .map((id) => apps.find((entry) => entry.id === id))
    .filter((app): app is DiscoverableApp => app !== undefined && app.addable);

  return (
    <div
      className={pickedApps.length === 0 ? "setup-manual-picker" : undefined}
      style={{ marginTop: 10 }}
    >
      <div className="small muted">
        Pick what you run. Each pick asks for the address this server can reach; the panel it
        opens asks for the credential that adapter declares.
      </div>
      {apps.length === 0 ? (
        <div className="small faint" style={{ marginTop: 8 }}>
          Reading the apps this build can recognise…
        </div>
      ) : (
        PICKER_SECTIONS.map((section) => {
          const sectionApps = apps.filter((app) => app.kind === section.kind);
          if (sectionApps.length === 0) return null;
          return (
            <div key={section.kind} style={{ marginTop: 8 }}>
              <div className="small faint">{section.label}</div>
              <div className="toolbar" style={{ marginTop: 4, alignItems: "center" }}>
                {sectionApps.map((app) => {
                  const reasonId = `pick-reason-${app.id}`;
                  const name = serviceName(app.id, app.label);
                  const implementation = mediaServerOf(app.id);
                  return (
                    <span
                      key={app.id}
                      className="setup-app-tip"
                      data-tip={app.addable ? undefined : unpickableReason(app, implementation)}
                    >
                      <label
                        className="button small ghost"
                        style={{
                          display: "flex",
                          gap: 6,
                          ...(app.addable ? {} : { opacity: 0.55, cursor: "not-allowed" }),
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={picked.includes(app.id)}
                          aria-label={name}
                          aria-describedby={app.addable ? undefined : reasonId}
                          disabled={!app.addable}
                          title={app.addable ? undefined : unpickableTitle(app, implementation)}
                          onChange={() => onToggle(app.id)}
                        />
                        {name}
                      </label>
                      {!app.addable && (
                        <span id={reasonId} className="visually-hidden">
                          {unpickableReason(app, implementation)}
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>
              {section.kind === "manager" && (
                <p className="small muted" style={{ marginTop: 6 }}>
                  A site this build knows becomes a direct row; an unknown one stays on the old
                  app&apos;s feed, so stopping that app stops it.
                </p>
              )}
            </div>
          );
        })
      )}

      {pickedApps.map((app) => {
        const name = serviceName(app.id, app.label);
        // A manager's address belongs to its import panel, which is the same
        // panel a scan hit opens: asking for it here and again there would be
        // one value typed in two places, in two different controls.
        if (app.kind === "manager") {
          // The catalogue says this build can import from this manager; if the
          // UI disagrees the row says so instead of offering a dead button.
          if (!isArrImportKind(app.id)) {
            return (
              <div key={app.id} className="toolbar" style={{ marginTop: 8 }}>
                <span className="small faint">{unpickableReason(app, null)}</span>
              </div>
            );
          }
          const open = importing === app.id;
          return (
            <div key={app.id} style={{ marginTop: 8 }}>
              <div className="toolbar">
                <Button small onClick={() => (open ? onCloseImport() : onImport(app))}>
                  {open ? `Hide ${name} import` : `Import from ${name}`}
                </Button>
              </div>
              {open && (
                <ArrImportPanel
                  kind={app.id}
                  label={name}
                  initialAddress=""
                  onClose={onCloseImport}
                  onApplied={onImportApplied}
                />
              )}
            </div>
          );
        }

        const value = urls[app.id] ?? SERVICE_ADDRESS_EMPTY;
        const target = manualTarget(app, serviceAddressWire(value));
        const implementation =
          app.kind === "download-client"
            ? (adapters?.find((entry) => entry.id === app.id) ?? null)
            : null;
        const mediaServer = app.kind === "media-server" ? mediaServerOf(app.id) : null;
        const cannot = addBlocker(app, target, {
          adapters,
          adapterError,
          mediaServers,
          mediaServerError,
        });
        return (
          <div key={app.id} className="toolbar" style={{ marginTop: 8 }}>
            <ServiceAddressField
              label={`${name} address`}
              ariaLabel={`${name} address`}
              schemeLabel={`${name} address scheme`}
              portLabel={`${name} address port`}
              pathLabel={`${name} address path`}
              hint="an address or a local name, as this server can reach it"
              value={value}
              mode={SERVICE_ADDRESS_URL}
              allowEmpty
              onChange={(next) => setUrls((current) => ({ ...current, [app.id]: next }))}
            />
            {app.kind === "download-client" ? (
              <Button
                small
                disabled={cannot !== null}
                onClick={() => {
                  if (target !== null && implementation !== null) {
                    onAdd({ kind: "client", target, implementation });
                  }
                }}
              >
                Add {name}
              </Button>
            ) : mediaServer !== null && mediaServer.available ? (
              <Button
                small
                disabled={target === null}
                onClick={() => {
                  if (target === null) return;
                  onAdd({ kind: "integration", target, implementation: mediaServer });
                }}
              >
                Add {name}
              </Button>
            ) : null}
            {cannot !== null && <span className="small faint">{cannot}</span>}
          </div>
        );
      })}
    </div>
  );
}
