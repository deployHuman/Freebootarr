"use client";

/**
 * "Where it goes": the mount bundle for one saved device.
 *
 * The panel asks the questions the generator cannot answer for itself — which
 * share, where Docker runs, how the share reaches the container — then shows
 * what the plan wrote and nothing else. It writes no setting and stores no plan:
 * a bundle is a draft the person copies to the machine that mounts the share.
 *
 * There is no password field on purpose. The generated files name the username
 * and point at a credentials file on the host, so the secret is put there by
 * hand and never travels through this page.
 */

import { useState, type ReactNode } from "react";
import { ApiError, api, errorText } from "../../lib/api";
import { asRecord } from "../../lib/values";
import type {
  MountPlanRefusalView,
  StorageDeviceView,
  StorageMountAuth,
  StorageMountEnvironment,
  StorageMountPlanResponse,
  StorageMountStyle,
  StorageShareView,
} from "../../lib/types";
import { GeneratedFile } from "../storage/GeneratedFile";
import { StorageAccessPanel } from "../storage/StorageAccessPanel";
import { Button, ErrorNote, Field } from "../ui";

const ENVIRONMENTS: readonly {
  readonly value: StorageMountEnvironment;
  readonly label: string;
  readonly note?: string;
}[] = [
  { value: "linux", label: "Plain Linux" },
  { value: "proxmox-vm", label: "Proxmox VM" },
  {
    value: "proxmox-lxc",
    label: "Proxmox LXC",
    note: "The Proxmox host mounts the share and the container binds it, so the steps run in two places.",
  },
  { value: "nas-host", label: "NAS as the Docker host" },
  {
    value: "docker-desktop",
    label: "Docker Desktop",
    note: "Docker Desktop mounts shares through its own settings; there is no fstab on this platform.",
  },
  { value: "windows", label: "Windows" },
];

const OFFERED: Readonly<Record<StorageMountEnvironment, readonly StorageMountStyle[]>> = {
  linux: ["host-mount", "compose-volume", "docker-run"],
  "proxmox-vm": ["host-mount", "compose-volume", "docker-run"],
  "proxmox-lxc": ["lxc-bind"],
  "nas-host": ["host-mount"],
  "docker-desktop": ["compose-volume"],
  windows: ["compose-volume", "docker-run"],
};

const STYLE_LABELS: Readonly<Record<StorageMountStyle, string>> = {
  "compose-volume": "Compose volume — the daemon mounts the share",
  "host-mount": "Mount on the host, then bind into Freebootarr",
  "docker-run": "docker run volume",
  "lxc-bind": "Proxmox container bind",
};

const AUTH_LABELS: Readonly<Record<StorageMountAuth, string>> = {
  guest: "Guest — no password",
  account: "SMB account",
  nfs: "NFS export — no credential",
};

/**
 * The server's `/media/<share>` fallback: the last path segment, lowercased with
 * every run of non-alphanumerics turned into one hyphen. Nothing here invents a
 * purpose; a share called `Filmer` becomes `/media/filmer` and stays wrong for
 * everyone to see rather than being guessed into `/media/movie`.
 */
export function shareSlug(name: string): string {
  const leaf = name.split(/[\\/]/).filter((part) => part.length > 0).pop() ?? name;
  const slug = leaf
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "media";
}

type MountProtocol = "smb" | "nfs";
type MountMode = "ro" | "rw";

function shareChoice(share: Pick<StorageShareView, "protocol" | "name">): string {
  return `${share.protocol}:${share.name}`;
}

function isRefusal(value: unknown): value is MountPlanRefusalView {
  const record = asRecord(value);
  return record !== null && typeof record.field === "string" && typeof record.reason === "string";
}

/**
 * A refusal is a 400 whose body is the refusals themselves, not the generic
 * error envelope, so it is read from the ApiError rather than from its message.
 */
export function refusalsOf(failure: unknown): readonly MountPlanRefusalView[] {
  if (!(failure instanceof ApiError)) return [];
  const body = failure.body;
  if (typeof body !== "object" || body === null || !("refusals" in body)) return [];
  const refusals = (body as { refusals?: unknown }).refusals;
  return Array.isArray(refusals) ? refusals.filter(isRefusal) : [];
}

export interface MountPlanPanelProps {
  /** A saved device: the plan route is addressed by its id. */
  device: StorageDeviceView;
  initialShare?: StorageShareView;
  onClose: () => void;
  onRecheck?: () => void;
}

