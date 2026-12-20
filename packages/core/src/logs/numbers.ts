/**
 * A number an option may carry, clamped to what the sink can use.
 *
 * Both sinks had a copy of this, identical down to the comment; a third sink
 * would have had a third. It is not a policy: the *fallback* is always the
 * caller's resolved setting, so this only decides how a non-number and a
 * too-small number are treated.
 */
export function integerOption(
  value: number | undefined,
  fallback: number,
  minimum: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(Math.trunc(value), minimum);
}
