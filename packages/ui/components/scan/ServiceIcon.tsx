"use client";

import { useState } from "react";
import { serviceIconSrc, serviceOrigin } from "../../lib/services";

/** `qBittorrent` → `QB`, `Jellyfin` → `JE`, so a missing icon still reads as a service. */
export function initialsOf(label: string): string {
  const words = label.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/);
  const first = words[0] ?? "";
  const second = words[1] ?? "";
  if (second.length > 0) return `${first.charAt(0)}${second.charAt(0)}`.toUpperCase();
  return label.slice(0, 2).toUpperCase();
}

/**
 * The service's icon: the offline copy bundled with this app when we ship one,
 * otherwise the service's own favicon loaded by the browser from the service.
 * Nothing is copied into this app at runtime. A monogram covers a service with no
 * bundled icon and no favicon, a blocked mixed-content image and a failed load.
 */
export function ServiceIcon({
  app,
  host,
  port,
  label,
}: {
  app: string;
  host: string;
  port: number;
  label: string;
}) {
  const [failed, setFailed] = useState(false);
  const bundled = serviceIconSrc(app);
  const fallback = (
    <span className="service-icon service-icon-fallback" aria-hidden="true">
      {initialsOf(label)}
    </span>
  );

  if (bundled !== null) {
    if (failed) return fallback;
    return (
      <img
        className="service-icon"
        src={bundled}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
      />
    );
  }
  if (failed) return fallback;
  return (
    <img
      className="service-icon"
      src={`${serviceOrigin(host, port)}/favicon.ico`}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
