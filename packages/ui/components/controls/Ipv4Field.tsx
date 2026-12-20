"use client";

import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import {
  IPV4_PROBLEM_TEXT,
  Ipv4ModeKind,
  Ipv4Problem,
  Ipv4Prefix,
  Ipv4ValueKind,
  ipv4Draft,
  ipv4PortDraft,
  ipv4ValueFromDraft,
  ipv4ValueOf,
  isCompleteIpv4,
  networkAddressOf,
  type Ipv4Mode,
  type Ipv4Value,
} from "../../lib/ipv4";
import { describedBy, FieldFrame } from "./FieldFrame";

type Shape = typeof Ipv4ValueKind.Address | typeof Ipv4ValueKind.Network;

export interface Ipv4FieldProps {
  readonly label: ReactNode;
  readonly value: Ipv4Value;
  readonly onChange: (value: Ipv4Value) => void;
  readonly mode: Ipv4Mode;
  readonly allowEmpty?: boolean;
  /** Refuse a public address, with the same sentence the scan route uses. */
  readonly requirePrivate?: boolean;
  readonly placeholder?: string;
  readonly hint?: string | null;
  /** A route refusal; it wins over the local parse message. */
  readonly error?: string | null;
  readonly disabled?: boolean;
  /** Styling hooks: the `.field` wrapper and the address input. */
  readonly className?: string | undefined;
  readonly inputClassName?: string | undefined;
}

/**
 * An IPv4 address, or an address plus a prefix chosen from a menu.
 *
 * The one thing this control cannot remove is the address literal itself — that
 * is typed. Everything else is a choice: the mode, the prefix and (in `either`)
 * whether the value is one device or a network. Those are closed sets, so a
 * caller cannot pass a prefix the field's mode does not allow.
 *
 * A pasted or typed `192.168.1.0/24` adopts the prefix when the mode allows it;
 * a dotted mask is refused rather than parsed, because the mask lives in the
 * menu. The draft is never rewritten while a person types: a half-typed literal
 * stays quiet until the address is complete or the field loses focus.
 */
