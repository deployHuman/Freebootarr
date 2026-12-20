import type {
  CatalogGroup,
  CatalogTitle,
  CatalogWantedItem,
  EpisodeInventoryPage,
  EpisodeInventoryQuery,
  LibraryBackfillOptions,
  LibraryBackfillReport,
  LibraryEntry,
  METADATA_CANDIDATE_STATE,
  METADATA_REFRESH_RUN_STATE,
  MetadataCandidatePage,
  MetadataCandidateQuery,
  MetadataCandidateRecord,
  MetadataCandidateState,
  MetadataRefreshOptions,
  MetadataRefreshReport,
  MetadataResearchOptions,
  MetadataResearchResult,
  MetadataSummary,
  MetadataWriteOptions,
  MetadataWriteReport,
  MetadataWriteUndoReport,
  MusicEnrichProvider,
  SubjectMetadataRecord,
  SubjectPolicyRecord,
} from "@freebootarr/core";

type MetadataRefreshRunState =
  (typeof METADATA_REFRESH_RUN_STATE)[keyof typeof METADATA_REFRESH_RUN_STATE];

export interface LibraryCatalogDeps {
  /** The wanted store's change signal; the store owns its file path. */
  wantedRevision(): { revision: string; verifiable: boolean };
  groups(
    mediaType?: CatalogTitle["mediaType"],
    catalogKey?: string,
  ): readonly CatalogGroup[];
  wanted(catalogKey?: string): readonly CatalogWantedItem[];
  policies(catalogKey?: string): readonly SubjectPolicyRecord[];
  metadata(catalogKey?: string): readonly SubjectMetadataRecord[];
  metadataByKey(catalogKey: string): SubjectMetadataRecord | null;
  /**
   * Record an accepted candidate: its metadata, its alias and the decision in
   * one transaction, so a refused alias cannot leave a half-accepted title.
   */
  acceptCandidate(input: {
    readonly metadata: SubjectMetadataRecord;
    readonly alias: {
      readonly catalogKey: string;
      readonly provider: string;
      readonly providerId: string;
      readonly kind: string;
    };
    readonly decision: {
      readonly id: number;
      readonly state: Exclude<MetadataCandidateState, typeof METADATA_CANDIDATE_STATE.pending>;
      readonly actor: string;
      readonly reason: string | null;
      readonly at: string;
    };
  }): SubjectMetadataRecord;
  filesFor(title: CatalogTitle): readonly LibraryEntry[];
  policy(catalogKey: string): SubjectPolicyRecord | null;
  writePolicy(record: SubjectPolicyRecord): SubjectPolicyRecord;
  candidates(query: MetadataCandidateQuery): MetadataCandidatePage;
  candidate(id: number): MetadataCandidateRecord | null;
  decideCandidate(input: {
    readonly id: number;
    readonly state: Exclude<MetadataCandidateState, typeof METADATA_CANDIDATE_STATE.pending>;
    readonly actor: string;
    readonly reason: string | null;
    readonly at: string;
  }): MetadataCandidateRecord | null;
  summary(): MetadataSummary;
  providers(): readonly { readonly id: string; readonly available: boolean; readonly reason: string | null }[];
  refresh(options: MetadataRefreshOptions): Promise<MetadataRefreshReport>;
  research(options: MetadataResearchOptions): Promise<MetadataResearchResult>;
  writeNfoArtwork(options: MetadataWriteOptions): Promise<MetadataWriteReport>;
  undoMetadataWrite(
    runId: string,
    options: {
      readonly dryRun: boolean;
      readonly actor: string;
      readonly catalogKey?: string;
    },
  ): Promise<MetadataWriteUndoReport>;
  backfill(options: LibraryBackfillOptions): LibraryBackfillReport;
  episodes(
    query: EpisodeInventoryQuery,
  ): EpisodeInventoryPage & { readonly items: readonly (EpisodeInventoryPage["items"][number] & { readonly monitored: boolean })[] };
  recordRefreshRun(input: {
    readonly id: string;
    readonly state: MetadataRefreshRunState;
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly scope: Readonly<Record<string, unknown>>;
    readonly counts: Readonly<Record<string, number>>;
    readonly report: Readonly<Record<string, unknown>>;
    readonly reason: string | null;
  }): void;
  now(): string;
  /** Test seam for the music enrichment route; defaults to MusicBrainz. */
  musicEnrichProvider?: MusicEnrichProvider;
}
