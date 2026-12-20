"use client";

/**
 * What protects the stored credentials, and the three operations an operator
 * may need: prove every value opens, seal rows written before encryption at
 * rest, and replace the key.
 *
 * The key value has no field on any route. A fingerprint answers "is this the
 * same key as my backup?" without being usable, so this card renders only what
 * the server reports. Rotation is a two-step write: a dry run says how many
 * rows would be re-sealed, and the real call needs the word typed. A key that
 * comes from the environment cannot be rotated from inside the process; the
 * server says so, and adoption is the way out — with the variable still winning
 * until it is removed and the process restarts.
 */

import { useId, useState } from "react";
import type { ReactNode } from "react";
import { apiJson, errorText } from "../../lib/api";
import { invalidateApi, useApi } from "../../lib/useApi";
import type {
  EncryptionAdopt,
  EncryptionRotate,
  EncryptionRowView,
  EncryptionStatus,
  EncryptionVerify,
} from "../../lib/types";
import { Badge, Button, Card, ErrorNote, KeyValue, formatDate } from "../ui";

const STATUS_PATH = "/api/security/encryption";
const VERIFY_PATH = `${STATUS_PATH}/verify`;
const SEAL_PATH = `${STATUS_PATH}/seal`;
const ROTATE_PATH = `${STATUS_PATH}/rotate`;
const ADOPT_PATH = `${STATUS_PATH}/adopt`;

const SOURCE_LABELS: Record<EncryptionStatus["key"]["source"], string> = {
  file: "Key file",
  environment: "Environment variable",
  memory: "Memory (test)",
};

const SOURCE_TONES: Record<EncryptionStatus["key"]["source"], string> = {
  file: "ready",
  environment: "partial",
  memory: "neutral",
};

const ENV_VARIABLE = "FREEBOOTARR_PROVIDER_KEY";

function fingerprintCell(fingerprint: string): ReactNode {
  return (
    <span className="mono" title="Public fingerprint; this is not the key">
      {fingerprint}
    </span>
  );
}

