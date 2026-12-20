/**
 * "1 item", "2 items": the one count-and-noun phrase.
 *
 * Dashboard prose, setup reports and event explanations all say the same thing
 * about a count, so the plural rule lives here and the UI mirrors it because it
 * cannot import core.
 */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
