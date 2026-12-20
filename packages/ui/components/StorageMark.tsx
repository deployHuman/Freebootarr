"use client";

/**
 * The mark for a discovered file server: the vendor's own icon where one can be
 * licensed, and a two-letter chip otherwise.
 *
 * Identical in size and shape to `ServiceIcon`, because a NAS and a media server
 * are the same kind of thing on these screens — something the scan found and
 * named. What differs is the fallback: a service falls back to its own favicon
 * (it is on the network, we can ask it), a NAS does not, because `probe` never
 * fetches a page from a storage host and an image request in the browser would.
 */

import { useState } from "react";
import { vendorChipOf, vendorIconSrcOf, vendorLabelOf } from "../lib/storage-view";

export function StorageMark({ vendor }: { vendor: string | undefined }) {
  const [failed, setFailed] = useState(false);
  const bundled = vendorIconSrcOf(vendor);
  const label = vendorLabelOf(vendor) ?? "File server";

  const chip = (
    <span className="service-icon service-icon-fallback" aria-hidden="true">
      {vendorChipOf(vendor)}
    </span>
  );

  if (bundled === null || failed) return chip;
  return (
    <img
      className="service-icon"
      src={bundled}
      alt=""
      loading="lazy"
      title={label}
      onError={() => setFailed(true)}
    />
  );
}
