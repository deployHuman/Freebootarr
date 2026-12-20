"use client";

import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import {
  SERVICE_ADDRESS_PROBLEM_TEXT,
  SERVICE_ADDRESS_URL,
  ServiceAddressModeKind,
  ServiceAddressProblem,
  ServiceAddressValueKind,
  ServiceScheme,
  serviceAddressDraft,
  serviceAddressFromDraft,
  serviceAddressPathDraft,
  serviceAddressPortDraft,
  serviceAddressScheme,
  serviceAddressValueOf,
  serviceAddressWire,
  type ServiceAddressMode,
  type ServiceAddressValue,
} from "../../lib/serviceAddress";
import { isCompleteIpv4 } from "../../lib/ipv4";
import { describedBy, FieldFrame } from "./FieldFrame";

const SCHEMES: readonly ServiceScheme[] = [ServiceScheme.Http, ServiceScheme.Https];

export interface ServiceAddressFieldProps {
  readonly label: ReactNode;
  readonly value: ServiceAddressValue;
  readonly onChange: (value: ServiceAddressValue) => void;
  readonly mode: ServiceAddressMode;
  readonly allowEmpty?: boolean;
  readonly placeholder?: string;
  readonly hint?: string | null;
  /** A route refusal; it wins over the local parse message. */
  readonly error?: string | null;
  readonly disabled?: boolean;
  /** The host input's accessible name; the label names the whole control. */
  readonly ariaLabel?: string;
  readonly schemeLabel?: string;
  readonly portLabel?: string;
  readonly pathLabel?: string;
  /** Styling hooks: the `.field` wrapper and the host input. */
  readonly className?: string | undefined;
  readonly inputClassName?: string | undefined;
}

/**
 * A service address: an IPv4 address or a DNS name, plus a port and — when the
 * mode asks for a full URL — a scheme and a path.
 *
 * The host is typed because a name cannot be a closed set; it is checked as an
 * IPv4 literal or a DNS name, so a partial address like `192.168.1` is refused
 * rather than read as a host called "192.168.1". Everything around it is a
 * choice: the scheme menu, the port box and the path box. Pasting a full URL
 * or `host:port` into the host box fills the boxes it duplicates.
 */
