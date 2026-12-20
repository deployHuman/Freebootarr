/**
 * The public plan builder: it runs each section in the order the preview
 * reports them and returns the finished plan.
 */

import { arrDescriptor } from "../sources.js";
import type {
  ArrClientPlanItem,
  ArrIndexerPlanItem,
  ArrNeed,
  ArrPathMappingPlanItem,
  ArrPlan,
  ArrRootPlanItem,
  ArrSkipped,
  ArrSnapshot,
  ArrWarning,
} from "../types.js";
import type { ArrPlanContext } from "./context.js";
import { planDownloadClients } from "./clients.js";
import { planIndexers } from "./indexers.js";
import { planRootsAndMediaTypes } from "./roots.js";
import { collectWarningsAndSkipped, planPathMappings } from "./warnings.js";

export function planArrImport(
  snapshot: ArrSnapshot,
  context: ArrPlanContext,
): ArrPlan {
  const descriptor = arrDescriptor(snapshot.kind);
  const fsCandidates = context.fsCandidates;

  const roots: ArrRootPlanItem[] = [];
  const mediaTypes: ArrPlan["mediaTypes"][number][] = [];
  const clients: ArrClientPlanItem[] = [];
  const indexers: ArrIndexerPlanItem[] = [];
  const pathMappings: ArrPathMappingPlanItem[] = [];
  const needs: ArrNeed[] = [];
  const skipped: ArrSkipped[] = [];
  const warnings: ArrWarning[] = [];
  const takenIds = new Set(context.existing.map((entry) => entry.id));

  // Roots and the media switch: the only place the source kind becomes a
  // settings namespace, through the descriptor's `mediaType`.
  planRootsAndMediaTypes(snapshot, descriptor, context, roots, mediaTypes, needs, skipped);

  // Download clients.
  planDownloadClients(
    snapshot,
    descriptor,
    context,
    clients,
    needs,
    skipped,
    warnings,
    takenIds,
  );

  // Indexers: Prowlarr's own feeds, or standard Torznab/Newznab entries.
  planIndexers(snapshot, descriptor, context, indexers, needs, skipped, takenIds);

  planPathMappings(snapshot, clients, fsCandidates, pathMappings, warnings);
  collectWarningsAndSkipped(snapshot, descriptor, skipped, warnings);

  return {
    roots,
    mediaTypes,
    clients,
    indexers,
    pathMappings,
    needs,
    skipped,
    warnings,
  };
}
