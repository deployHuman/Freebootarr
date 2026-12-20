/**
 * The bounded record of what the last search skipped, and why.
 *
 * A row that cannot become a `Release` is skipped — one bad row must not lose a
 * page — but a search that returns three of fifty rows and says nothing is
 * impossible to debug. `lastSearch()` exposes this record.
 */

/** How many skip reasons one search remembers. Bounded: a bad page is not a log. */
export const MAX_SKIP_RECORDS = 50;

export interface DefinitionSearchDiagnostics {
  readonly definitionId: string;
  /** The request the interpreter built, after placeholder substitution. */
  readonly path: string;
  /** Rows the response carried, before any were skipped. */
  readonly rows: number;
  /** Rows that did not become a release, with the reason for each. */
  readonly skipped: readonly { readonly index: number; readonly reason: string }[];
  /** Rows dropped because the caller's limit was reached. */
  readonly truncated: number;
}

/** The one slot a facade exposes through `lastSearch()`. */
export class SearchDiagnostics {
  private current: DefinitionSearchDiagnostics | null = null;

  record(diagnostics: DefinitionSearchDiagnostics): void {
    this.current = diagnostics;
  }

  last(): DefinitionSearchDiagnostics | null {
    return this.current;
  }
}
