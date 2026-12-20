/**
 * "1 item", "2 items".
 *
 * Mirrors `packages/core/src/text/plural.ts`: the dashboard cannot import core,
 * so this is the one allowed UI copy of the rule.
 */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
