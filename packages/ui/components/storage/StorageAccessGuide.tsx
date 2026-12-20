"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { MountPermissionView, StorageMountCheckResponse } from "../../lib/types";
import { MAX_STORAGE_REPORT_CHARS, readStorageHostResult } from "../../lib/storage-report";
import { Button, ErrorNote, Field } from "../ui";
import { CopyText, GeneratedFile } from "./GeneratedFile";
import { MountModeBadge } from "./MountModeBadge";
import styles from "./storage-access.module.css";

const STEPS = ["App access", "Host check", "Fix and verify"];
const DEPLOYMENTS = [
  { value: "git", label: "Dockhand / Git auto-deploy" },
  { value: "compose", label: "Manual Compose" },
  { value: "run", label: "Docker run" },
] as const;
const COMPOSE_FILES = [
  { value: "provided", label: "Freebootarr deploy file", hint: "compose.yaml" },
  { value: "custom", label: "Custom Compose file" },
] as const;

function ChoiceCards<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: string; hint?: string }[];
  value: T | null;
  onChange: (choice: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className={styles.choices}>
      <legend>{label}</legend>
      <div className={styles.cards}>
        {options.map((choice) => (
          <label key={choice.value} className={styles.choice}>
            <input type="radio" name={name} checked={value === choice.value} onChange={() => onChange(choice.value)} />
            <span>{choice.label}{choice.hint !== undefined && <small className="muted">{choice.hint}</small>}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function BindInstructions({ result }: { result: StorageMountCheckResponse }) {
  const [deploy, setDeploy] = useState<(typeof DEPLOYMENTS)[number]["value"] | null>(null);
  const [file, setFile] = useState<(typeof COMPOSE_FILES)[number]["value"] | null>(null);
  const env = result.deployEnv;
  const requiresFileChoice = deploy !== null && deploy !== "run" && env !== undefined;
  const ready = deploy !== null && (!requiresFileChoice || file !== null);
  return (
    <div className="stack">
      <div className={styles.hostContext}>
        <strong>Docker host</strong>
        <span className="muted">Use the host you checked. On Proxmox, that’s the VM or LXC running Docker.</span>
      </div>
      <div className={styles.connector} aria-hidden="true">↓</div>
      <ChoiceCards label="How do you deploy Freebootarr?" options={DEPLOYMENTS} value={deploy} onChange={setDeploy} />
      {requiresFileChoice && (
        <>
          <div className={styles.connector} aria-hidden="true">↓</div>
          <ChoiceCards label="Which Compose file do you use?" options={COMPOSE_FILES} value={file} onChange={setFile} />
        </>
      )}
      {ready && (
        <div className={styles.instructions}>
          <h4>Change the bind, not the NAS mount</h4>
          {file === "provided" && deploy !== "run" && env !== undefined ? (
            <>
              {deploy === "git" ? (
                <>
                  <p>Add this line to the stack’s <strong>Environment Variables</strong> in Dockhand or your deploy tool. Leave the Git checkout unchanged.</p>
                  <pre className="code">{env.content}</pre>
                  <CopyText content={env.content} label="Copy environment settings" />
                </>
              ) : (
                <>
                  <p>Merge this setting into your environment file outside the checkout. Use that file with Compose’s <code>--env-file</code>.</p>
                  <GeneratedFile file={env} downloadLabel="Download storage.env" />
                </>
              )}
              <p className="small muted">Requires the Freebootarr deploy file with library mode variables.</p>
            </>
          ) : deploy === "run" ? (
            <p>For <code>{result.path}</code>, replace <code>:ro</code> with <code>:rw</code> in <code>-v</code>, or remove <code>readonly</code> from its <code>--mount</code> options.</p>
          ) : (
            <p>In the Compose file your deployment uses, change the existing <code>{result.path}</code> bind to <code>:rw</code> or set <code>read_only: false</code>.</p>
          )}
          <p><strong>Recreate Freebootarr</strong> with the new setting, then select <strong>Check again</strong>. A restart alone won’t apply it.</p>
        </div>
      )}
    </div>
  );
}

const PERMISSION_LABELS: Record<MountPermissionView["status"], string> = {
  allowed: "Allowed",
  denied: "Permission denied",
  "read-only": "Read-only filesystem",
  unavailable: "Couldn’t access path",
  "timed-out": "Timed out",
};

function permissionText(value: MountPermissionView): string {
  return value.code === undefined ? PERMISSION_LABELS[value.status] : `${PERMISSION_LABELS[value.status]} (${value.code})`;
}

function Troubleshooting({ result }: { result: StorageMountCheckResponse }) {
  return (
    <details className={styles.troubleshooting}>
      <summary>Troubleshooting details</summary>
      <div className="stack small">
        <p>Freebootarr UID:GID: <code>{result.identity.uid ?? "—"}:{result.identity.gid ?? "—"}</code></p>
        {result.access !== null && <p>Read: {permissionText(result.access.read)} · Write: {permissionText(result.access.write)}</p>}
        <p>Use the Docker host. No Compose file is needed. If the container ID changed or says <code>CONTAINER_NAME</code>, find it with <code>docker ps</code>.</p>
        <p>If you see a Docker socket permission error and already have sudo access, use the sudo copy option. Otherwise ask the host administrator.</p>
        <div className="toolbar">
          <CopyText content={`sudo ${result.command}`} label="Copy host diagnostic with sudo" />
        </div>
        <details>
          <summary>Preview host diagnostic command</summary>
          <pre className="code">{result.command}</pre>
        </details>
        <GeneratedFile file={result.script} downloadLabel="Download host diagnostic script" />
        <p>Run a downloaded script on the Docker host with <code>sh ./{result.script.name} CONTAINER_NAME</code>.</p>
      </div>
    </details>
  );
}

export function StorageAccessGuide({ result }: { result: StorageMountCheckResponse }) {
  const [text, setText] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [imported, setImported] = useState<ReturnType<typeof readStorageHostResult> | null>(null);
  const paste = useRef<HTMLTextAreaElement>(null);
  const next = useRef<HTMLHeadingElement>(null);
  const host = typeof imported === "object" ? imported : null;
  const read = result.access?.read.status;
  const write = result.access?.write.status;
  const passed = write === "allowed" && read === "allowed";
  const needsHost = write === "read-only";
  const step = host === null || host.reason === "unresolved" ? 1 : 2;
  useEffect(() => {
    if (host !== null) next.current?.focus();
    else if (pasteOpen) paste.current?.focus();
  }, [host, pasteOpen]);

  return (
    <>
      {needsHost && (
        <ol className={styles.steps} aria-label="Access check steps">
          {STEPS.map((label, index) => (
            <li key={label} aria-current={index === step ? "step" : undefined}>
              <span aria-hidden="true">{index < step ? "✓" : index + 1}</span>
              <span>{label}{index === 0 && <small className={styles.stepNote}>Checked automatically</small>}</span>
            </li>
          ))}
        </ol>
      )}
      <dl className={styles.layers} aria-label="Storage access by layer">
        {needsHost && <>
          <div><dt>Host mount</dt><dd>{host === null ? "Not checked" : <MountModeBadge mode={host.hostMode} />}</dd></div>
          <div><dt>Docker bind</dt><dd>{host === null ? "Not checked" : <MountModeBadge mode={host.bindMode} />}</dd></div>
        </>}
        <div>
          <dt>Inside Freebootarr</dt>
          <dd><MountModeBadge mode={result.mode} /></dd>
          {result.access !== null && (
            <dd className="small">
              <div>Read: {PERMISSION_LABELS[result.access.read.status]}</div>
              <div>Write: {PERMISSION_LABELS[result.access.write.status]}</div>
            </dd>
          )}
        </div>
      </dl>
      {passed ? (
        <div className={styles.instructions} role="status">
          <h3>Permission check passed</h3>
          <p>Freebootarr has read and write permission. No files were written.</p>
        </div>
      ) : needsHost ? (
        host === null ? (
          <section className="stack">
            <h3>Find out what is read-only</h3>
            <p className="small muted">To manage files here, run the diagnostic on the machine running Docker, then paste its result. Scanning alone doesn’t need write access.</p>
            <div className="toolbar">
              <CopyText content={result.command} label="Copy host diagnostic command" />
              <Button small ariaExpanded={pasteOpen} onClick={() => setPasteOpen((open) => !open)}>I already ran it</Button>
            </div>
            {pasteOpen && (
              <div className="stack">
                <Field label="Paste the diagnostic result" hint="Full output or report JSON. Don’t paste the command or your .env file.">
                  <textarea ref={paste} className="input" rows={3} maxLength={MAX_STORAGE_REPORT_CHARS} value={text} onChange={(event) => {
                    setText(event.target.value);
                    setImported(null);
                  }} />
                </Field>
                <div className="toolbar">
                  <Button small variant="primary" disabled={text.trim() === ""} onClick={() => setImported(readStorageHostResult(text, result))}>Use check result</Button>
                </div>
                {typeof imported === "string" && <ErrorNote>{imported}</ErrorNote>}
              </div>
            )}
          </section>
        ) : (
          <section className="stack">
            <h3 ref={next} tabIndex={-1}>{host.reason === "docker-read-only" ? "Docker is blocking writes." :
              host.reason === "host-read-only" ? "Fix the host mount first." : "The host restriction could not be verified."}</h3>
            {host.reason === "docker-read-only" ? <BindInstructions result={result} /> :
              host.reason === "host-read-only" ? <p>Make the share writable on the Docker host, then run the diagnostic again.</p> :
              <p>Check that you ran the diagnostic on the Docker host and that the share is still mounted there before changing the bind.</p>}
            <div className="toolbar">
              <Button small variant="ghost" onClick={() => { setText(""); setImported(null); setPasteOpen(true); }}>Use another result</Button>
            </div>
          </section>
        )
      ) : (
        <div className={styles.instructions} role="status">
          {result.mode === null ? (
            <><h3>No mount visible at this path</h3><p>Use the mount guide to expose the host folder to Freebootarr, then select Check again. Permissions were not checked.</p></>
          ) : read === "denied" || write === "denied" ? (
            <><h3>Permission denied</h3><p>Check the NAS share permissions and the UID/GID in Troubleshooting details. A read/write mount alone does not grant access.</p></>
          ) : (
            <><h3>Couldn’t check access</h3><p>Check that the NAS and host mount are reachable, then select Check again.</p></>
          )}
        </div>
      )}
      <Troubleshooting result={result} />
    </>
  );
}
