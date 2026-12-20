/**
 * The radio evidence domain's ports and value types.
 *
 * Station directories and play evidence are separate capabilities: a source may
 * list stations by name/country/language (Radio Browser) without knowing what
 * any station played. Evidence sources are keyed by source id so a selected
 * station is always addressed as a source-qualified reference, never a bare
 * broadcaster-specific number.
 */

export interface RadioStationRef {
  readonly source: string;
  readonly id: string;
}

export interface RadioStation {
  readonly ref: string;
  readonly source: string;
  readonly id: string;
  readonly name: string;
  /** ISO 3166-1 alpha-2 when the source provides one, else "". */
  readonly country: string;
  /** Primary language code when the source provides one, else "". */
  readonly language: string;
  /** Channel type / codec / bitrate line the source exposes, when any. */
  readonly type: string;
  readonly tags: readonly string[];
  readonly homepage: string;
}

export interface RadioStationQuery {
  readonly country?: string;
  readonly language?: string;
  readonly search?: string;
  readonly limit: number;
}

export interface RadioPlay {
  readonly artist: string;
  /** ISO instant from the provider's stamp, or "" when it omits one. */
  readonly playedAt: string;
}

export interface RadioPlayWindow {
  readonly hours: number;
  readonly now: Date;
}

export interface RadioCataloguePort {
  listStations(query: RadioStationQuery): Promise<readonly RadioStation[]>;
  /** Resolved station metadata keyed by source-qualified station ref. */
  resolveStations(ids: readonly string[]): Promise<ReadonlyMap<string, RadioStation>>;
}

export interface RadioEvidencePort {
  /** Plays on one station inside the requested window. */
  fetchPlays(ref: RadioStationRef, window: RadioPlayWindow): Promise<readonly RadioPlay[]>;
}

export interface RadioSource {
  readonly id: string;
  readonly label: string;
  /** ISO region codes the source covers; empty means global. */
  readonly countries: readonly string[];
  readonly catalogue?: RadioCataloguePort;
  readonly evidence?: RadioEvidencePort;
}

export interface RadioSourceSummary {
  readonly id: string;
  readonly label: string;
  readonly countries: readonly string[];
  readonly catalogue: boolean;
  readonly evidence: boolean;
}

export interface RadioSourceFailure {
  readonly ref: string;
  readonly source: string;
  readonly message: string;
}

export interface RadioEvidenceResult {
  /** Station ref -> normalised artist -> plays in the supplied window. */
  readonly byStation: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly failures: readonly RadioSourceFailure[];
}

export interface RadioResolveResult {
  readonly stations: ReadonlyMap<string, RadioStation>;
  readonly failures: readonly RadioSourceFailure[];
}