function PanelFrame({
  device,
  onClose,
  children,
}: {
  device: StorageDeviceView;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="mount-guide stack">
      <div className="mount-guide-heading">
        <div>
          <h4>Mount guide</h4>
          <p className="small muted">Prepare files for {device.name ?? device.host}. Nothing is applied automatically.</p>
        </div>
        <Button small variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {children}
    </div>
  );
}

export function MountPlanPanel({ device, initialShare, onClose, onRecheck }: MountPlanPanelProps) {
  const shares = device.shares.filter((share) => share.protocol !== "webdav");
  const first = initialShare ?? shares.find((share) => share.protocol === "smb") ?? shares[0];
  const [selected, setSelected] = useState(first === undefined ? "" : shareChoice(first));
  const [manualProtocol, setManualProtocol] = useState<MountProtocol>("smb");
  const [manualName, setManualName] = useState("");
  const [environment, setEnvironment] = useState<StorageMountEnvironment>("linux");
  const [styleChoice, setStyleChoice] = useState<StorageMountStyle>("host-mount");
  const [existing, setExisting] = useState(false);
  const [modeChoice, setModeChoice] = useState<MountMode>("rw");
  const [containerPath, setContainerPath] = useState("");
  const [hostPath, setHostPath] = useState("");
  const [existingPath, setExistingPath] = useState("");
  const [uid, setUid] = useState("");
  const [gid, setGid] = useState("");
  const [smbAuth, setSmbAuth] = useState<"account" | "guest">("account");
  const [username, setUsername] = useState("");
  const [domain, setDomain] = useState("");
  const [lxcId, setLxcId] = useState("");
  const [lxcUnprivileged, setLxcUnprivileged] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusals, setRefusals] = useState<readonly MountPlanRefusalView[]>([]);
  // Keep the submitted options so edits cannot leave mismatched files on screen.
  const [result, setResult] = useState<{
    plan: StorageMountPlanResponse["plan"];
    query: string;
  } | null>(null);
  const [checkedPlan, setCheckedPlan] = useState<string | null>(null);
  const share = shares.find((entry) => shareChoice(entry) === selected);
  const manual = share === undefined;
  const name = share?.name ?? manualName.trim();
  const protocol = share?.protocol ?? manualProtocol;
  const mode = share?.readOnly === true ? "ro" : modeChoice;
  const hostManagesMount = environment === "nas-host" || environment === "docker-desktop";
  const bindExisting = hostManagesMount || existing;
  const auth: StorageMountAuth = protocol === "nfs" ? "nfs" : bindExisting ? "guest" : smbAuth;
  const offered = OFFERED[environment].filter((candidate) =>
    (!bindExisting && auth !== "account") ||
    candidate === "host-mount" || candidate === "lxc-bind" || environment === "docker-desktop",
  );
  const style = offered.includes(styleChoice) ? styleChoice : offered[0];
  const needsHostPath = style === "host-mount" || style === "lxc-bind" || hostManagesMount;
  const slug = shareSlug(name);
  const target = containerPath || `/media/${slug}`;
  const hostFolder = bindExisting ? existingPath : hostPath || `/mnt/${device.host}/${slug}`;
  const canGenerate = style !== undefined && name !== "" &&
    (!bindExisting || hostFolder.trim() !== "") &&
    (auth !== "account" || username.trim() !== "") &&
    (style !== "lxc-bind" || lxcId.trim() !== "");

  function planUrl(): string {
    const params = new URLSearchParams();
    params.set("share", name);
    params.set("protocol", protocol);
    if (manual) params.set("manual", "1");
    params.set("environment", environment);
    if (style !== undefined) params.set("style", style);
    params.set("mode", mode);
    params.set("containerPath", target.trim());
    if (needsHostPath) params.set("hostPath", hostFolder.trim());
    if (bindExisting) params.set("existing", "1");
    if (!bindExisting && uid.length > 0) params.set("uid", uid);
    if (!bindExisting && gid.length > 0) params.set("gid", gid);
    if (style === "lxc-bind") {
      params.set("lxcId", lxcId.trim());
      params.set("lxcUnprivileged", lxcUnprivileged ? "1" : "0");
    }
    params.set("auth", auth);
    if (auth === "account") {
      if (username.trim().length > 0) params.set("username", username.trim());
      if (domain.trim().length > 0) params.set("domain", domain.trim());
    }
    return `/api/storage/${encodeURIComponent(device.id)}/mount-plan?${params.toString()}`;
  }

  async function generate(): Promise<void> {
    const asked = planUrl();
    setBusy(true);
    setError(null);
    setRefusals([]);
    setResult(null);
    setCheckedPlan(null);
    try {
      const answer = await api<StorageMountPlanResponse>(asked);
      setResult({ plan: answer.plan, query: asked });
    } catch (failure) {
      const refused = refusalsOf(failure);
      if (refused.length > 0) setRefusals(refused);
      else setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const environmentNote = ENVIRONMENTS.find((entry) => entry.value === environment)?.note;
  const current = result?.query === planUrl() ? result : null;

  return (
    <PanelFrame device={device} onClose={onClose}>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (canGenerate && !busy) void generate();
      }}>
      <h4>1. Choose the share and access</h4>
      <div className="mount-guide-fields">
        {shares.length > 0 && <Field label="Share">
          <select
            className="input"
            value={share === undefined ? "" : selected}
            disabled={busy}
            onChange={(event) => {
              setSelected(event.target.value);
              setContainerPath("");
              setHostPath("");
              setExistingPath("");
            }}
          >
            {shares.map((entry) => (
              <option key={shareChoice(entry)} value={shareChoice(entry)}>
                {entry.name} ({entry.protocol.toUpperCase()}
                {entry.readOnly === true ? ", read-only" : ""})
              </option>
            ))}
            <option value="">Enter a share manually</option>
          </select>
        </Field>}

        {manual && <>
          <Field label="Protocol">
            <select className="select" value={manualProtocol} disabled={busy}
              onChange={(event) => setManualProtocol(event.target.value === "nfs" ? "nfs" : "smb")}>
              <option value="smb">SMB</option>
              <option value="nfs">NFS</option>
            </select>
          </Field>
          <Field label={protocol === "smb" ? "SMB share name" : "NFS export path"}
            hint={protocol === "smb" ? "Enter the name from the NAS, not its network address." : "Enter the full path exported by the NAS."}>
            <input className="input" type="text" required value={manualName} disabled={busy}
              onChange={(event) => setManualName(event.target.value)} />
          </Field>
        </>}

        <Field label="Where Docker runs">
          <select
            className="input"
            value={environment}
            disabled={busy}
            onChange={(event) => setEnvironment(event.target.value as StorageMountEnvironment)}
          >
            {ENVIRONMENTS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Is the share already mounted on the host?"
          hint={hostManagesMount ? "Connect to the share in the host OS or NAS first. Docker will bind that folder." : undefined}>
          <select className="select" value={bindExisting ? "existing" : "new"} disabled={busy || hostManagesMount}
            onChange={(event) => setExisting(event.target.value === "existing")}>
            <option value="new">No, help me mount it</option>
            <option value="existing">Yes, I have a host folder</option>
          </select>
        </Field>
        <Field label="Access in Freebootarr"
          hint={share?.readOnly === true
            ? "The NAS reported this share as read-only. Importing and writing metadata beside media require a writable share."
            : "Choose Read/write when Freebootarr imports downloads or writes metadata and artwork beside media. Choose Read-only to scan an existing library without changing it."}>
          <select className="select" value={mode} disabled={busy || share?.readOnly === true}
            onChange={(event) => setModeChoice(event.target.value === "rw" ? "rw" : "ro")}>
            <option value="rw">Read/write — manage files</option>
            <option value="ro">Read-only — scan and browse</option>
          </select>
        </Field>
      </div>
      {environmentNote !== undefined && (
        <p className="small muted">{environmentNote}</p>
      )}

      {style === "lxc-bind" && (
        <div className="mount-guide-fields">
          <Field label="Proxmox container ID">
            <input className="input" type="text" inputMode="numeric" value={lxcId} disabled={busy}
              onChange={(event) => setLxcId(event.target.value)} />
          </Field>
          <label className="row small">
            <input type="checkbox" checked={lxcUnprivileged} disabled={busy}
              onChange={(event) => setLxcUnprivileged(event.target.checked)} />
            Unprivileged container
          </label>
        </div>
      )}

      <div className="mount-guide-fields">
        {!bindExisting && protocol === "smb" && (
          <Field label="SMB sign-in" hint="Use an account with the access you need on the NAS. A discovered share is not necessarily open to guests.">
            <select className="select" value={auth} disabled={busy}
              onChange={(event) => setSmbAuth(event.target.value === "guest" ? "guest" : "account")}>
              <option value="account">{AUTH_LABELS.account}</option>
              <option value="guest">{AUTH_LABELS.guest}</option>
            </select>
          </Field>
        )}
        {auth === "account" && (
          <Field label="NAS username">
            <input className="input" type="text" required autoComplete="off" spellCheck={false} value={username} disabled={busy}
              onChange={(event) => setUsername(event.target.value)} />
          </Field>
        )}
        {bindExisting && (
          <Field label="Existing host folder" hint="Use the path on the machine that runs the mount, not the NAS export path or the Freebootarr path.">
            <input className="input" type="text" required value={existingPath} disabled={busy}
              placeholder="/mnt/nas/movies" onChange={(event) => setExistingPath(event.target.value)} />
          </Field>
        )}
      </div>
      {auth === "account" && (
        <p className="small muted">The guide puts your username in a template. Enter the password only in the credentials file on the host, never in Freebootarr or Compose.</p>
      )}
      {!bindExisting && protocol === "nfs" && (
        <p className="small muted">NFS uses the export's client and file permissions, not an SMB username.</p>
      )}
      {mode === "rw" && (
        <p className="small muted">Read/write requests a writable mount. The NAS permissions and any existing host mount must also allow writes.</p>
      )}
      {style === undefined && (
        <ErrorNote>Use Docker Desktop to bind a folder on Windows, or select a Linux host to mount with an SMB account.</ErrorNote>
      )}
      <p className="small muted">Path inside Freebootarr: <code>{target}</code></p>

      <details className="mount-guide-options">
        <summary>Advanced paths and permissions</summary>
        <div className="mount-guide-fields">
          {offered.length > 1 && <Field label="Mount style">
            <select className="select" value={style} disabled={busy}
              onChange={(event) => setStyleChoice(event.target.value as StorageMountStyle)}>
              {offered.map((entry) => <option key={entry} value={entry}>{STYLE_LABELS[entry]}</option>)}
            </select>
          </Field>}
          <Field label="Container path">
            <input
              className="input"
              type="text"
              value={containerPath}
              placeholder={target}
              disabled={busy}
              onChange={(event) => setContainerPath(event.target.value)}
            />
          </Field>

          {needsHostPath && !bindExisting && (
            <Field label="Host path" hint="The mount folder on the machine that mounts the share.">
              <input className="input" type="text" value={hostPath} placeholder={hostFolder} disabled={busy}
                onChange={(event) => setHostPath(event.target.value)} />
            </Field>
          )}

          {!bindExisting && <Field label="Container user ID (UID)">
            <input className="input" type="number" min={0} max={65535} value={uid} disabled={busy} placeholder="Freebootarr's user ID"
              onChange={(event) => setUid(event.target.value)} />
          </Field>}
          {!bindExisting && <Field label="Container group ID (GID)">
            <input className="input" type="number" min={0} max={65535} value={gid} disabled={busy} placeholder="Freebootarr's group ID"
              onChange={(event) => setGid(event.target.value)} />
          </Field>}
          {auth === "account" && (
            <Field label="Domain (optional)">
              <input
                className="input"
                type="text"
                value={domain}
                disabled={busy}
                onChange={(event) => setDomain(event.target.value)}
              />
            </Field>
          )}
        </div>
      </details>

      <div className="toolbar">
        <Button type="submit" variant="primary" disabled={busy || !canGenerate}>
          {busy ? "Generating…" : result === null ? "Generate instructions" : "Regenerate instructions"}
        </Button>
        {result !== null && current === null && (
          <p className="small muted" role="status">Options changed. Regenerate to get matching files.</p>
        )}
      </div>
      </form>
      <p className="visually-hidden" role="status">{current === null ? "" : "Mount instructions ready."}</p>

      {error !== null && <ErrorNote>{error}</ErrorNote>}

      {refusals.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <ErrorNote>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {refusals.map((refusal, index) => (
                <li key={`${refusal.field}:${index}`}>
                  <span className="mono">{refusal.field}</span> — {refusal.reason}
                  {refusal.suggestion === undefined ? "" : ` ${refusal.suggestion}`}
                </li>
              ))}
            </ul>
          </ErrorNote>
        </div>
      )}

      {current !== null && (
        <section className="mount-guide-result stack">
          <h4>2. Follow these instructions</h4>
          {current.plan.warnings.length > 0 && (
            <ul className="small muted">
              {current.plan.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          )}
          {current.plan.steps.length > 0 && (
            <ol className="small">
              {current.plan.steps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          )}
          {current.plan.files.length > 0 && (
            <div className="stack">
              <h4>Files</h4>
              {current.plan.files.map((file) => (
                <GeneratedFile key={file.name} file={file} />
              ))}
            </div>
          )}
          {checkedPlan === current.query ? (
            <StorageAccessPanel path={target.trim()} onClose={() => setCheckedPlan(null)}
              {...(onRecheck === undefined ? {} : { onRecheck })} />
          ) : (
            <div className="toolbar">
              <Button small onClick={() => { onRecheck?.(); setCheckedPlan(current.query); }}>Check access after applying</Button>
            </div>
          )}
        </section>
      )}
    </PanelFrame>
  );
}