export function ServiceAddressField({
  label,
  value,
  onChange,
  mode,
  allowEmpty = false,
  placeholder,
  hint = null,
  error = null,
  disabled = false,
  ariaLabel = "Address",
  schemeLabel = "Scheme",
  portLabel = "Port",
  pathLabel = "Path",
  className,
  inputClassName,
}: ServiceAddressFieldProps) {
  const id = useId();
  const showScheme = mode.kind === ServiceAddressModeKind.Url;
  const showPath = mode.kind === ServiceAddressModeKind.Url && mode.allowPath;
  const defaultScheme = mode.kind === ServiceAddressModeKind.Url ? mode.scheme : ServiceScheme.Http;
  const [scheme, setScheme] = useState<ServiceScheme>(() =>
    serviceAddressScheme(value, defaultScheme),
  );
  const [portText, setPortText] = useState(() => serviceAddressPortDraft(value));
  const [pathText, setPathText] = useState(() => serviceAddressPathDraft(value));
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (value.kind === ServiceAddressValueKind.Url) {
      setScheme(value.scheme);
      setPortText(serviceAddressPortDraft(value));
      setPathText(value.path);
    } else if (value.kind === ServiceAddressValueKind.HostPort) {
      setPortText(serviceAddressPortDraft(value));
    }
    // An invalid draft owns its own boxes; only a settled value rewrites them.
  }, [value]);

  const draft = serviceAddressDraft(value);

  function emit(
    hostText: string,
    nextScheme: ServiceScheme = scheme,
    nextPortText: string = portText,
    nextPathText: string = pathText,
  ): void {
    onChange(
      serviceAddressFromDraft(hostText, {
        mode,
        scheme: nextScheme,
        portText: nextPortText,
        pathText: nextPathText,
      }),
    );
  }

  function changeHost(text: string): void {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) {
      const parsed = serviceAddressValueOf(text, mode);
      if (parsed.kind === ServiceAddressValueKind.Url) {
        setScheme(parsed.scheme);
        setPortText(serviceAddressPortDraft(parsed));
        setPathText(parsed.path);
      }
      onChange(parsed);
      return;
    }
    const colon = text.lastIndexOf(":");
    if (colon !== -1) {
      const suffix = text.slice(colon + 1);
      if (/^\d+$/.test(suffix)) {
        setPortText(suffix);
        emit(text.slice(0, colon), scheme, suffix, pathText);
        return;
      }
    }
    emit(text);
  }

  function changeScheme(next: ServiceScheme): void {
    setScheme(next);
    emit(draft, next);
  }

  function changePort(next: string): void {
    setPortText(next);
    emit(draft, scheme, next);
  }

  function changePath(next: string): void {
    setPathText(next);
    emit(draft, scheme, portText, next);
  }

  const partialAddress =
    value.kind === ServiceAddressValueKind.Invalid &&
    /^[0-9.]+$/.test(value.text) &&
    !isCompleteIpv4(value.text);
  const localError =
    value.kind === ServiceAddressValueKind.Invalid
      ? touched || (value.problem !== ServiceAddressProblem.Shape && !partialAddress)
        ? value.detail
        : null
      : value.kind === ServiceAddressValueKind.Empty && !allowEmpty
        ? SERVICE_ADDRESS_PROBLEM_TEXT[ServiceAddressProblem.Required]
        : null;
  const shownError = error ?? localError;

  return (
    <FieldFrame
      id={id}
      label={label}
      hint={hint}
      error={shownError}
      {...(className === undefined ? {} : { className })}
    >
      <div className="ipv4-row">
        {showScheme && (
          <select
            className="select ipv4-scheme"
            aria-label={schemeLabel}
            value={scheme}
            disabled={disabled}
            onChange={(event) => changeScheme(event.target.value as ServiceScheme)}
          >
            {SCHEMES.map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </select>
        )}
        <input
          id={id}
          className={["input", inputClassName]
            .filter((part): part is string => typeof part === "string" && part.length > 0)
            .join(" ")}
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={draft}
          placeholder={placeholder ?? "192.168.1.50 or nas.local"}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={shownError !== null || undefined}
          aria-describedby={describedBy(id, hint, shownError)}
          onChange={(event) => changeHost(event.target.value)}
          onBlur={() => setTouched(true)}
        />
        <input
          className="input ipv4-port"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={portText}
          placeholder="port"
          disabled={disabled}
          aria-label={portLabel}
          aria-invalid={shownError !== null || undefined}
          onChange={(event) => changePort(event.target.value)}
          onBlur={() => setTouched(true)}
        />
        {showPath && (
          <input
            className="input service-path"
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={pathText}
            placeholder="/path"
            disabled={disabled}
            aria-label={pathLabel}
            aria-invalid={shownError !== null || undefined}
            onChange={(event) => changePath(event.target.value)}
            onBlur={() => setTouched(true)}
          />
        )}
      </div>
    </FieldFrame>
  );
}

export interface ServiceAddressInputProps {
  readonly label: ReactNode;
  /** The string a form or a setting keeps; the wrapper owns the typed draft. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly mode?: ServiceAddressMode;
  readonly allowEmpty?: boolean;
  readonly placeholder?: string;
  readonly hint?: string | null;
  readonly error?: string | null;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly schemeLabel?: string;
  readonly portLabel?: string;
  readonly pathLabel?: string;
  readonly className?: string | undefined;
  readonly inputClassName?: string | undefined;
}

/**
 * The same control for a form that stores one string.
 *
 * A valid draft writes its wire form; an invalid one writes the raw text, so a
 * stale valid address can never be submitted in place of what is on screen.
 * When the parent replaces the string (a reset, an edit, a new default), the
 * boxes follow it.
 */
export function ServiceAddressInput({
  value: raw,
  onChange: onChangeText,
  mode = SERVICE_ADDRESS_URL,
  ...rest
}: ServiceAddressInputProps) {
  const [value, setValue] = useState<ServiceAddressValue>(() =>
    serviceAddressValueOf(raw, mode),
  );

  useEffect(() => {
    if (value.kind !== ServiceAddressValueKind.Invalid && raw !== serviceAddressWire(value)) {
      setValue(serviceAddressValueOf(raw, mode));
    }
  }, [raw, mode, value]);

  return (
    <ServiceAddressField
      {...rest}
      mode={mode}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChangeText(
          next.kind === ServiceAddressValueKind.Invalid
            ? next.text
            : serviceAddressWire(next),
        );
      }}
    />
  );
}
