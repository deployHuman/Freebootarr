/**
 * RSS/Atom feed parsing for Torznab/Newznab.
 *
 * The feed is untrusted input: anything that cannot be mapped into a release is
 * dropped, and a document that is not an rss or atom feed is refused rather
 * than returned as an empty list. Mapping stops at the bound the request went
 * out with, so the parser and the request cannot disagree about the page size.
 */

import { createHash } from "node:crypto";

import { mapReleaseCategories } from "../categories.js";
import {
  childElements,
  firstChild,
  localName,
  type XmlElement,
} from "../xml.js";
import {
  release,
  type IndexerProtocol,
  type Release,
} from "../types.js";
import { invalidResponse } from "./errors.js";
import { absoluteOrNull } from "./url.js";

export interface FeedParseOptions {
  readonly name: string;
  readonly id: string;
  readonly protocol: IndexerProtocol;
  readonly base: URL;
  readonly document: XmlElement;
  readonly limit: number;
}

function parseCount(value: string | null | undefined): number | null {
  if (value === undefined || value === null || value.trim().length === 0) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function elementsNamed(element: XmlElement, ...names: readonly string[]): XmlElement[] {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return element.children.filter((child) => wanted.has(localName(child.name).toLowerCase()));
}

function textNamed(element: XmlElement, ...names: readonly string[]): string | null {
  for (const child of elementsNamed(element, ...names)) {
    const found = child.text.trim();
    if (found.length > 0) return found;
  }
  return null;
}

export function parseFeed(options: FeedParseOptions): readonly Release[] {
  const root = localName(options.document.name).toLowerCase();
  let items: readonly XmlElement[];

  if (root === "rss") {
    const channel = firstChild(options.document, "channel");
    if (channel === null) {
      throw invalidResponse(`${options.name}: rss response has no channel`);
    }
    items = childElements(channel, "item");
  } else if (root === "feed") {
    items = childElements(options.document, "entry");
  } else {
    throw invalidResponse(
      `${options.name}: expected an rss or atom feed, got <${options.document.name}>`,
    );
  }

  const byId = new Map<string, Release>();
  for (const item of items) {
    // Feed order is preserved; only the tail past the effective limit is
    // dropped, before it is mapped.
    if (byId.size >= options.limit) break;
    const parsed = parseRelease(options, item);
    // First occurrence wins: the same guid appearing twice is the same
    // release, and a feed may legally repeat a category or enclosure.
    if (parsed !== null && !byId.has(parsed.id)) byId.set(parsed.id, parsed);
  }
  return [...byId.values()];
}

function parseRelease(options: FeedParseOptions, item: XmlElement): Release | null {
  const title = textNamed(item, "title");
  if (title === null) return null;

  const attributes = new Map<string, string[]>();
  for (const attribute of elementsNamed(item, "attr")) {
    const name = attribute.attributes.name?.trim().toLowerCase();
    const value = attribute.attributes.value?.trim();
    if (name === undefined || name.length === 0 || value === undefined) continue;
    const values = attributes.get(name) ?? [];
    values.push(value);
    attributes.set(name, values);
  }
  const attributeValue = (name: string): string | null => attributes.get(name)?.[0] ?? null;

  const enclosure = elementsNamed(item, "enclosure")[0] ?? null;
  const links = elementsNamed(item, "link");
  const enclosureLink =
    links.find(
      (link) =>
        (link.attributes.rel ?? "").toLowerCase() === "enclosure" &&
        link.attributes.href !== undefined,
    ) ?? null;
  const alternateLink =
    links.find(
      (link) =>
        (link.attributes.rel === undefined ||
          link.attributes.rel.toLowerCase() === "alternate") &&
        link.attributes.href !== undefined,
    ) ?? null;
  const rssLink = textNamed(item, "link");
  const magnetAttribute = attributeValue("magneturl");

  const href =
    enclosure?.attributes.url ??
    enclosureLink?.attributes.href ??
    alternateLink?.attributes.href ??
    rssLink ??
    magnetAttribute;
  if (href === null || href === undefined) return null;

  const downloadUrl = absoluteOrNull(href, options.base);
  if (downloadUrl === null) return null;

  const infoUrl = absoluteOrNull(
    textNamed(item, "comments") ?? alternateLink?.attributes.href ?? "",
    options.base,
  );

  let sizeBytes: number | null = null;
  for (const candidate of [
    attributeValue("size"),
    textNamed(item, "size"),
    enclosure?.attributes.length,
    enclosureLink?.attributes.length,
  ]) {
    const parsed = parseCount(candidate);
    if (parsed !== null) {
      sizeBytes = parsed;
      break;
    }
  }

  const infohashRaw = attributeValue("infohash");
  const infoHash =
    infohashRaw !== null && infohashRaw.length > 0 ? infohashRaw.toLowerCase() : null;

  const magnetUri =
    magnetAttribute !== null && magnetAttribute.startsWith("magnet:")
      ? magnetAttribute
      : downloadUrl.startsWith("magnet:")
        ? downloadUrl
        : null;

  const rawDate = textNamed(item, "pubDate", "published", "updated", "date", "usenetdate");
  const publishedMs = rawDate === null ? Number.NaN : Date.parse(rawDate);
  const publishedAt = Number.isNaN(publishedMs)
    ? null
    : new Date(publishedMs).toISOString();

  const feedIdentifier = textNamed(item, "guid", "id") ?? infoHash ?? "";
  const id =
    feedIdentifier.length > 0
      ? feedIdentifier
      : `torznab:${options.id}:${createHash("sha1").update(downloadUrl).digest("hex")}`;

  const categoryTokens = [
    ...(attributes.get("category") ?? []),
    ...elementsNamed(item, "category").map((category) => category.text),
  ];
  const mapped = mapReleaseCategories(categoryTokens);

  return release({
    id,
    title,
    sizeBytes,
    publishedAt,
    categories: mapped.categories,
    indexerCategories: mapped.indexerCategories,
    downloadUrl,
    infoUrl,
    guid: feedIdentifier.length > 0 ? feedIdentifier : id,
    protocol: options.protocol,
    seeders: parseCount(attributeValue("seeders")),
    peers: parseCount(attributeValue("peers")),
    magnetUri,
    infoHash,
  });
}