/** One row the server could not read, or has not sealed. Never a value. */
function RowList({ title, rows }: { title: string; rows: readonly EncryptionRowView[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="stack" style={{ gap: 4 }}>
      <span className="field-label">{title}</span>
      <ul className="stack" style={{ gap: 2, margin: 0, paddingInlineStart: 18 }}>
        {rows.map((row, index) => (
          <li key={`${row.scope}:${row.id}:${index}`} className="small">
            <span className="mono">
              {row.scope}:{row.id}
            </span>{" "}
            — {row.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

function counts(coverage: EncryptionStatus["coverage"]): string {
  return `${coverage.sealed} secrets encrypted · ${coverage.plaintext} plaintext · ${coverage.unreadable} unreadable`;
}

export function EncryptionCard({ id }: { id?: string }) {
  const status = useApi<EncryptionStatus>(STATUS_PATH);
  const idPrefix = useId();

  const [verify, setVerify] = useState<EncryptionVerify | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const [sealing, setSealing] = useState(false);
  const [sealMessage, setSealMessage] = useState<string | null>(null);
  const [sealError, setSealError] = useState<string | null>(null);

  const [plan, setPlan] = useState<EncryptionRotate | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [rotation, setRotation] = useState<EncryptionRotate | null>(null);
  const [rotating, setRotating] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);

  const [adopted, setAdopted] = useState<EncryptionAdopt | null>(null);
  const [adopting, setAdopting] = useState(false);
  const [adoptError, setAdoptError] = useState<string | null>(null);

  async function verifyNow(): Promise<void> {
    if (verifying) return;
    setVerifying(true);
    setVerifyError(null);
    try {
      setVerify(await apiJson<EncryptionVerify>(VERIFY_PATH, "POST", {}));
    } catch (failure) {
      setVerify(null);
      setVerifyError(errorText(failure));
    } finally {
      setVerifying(false);
    }
  }

  async function sealPlaintext(): Promise<void> {
    if (sealing) return;
    setSealing(true);
    setSealError(null);
    setSealMessage(null);
    try {
      const result = await apiJson<{ sealed: string[] }>(SEAL_PATH, "POST", {});
      setSealMessage(
        result.sealed.length === 0
          ? "No plaintext rows were left to seal."
          : `Sealed ${result.sealed.length} plaintext setting${result.sealed.length === 1 ? "" : "s"}.`,
      );
      // The counts on this card are the server's; a stale verify result would
      // claim rows are plaintext that no longer are.
      setVerify(null);
      invalidateApi(STATUS_PATH);
    } catch (failure) {
      setSealError(errorText(failure));
    } finally {
      setSealing(false);
    }
  }

  async function planRotation(): Promise<void> {
    if (rotating) return;
    setRotating(true);
    setRotateError(null);
    setRotation(null);
    try {
      setPlan(await apiJson<EncryptionRotate>(ROTATE_PATH, "POST", { dryRun: true }));
      setConfirmation("");
    } catch (failure) {
      setPlan(null);
      setRotateError(errorText(failure));
    } finally {
      setRotating(false);
    }
  }

  async function rotateNow(): Promise<void> {
    if (rotating || confirmation.trim() !== "rotate") return;
    setRotating(true);
    setRotateError(null);
    try {
      const result = await apiJson<EncryptionRotate>(ROTATE_PATH, "POST", {});
      setRotation(result);
      setPlan(null);
      setConfirmation("");
      setVerify(null);
      invalidateApi(STATUS_PATH);
    } catch (failure) {
      setRotateError(errorText(failure));
    } finally {
      setRotating(false);
    }
  }

  async function adoptKey(): Promise<void> {
    if (adopting) return;
    setAdopting(true);
    setAdoptError(null);
    setAdopted(null);
    try {
      setAdopted(await apiJson<EncryptionAdopt>(ADOPT_PATH, "POST", {}));
      invalidateApi(STATUS_PATH);
    } catch (failure) {
      setAdoptError(errorText(failure));
    } finally {
      setAdopting(false);
    }
  }

  const snapshot = status.data;
  const key = snapshot?.key ?? null;
  const fromEnvironment = key?.source === "environment";
  const rotationReason =
    snapshot?.rotation?.reason ??
    (fromEnvironment
      ? `the key is supplied by ${ENV_VARIABLE}; rotate it where that secret is managed, or adopt it into a key file first`
      : null);

  const keyRows: [string, ReactNode][] =
    key === null
      ? []
      : [
          ["Fingerprint", fingerprintCell(key.fingerprint)],
          ["Source", SOURCE_LABELS[key.source]],
          ...(key.keyFile === null
            ? []
            : ([[
                "Key file",
                <span className="mono">{key.keyFile}</span>,
              ]] as [string, ReactNode][])),
          ["Created", formatDate(key.createdAt)],
          ["Archived keys", String(key.archivedKeys)],
        ];

  return (
    <Card
      id={id ?? "encryption"}
      title="Encryption at rest"
      subtitle="Stored credentials share one key; the fingerprint identifies it without exposing it."
    >
      <div className="stack" style={{ gap: 18 }}>
        {status.error !== null && <ErrorNote>{status.error}</ErrorNote>}
        {snapshot === null && (
          <p className="setup-hint" role="status" style={{ margin: 0 }}>
            {status.loading ? "Reading the encryption status…" : "The encryption status is unavailable."}
          </p>
        )}

        {snapshot !== null && key !== null && (
          <>
            <div className="stack" style={{ gap: 8 }} data-block="key">
              <div className="row between">
                <h3 className="card-title" style={{ fontSize: 14 }}>
                  Key
                </h3>
                <Badge tone={SOURCE_TONES[key.source]}>{SOURCE_LABELS[key.source]}</Badge>
              </div>
              <KeyValue items={keyRows} />
              <p className="setup-hint" style={{ margin: 0 }}>
                Protects a copied database, dump or backup. It does not protect root, the process
                memory, or anyone who can read the whole state directory.
              </p>
            </div>

            <div className="stack" style={{ gap: 8 }} data-block="coverage">
              <h3 className="card-title" style={{ fontSize: 14 }}>
                Coverage
              </h3>
              <p className="small" style={{ margin: 0 }} data-coverage>
                {counts(snapshot.coverage)}
              </p>
              <span className="field-hint">
                Verification decrypts every sealed row and names each one the current key cannot
                open.
              </span>
              <div className="row">
                <Button small disabled={verifying} onClick={() => void verifyNow()}>
                  {verifying ? "Verifying…" : "Verify now"}
                </Button>
                {snapshot.coverage.plaintext > 0 && (
                  <Button small disabled={sealing} onClick={() => void sealPlaintext()}>
                    {sealing ? "Sealing…" : "Seal plaintext rows"}
                  </Button>
                )}
              </div>
              {sealMessage !== null && (
                <p className="setup-success" role="status">
                  {sealMessage}
                </p>
              )}
              {sealError !== null && <ErrorNote>{sealError}</ErrorNote>}
              {verifyError !== null && <ErrorNote>{verifyError}</ErrorNote>}
              {verify !== null && (
                <div className="stack" style={{ gap: 6 }} data-verify>
                  <span className="small muted">
                    Checked {formatDate(verify.checkedAt)} · {counts(verify.coverage)}
                  </span>
                  <RowList title="Unreadable" rows={verify.unreadable} />
                  <RowList title="Plaintext" rows={verify.plaintext} />
                  {verify.unreadable.length === 0 && verify.plaintext.length === 0 && (
                    <span className="small">Every stored secret opens with the current key.</span>
                  )}
                </div>
              )}
              <RowList title="Unreadable since start" rows={snapshot.trouble} />
            </div>

            <div className="stack" style={{ gap: 8 }} data-block="rotation">
              <h3 className="card-title" style={{ fontSize: 14 }}>
                Rotation
              </h3>
              <span className="field-hint">
                Rotation writes a fresh key and re-seals every row; a key no row still needs is
                retired, so keep the old key if you may restore an older backup.
              </span>
              <div className="row">
                <Button
                  small
                  variant="danger"
                  disabled={fromEnvironment || rotating}
                  title={rotationReason ?? undefined}
                  onClick={() => void planRotation()}
                >
                  {rotating && plan === null ? "Reading the plan…" : "Rotate key"}
                </Button>
              </div>
              {fromEnvironment && rotationReason !== null && (
                <p className="setup-hint" style={{ margin: 0 }} data-rotation-refusal>
                  Rotation is unavailable here: {rotationReason}.
                </p>
              )}
              {rotateError !== null && <ErrorNote>{rotateError}</ErrorNote>}

              {plan !== null && (
                <div className="stack" style={{ gap: 8 }} data-rotate-confirm>
                  <span className="small">
                    This would re-seal {plan.rewrapped.provider} provider secret
                    {plan.rewrapped.provider === 1 ? "" : "s"}
                    {plan.rewrapped.integration
                      ? `, ${plan.rewrapped.integration} integration secret${plan.rewrapped.integration === 1 ? "" : "s"}`
                      : null} and {plan.rewrapped.setting} setting
                    secret{plan.rewrapped.setting === 1 ? "" : "s"}.
                    {plan.rewrapped.intent ? ` Send links to re-seal: ${plan.rewrapped.intent}.` : null}
                  </span>
                  <label className="field-label" htmlFor={`${idPrefix}-confirm`}>
                    Type rotate to confirm
                  </label>
                  <input
                    id={`${idPrefix}-confirm`}
                    className="input"
                    type="text"
                    value={confirmation}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={rotating}
                    onChange={(event) => setConfirmation(event.target.value)}
                  />
                  <div className="row">
                    <Button
                      small
                      variant="danger"
                      disabled={rotating || confirmation.trim() !== "rotate"}
                      onClick={() => void rotateNow()}
                    >
                      {rotating ? "Rotating…" : "Rotate key now"}
                    </Button>
                    <Button
                      small
                      variant="ghost"
                      disabled={rotating}
                      onClick={() => {
                        setPlan(null);
                        setConfirmation("");
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {rotation !== null && (
                <div className="stack" style={{ gap: 6 }} data-rotate-result>
                  <span className="small muted">
                    Re-sealed {rotation.rewrapped.provider} provider
                    {rotation.rewrapped.integration
                      ? `, ${rotation.rewrapped.integration} integration`
                      : null} and {rotation.rewrapped.setting}{" "}
                    setting secret{rotation.rewrapped.setting === 1 ? "" : "s"}.
                    {rotation.rewrapped.intent ? ` Send links re-sealed: ${rotation.rewrapped.intent}.` : null}
                  </span>
                  <KeyValue
                    items={[
                      ["Previous fingerprint", fingerprintCell(rotation.previousFingerprint)],
                      ["Current fingerprint", fingerprintCell(rotation.fingerprint)],
                      [
                        "Retired keys",
                        rotation.retiredKeys.length === 0
                          ? "none"
                          : rotation.retiredKeys.join(", "),
                      ],
                    ]}
                  />
                  <RowList title="Still unreadable" rows={rotation.unreadable} />
                </div>
              )}

              {fromEnvironment && (
                <div className="stack" style={{ gap: 6 }} data-adopt>
                  <span className="field-hint">
                    Adoption writes the environment key into the state directory, so a later start
                    can use a key file.
                  </span>
                  <div className="row">
                    <Button small disabled={adopting} onClick={() => void adoptKey()}>
                      {adopting ? "Adopting…" : "Adopt into a key file"}
                    </Button>
                  </div>
                  {adopted !== null && (
                    <p className="setup-success" role="status">
                      Wrote {adopted.keyFile} with fingerprint{" "}
                      <span className="mono">{adopted.fingerprint}</span>.{" "}
                      {adopted.variableStillWins
                        ? `${ENV_VARIABLE} still wins until it is removed and the process restarts.`
                        : "The key file is now the key in use."}
                    </p>
                  )}
                  {adoptError !== null && <ErrorNote>{adoptError}</ErrorNote>}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
