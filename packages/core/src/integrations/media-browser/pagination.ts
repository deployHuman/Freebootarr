/**
 * The Jellyfin Items API's `StartIndex`/`Limit` walk, shared by every read that
 * can span more than one page.
 *
 * The offset advances by the raw row count, not by the mapped count: a mapping
 * may drop a row (a favourite whose type this adapter does not carry) and
 * stepping by the mapped count would re-read it on the next page. `TotalRecordCount`
 * is optional; when the server omits it the walk stops on an empty or short
 * page, so the bound never depends on a field the server may not send.
 */

export interface PageBatch<T> {
  /** Raw rows the page carried; the next offset advances by this. */
  readonly rows: number;
  readonly entries: readonly T[];
  readonly total: number | null;
}

export type PageReader<T> = (startIndex: number, pageSize: number) => Promise<PageBatch<T>>;
export type NullablePageReader<T> = (
  startIndex: number,
  pageSize: number,
) => Promise<PageBatch<T> | null>;

export interface CollectOptions {
  /** Next page size from the number collected so far; 0 or less stops the walk. */
  readonly pageSize: (collected: number) => number;
  /** Stop once this many entries have been collected, when set. */
  readonly limit?: number;
}

export async function collectPagesOrNull<T>(
  readPage: NullablePageReader<T>,
  options: CollectOptions,
): Promise<T[] | null> {
  const collected: T[] = [];
  let startIndex = 0;
  for (;;) {
    const pageSize = options.pageSize(collected.length);
    if (pageSize < 1) break;
    const page = await readPage(startIndex, pageSize);
    if (page === null) return null;
    collected.push(...page.entries);
    startIndex += page.rows;
    if (page.rows === 0) break;
    if (options.limit !== undefined && collected.length >= options.limit) break;
    if (page.total !== null && startIndex >= page.total) break;
    if (page.rows < pageSize) break;
  }
  return collected;
}

export async function collectPages<T>(
  readPage: PageReader<T>,
  options: CollectOptions,
): Promise<T[]> {
  return (await collectPagesOrNull(readPage, options)) ?? [];
}
