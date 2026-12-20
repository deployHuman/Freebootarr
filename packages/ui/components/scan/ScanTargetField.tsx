import type { SetupTargetChoice } from "../../lib/types";
import { Ipv4ModeKind, Ipv4Prefix, ipv4Wire, type Ipv4Value } from "../../lib/ipv4";
import { Field } from "../ui";
import { Ipv4Field } from "../controls";

/**
 * The range to sweep: one typed field plus the ranges home routers usually use.
 * It only edits, so a screen that already knows the range can drive it directly.
 */
export function ScanTargetField({
  value,
  onChange,
  commonTargets,
  onPickCommon,
}: {
  value: Ipv4Value;
  onChange: (next: Ipv4Value) => void;
  commonTargets: readonly SetupTargetChoice[];
  onPickCommon: (target: string) => void;
}) {
  const text = ipv4Wire(value);
  return (
    <div className="setup-network-fields">
      <Ipv4Field
        label="Network to scan"
        mode={{ kind: Ipv4ModeKind.Network, prefixes: [Ipv4Prefix.P24] }}
        requirePrivate
        allowEmpty
        hint="A private network for the scan. Empty finds it for you."
        placeholder="192.168.1.0"
        value={value}
        onChange={onChange}
      />
      {commonTargets.length > 0 && (
        <Field label="Or pick a common network" hint="The ranges home routers usually use.">
          <select
            className="select"
            value={commonTargets.some((choice) => choice.target === text) ? text : ""}
            aria-label="Common home networks"
            onChange={(event) => {
              if (event.target.value.length === 0) return;
              onPickCommon(event.target.value);
            }}
          >
            <option value="">Choose one…</option>
            {commonTargets.map((choice) => (
              <option key={choice.target} value={choice.target}>
                {`${choice.target} — ${choice.label}`}
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  );
}
