import { mountModeLabel } from "../../lib/storage-view";
import type { VisibleStorageMount } from "../../lib/types";
import { Badge } from "../ui";

export function MountModeBadge({ mode }: { mode: VisibleStorageMount["mode"] | null }) {
  return (
    <Badge tone={mode === "rw" ? "ready" : "neutral"}>
      {mode === "rw" && <span aria-hidden="true">✓ </span>}
      {mode === null ? "Not mounted" : mountModeLabel(mode)}
    </Badge>
  );
}
