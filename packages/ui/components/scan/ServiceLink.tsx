import { serviceOrigin } from "../../lib/services";

/** The service's own web UI in a new tab; the arrow is the whole visible label. */
export function ServiceLink({ host, port, label }: { host: string; port: number; label: string }) {
  return (
    <a
      className="service-link"
      href={`${serviceOrigin(host, port)}/`}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`Open ${label} at ${host}:${port} in a new tab`}
    >
      ↗
    </a>
  );
}
