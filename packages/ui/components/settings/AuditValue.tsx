"use client";

import { AUDIT_VALUE_PREVIEW } from "./settings-page-model";

/**
 * One before/after cell of the audit trail. A short value prints as it was
 * stored; a long one (a map of paths, a long list) shows its start and opens
 * to the whole value, so one large setting cannot widen every row of the table.
 */
export function AuditValue({ value }: { value: unknown }) {
  const text = JSON.stringify(value) ?? "";
  if (text.length <= AUDIT_VALUE_PREVIEW) return <>{text}</>;
  return (
    <details>
      <summary style={{ cursor: "pointer" }}>{`${text.slice(0, AUDIT_VALUE_PREVIEW)}…`}</summary>
      <pre
        className="code"
        style={{ margin: "6px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
      >
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}
