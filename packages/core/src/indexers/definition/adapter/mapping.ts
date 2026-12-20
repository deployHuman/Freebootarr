/**
 * Response extraction: a JSON payload or an HTML page becomes releases.
 *
 * Both ends are bounded: the row set is capped at the definition's own
 * `maxLimit` (a definition cannot ask the interpreter to walk a million rows)
 * and the caller's limit decides how many are returned. A row with no title, or
 * with neither a download link nor an info page, is skipped with a reason.
 */

import { isRecord } from "../../../json.js";
import type { Release } from "../../types.js";
import { parseHtml, selectAll } from "../html.js";
import { parseDefinitionPath, readDefinitionPath } from "../path.js";
import type { IndexerDefinition } from "../types.js";
import { MAX_SKIP_RECORDS, type DefinitionSearchDiagnostics } from "./diagnostics.js";
import { extractFieldValue, extractNumberField } from "./extract.js";

export interface MappedSearch {
  readonly releases: readonly Release[];
  readonly diagnostics: DefinitionSearchDiagnostics;
}

/** Where the rows are, in the shape the response mode declares. */
export function mapJsonRows(
  definition: IndexerDefinition,
  payload: unknown,
  limit: number,
): MappedSearch {
  const declared = definition.rows;
  const at = "at" in declared ? parseDefinitionPath(declared.at) : null;
  const rowsAt = at === null ? null : readDefinitionPath(payload, at);
  return mapRowList(definition, Array.isArray(rowsAt) ? rowsAt : [], limit);
}

/** The same row mapping over the nodes a selector matched. */
export function mapHtmlRows(
  definition: IndexerDefinition,
  html: string,
  limit: number,
): MappedSearch {
  const declared = definition.rows;
  const rows = "selector" in declared ? selectAll(parseHtml(html), declared.selector) : [];
  return mapRowList(definition, rows, limit);
}

/** Walk the rows and map each into a `Release`, recording why any were skipped. */
function mapRowList(
  definition: IndexerDefinition,
  rows: readonly unknown[],
  limit: number,
): MappedSearch {
  const html = definition.response === "html";
  const ceiling = definition.capabilities.maxLimit;
  const considered = rows.slice(0, ceiling);
  const skipped: { index: number; reason: string }[] = [];
  const releases: Release[] = [];

  considered.forEach((row, index) => {
    if (releases.length >= limit) return;
    const mapped = releaseOf(definition, html, row, index);
    if (typeof mapped === "string") {
      if (skipped.length < MAX_SKIP_RECORDS) skipped.push({ index, reason: mapped });
      return;
    }
    releases.push(mapped);
  });

  const truncated = Math.max(rows.length - considered.length, 0) + Math.max(considered.length - limit - skipped.length, 0);

  return {
    releases,
    diagnostics: {
      definitionId: definition.id,
      path: definition.request.path,
      rows: rows.length,
      skipped,
      truncated: Math.max(truncated, 0),
    },
  };
}

/** One row as a `Release`, or the reason it is not one. */
function releaseOf(
  definition: IndexerDefinition,
  html: boolean,
  row: unknown,
  index: number,
): Release | string {
  if (!isRecord(row)) return "the row is not an object";
  const fields = definition.rows.fields;

  const title = extractFieldValue(row, fields.title, html);
  if (title === null) return "rows.fields.title did not resolve to a title";

  const download = fields.downloadUrl === undefined ? null : extractFieldValue(row, fields.downloadUrl, html);
  const info = fields.infoUrl === undefined ? null : extractFieldValue(row, fields.infoUrl, html);
  if (download === null && info === null) {
    return "no downloadUrl and no infoUrl: the release could not be fetched";
  }

  const guid = (fields.guid === undefined ? null : extractFieldValue(row, fields.guid, html)) ?? download ?? info ?? `${index}:${title}`;
  const size = extractNumberField(row, fields.size, html);
  const publishedAt = fields.publishedAt === undefined ? null : extractFieldValue(row, fields.publishedAt, html);
  const siteCategory = fields.category === undefined ? null : extractFieldValue(row, fields.category, html);
  const seeders = extractNumberField(row, fields.seeders, html);
  const peers = extractNumberField(row, fields.peers, html);

  // The link the caller is handed must be absolute. A relative href is resolved
  // against the definition's base, never against the interpreter's own origin.
  const absolute = (value: string | null): string | null => {
    if (value === null) return null;
    try {
      return new URL(value, `${definition.baseUrl}/`).toString();
    } catch {
      return null;
    }
  };

  const downloadUrl = absolute(download) ?? absolute(info);
  if (downloadUrl === null) return "the download link did not resolve to an absolute URL";

  return {
    id: guid,
    title,
    sizeBytes: size,
    publishedAt,
    categories: canonicalCategoriesOf(definition, siteCategory),
    indexerCategories: siteCategory === null ? [] : [siteCategory],
    downloadUrl,
    infoUrl: absolute(info),
    guid,
    protocol: definition.protocol,
    seeders,
    peers,
    magnetUri: downloadUrl.startsWith("magnet:") ? downloadUrl : null,
    infoHash: null,
  };
}

/** The site's category for a row, mapped back to our canonical ids. */
function canonicalCategoriesOf(
  definition: IndexerDefinition,
  siteCategory: string | null,
): readonly number[] {
  if (siteCategory === null) return [];
  const declared = definition.categories;
  if (declared.length === 0) return [];
  const wanted = siteCategory.trim().toLowerCase();
  const matches = declared.filter((pair) => pair.site.trim().toLowerCase() === wanted);
  return matches.map((pair) => pair.canonical);
}