export function Ipv4Field({
  label,
  value,
  onChange,
  mode,
  allowEmpty = false,
  requirePrivate = false,
  placeholder,
  hint = null,
  error = null,
  disabled = false,
  className,
  inputClassName,
}: Ipv4FieldProps) {
  const id = useId();
  const prefixes =
    mode.kind === Ipv4ModeKind.Address || mode.kind === Ipv4ModeKind.HostPort
      ? []
      : mode.prefixes;
  // A menu with one option is a label wearing a form control's clothes. The
  // range is fixed by the mode, so show the one value and do not invite a
  // change that cannot happen.
  const fixedPrefix = prefixes.length === 1 ? (prefixes[0] ?? null) : null;
  const initialShape: Shape =
    value.kind === Ipv4ValueKind.Network
      ? Ipv4ValueKind.Network
      : value.kind === Ipv4ValueKind.Address
        ? Ipv4ValueKind.Address
        : mode.kind === Ipv4ModeKind.Network
          ? Ipv4ValueKind.Network
          : Ipv4ValueKind.Address;
  const [shape, setShape] = useState<Shape>(initialShape);
  const valuePrefix = value.kind === Ipv4ValueKind.Network ? value.prefix : undefined;
  const [prefix, setPrefix] = useState<Ipv4Prefix>(
    valuePrefix ?? prefixes[0] ?? Ipv4Prefix.P24,
  );
  const [portText, setPortText] = useState(() => ipv4PortDraft(value));
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (value.kind === Ipv4ValueKind.Network) {
      setShape(Ipv4ValueKind.Network);
      setPrefix(value.prefix);
    } else if (value.kind === Ipv4ValueKind.Address) {
      setShape(Ipv4ValueKind.Address);
    }
    // A settled host:port is the only value that owns the port draft; an
    // invalid port stays as the person typed it.
    if (value.kind === Ipv4ValueKind.HostPort) setPortText(ipv4PortDraft(value));
  }, [value]);

  const draft = ipv4Draft(value);
  // The value is the truth; the local shape only has to remember what the
  // person chose while the value is empty or invalid. Deriving it means a
  // network arriving from the route renders its prefix menu in the same commit.
  const effectiveShape: Shape =
    value.kind === Ipv4ValueKind.Network
      ? Ipv4ValueKind.Network
      : value.kind === Ipv4ValueKind.Address
        ? Ipv4ValueKind.Address
        : shape;

  function emit(
    text: string,
    nextShape: Shape = effectiveShape,
    nextPrefix: Ipv4Prefix = prefix,
    nextPortText: string = portText,
  ): void {
    onChange(
      ipv4ValueFromDraft(text, {
        mode,
        shape: nextShape,
        prefix: nextPrefix,
        portText: nextPortText,
        ...(requirePrivate ? { requirePrivate: true } : {}),
      }),
    );
  }

  function changeText(text: string): void {
    if (mode.kind === Ipv4ModeKind.HostPort) {
      const pasted = /:(\d+)$/.exec(text);
      if (pasted !== null && pasted[1] !== undefined) {
        setPortText(pasted[1]);
        emit(text);
        return;
      }
      emit(text);
      return;
    }
    if (mode.kind !== Ipv4ModeKind.Address && text.includes("/")) {
      const parsed = ipv4ValueOf(text);
      if (parsed.kind === Ipv4ValueKind.Network && prefixes.includes(parsed.prefix)) {
        setShape(Ipv4ValueKind.Network);
        setPrefix(parsed.prefix);
        onChange(parsed);
        return;
      }
      // Keep a half-typed slash in the network half so the message is about the
      // prefix, not about "a range" in an address field.
      setShape(Ipv4ValueKind.Network);
      emit(text, Ipv4ValueKind.Network, prefix);
      return;
    }
    emit(text);
  }

  function changeShape(nextShape: Shape): void {
    setShape(nextShape);
    emit(draft, nextShape);
  }

  function changePrefix(nextPrefix: Ipv4Prefix): void {
    setPrefix(nextPrefix);
    setShape(Ipv4ValueKind.Network);
    emit(draft, Ipv4ValueKind.Network, nextPrefix);
  }

  function changePort(next: string): void {
    setPortText(next);
    emit(draft, effectiveShape, prefix, next);
  }

  function blur(): void {
    setTouched(true);
    if (value.kind === Ipv4ValueKind.Network) {
      const normalized = networkAddressOf(value.address, value.prefix);
      if (normalized !== null && normalized !== value.address) {
        onChange({ ...value, address: normalized });
      }
    }
  }

  const suggested =
    effectiveShape === Ipv4ValueKind.Address &&
    value.kind === Ipv4ValueKind.Address &&
    prefixes.length > 0
      ? (() => {
          const first = prefixes[0];
          if (first === undefined) return null;
          const network = networkAddressOf(value.address, first);
          return network === null ? null : `${network}/${first}`;
        })()
      : null;

  function useWholeNetwork(): void {
    const first = prefixes[0];
    if (suggested === null || first === undefined) return;
    const network = suggested.slice(0, suggested.indexOf("/"));
    setShape(Ipv4ValueKind.Network);
    setPrefix(first);
    onChange({ kind: Ipv4ValueKind.Network, address: network, prefix: first });
  }

  const shownDraft = value.kind === Ipv4ValueKind.Invalid ? value.text : draft;
  const addressPart = shownDraft.split("/")[0] ?? "";
  const localError =
    value.kind === Ipv4ValueKind.Invalid
      ? touched || isCompleteIpv4(addressPart)
        ? value.detail
        : null
      : value.kind === Ipv4ValueKind.Empty && !allowEmpty
        ? IPV4_PROBLEM_TEXT[Ipv4Problem.Required]
        : null;
  const shownError = error ?? localError;
  const showShape = mode.kind === Ipv4ModeKind.Either;
  const showPrefix = effectiveShape === Ipv4ValueKind.Network && prefixes.length > 0;
  const showPort = mode.kind === Ipv4ModeKind.HostPort;

  return (
    <FieldFrame
      id={id}
      label={label}
      hint={hint}
      error={shownError}
      group
      {...(className === undefined ? {} : { className })}
    >
      {showShape && (
        <div className="ipv4-shape" role="group" aria-label="What to check">
          <button
            type="button"
            className={`button small ghost${effectiveShape === Ipv4ValueKind.Address ? " ipv4-choice-on" : ""}`}
            aria-pressed={effectiveShape === Ipv4ValueKind.Address}
            disabled={disabled}
            onClick={() => changeShape(Ipv4ValueKind.Address)}
          >
            One device
          </button>
          <button
            type="button"
            className={`button small ghost${effectiveShape === Ipv4ValueKind.Network ? " ipv4-choice-on" : ""}`}
            aria-pressed={effectiveShape === Ipv4ValueKind.Network}
            disabled={disabled}
            onClick={() => changeShape(Ipv4ValueKind.Network)}
          >
            Whole network
          </button>
        </div>
      )}
      <div className="ipv4-row">
        <input
          id={id}
          className={["input", inputClassName]
            .filter((part): part is string => typeof part === "string" && part.length > 0)
            .join(" ")}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={shownDraft}
          placeholder={placeholder}
          disabled={disabled}
          aria-label="Address"
          aria-invalid={shownError !== null || undefined}
          aria-describedby={describedBy(id, hint, shownError)}
          onChange={(event) => changeText(event.target.value)}
          onBlur={blur}
        />
        {showPrefix && fixedPrefix !== null ? (
          <span className="ipv4-prefix ipv4-prefix-fixed" data-ipv4-prefix>
            {`/${fixedPrefix}`}
          </span>
        ) : showPrefix ? (
          <select
            className="select ipv4-prefix"
            aria-label="Prefix"
            value={prefix}
            disabled={disabled}
            onChange={(event) => changePrefix(Number(event.target.value) as Ipv4Prefix)}
          >
            {prefixes.map((choice) => (
              <option key={choice} value={choice}>
                {`/${choice}`}
              </option>
            ))}
          </select>
        ) : null}
        {showPort && (
          <input
            className="input ipv4-port"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            value={portText}
            placeholder="port"
            disabled={disabled}
            aria-label="Port"
            aria-invalid={shownError !== null || undefined}
            onChange={(event) => changePort(event.target.value)}
            onBlur={blur}
          />
        )}
      </div>
      {suggested !== null && (
        <button
          type="button"
          className="button small ghost ipv4-suggestion"
          disabled={disabled}
          onClick={useWholeNetwork}
        >
          {`Use ${suggested}`}
        </button>
      )}
    </FieldFrame>
  );
}
