"use client";

import { serviceKeyPageUrl, serviceName } from "../../lib/services";

/**
 * Where to create the credential a form is asking for.
 *
 * The URL comes from the address in the form, not from the scan alone, so a
 * discovered IP and port stay right while an edited https address or reverse
 * proxy subpath follows too. A product whose key page is not known renders
 * nothing instead of guessing a route.
 */
export function CredentialPageLink({
  kind,
  baseUrl,
  label,
}: {
  kind: string;
  baseUrl: string;
  /** The product name the caller already resolved, when it has one. */
  label?: string | undefined;
}) {
  const url = serviceKeyPageUrl(kind, baseUrl);
  if (url === null) return null;
  const name = label ?? serviceName(kind);
  return (
    <p className="small muted" style={{ margin: "8px 0 0" }}>
      Create an API key in {name}:{" "}
      <a className="mono" href={url} target="_blank" rel="noreferrer noopener">
        {url}
      </a>
    </p>
  );
}
