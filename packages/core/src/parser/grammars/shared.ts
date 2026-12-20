/**
 * Shared pieces of the grammar ladder: the input/outcome contract, the three
 * outcomes a grammar can return, and the small helpers more than one grammar
 * family needs. Each helper has this one home so the families cannot drift.
 */

import type { AirDate, Ambiguity, GrammarId, RefusalReason } from "../types.js";
import { isTechnicalToken, trimWord, type Token } from "../tokens.js";

export interface GrammarInput {
  readonly tokens: readonly Token[];
  readonly active: readonly Token[];
  readonly titleFrom: number;
  readonly now?: Date | undefined;
}

export interface GrammarMatch {
  readonly grammar: GrammarId;
  readonly match: string;
  readonly consumed: readonly string[];
  readonly assumptions: readonly string[];
  readonly markerFrom: number;
  readonly markerTo: number;
  readonly seasons: readonly number[];
  readonly episodes: readonly number[];
  readonly absolute?: number | undefined;
  readonly absoluteRange?: readonly [number, number] | undefined;
  readonly airDate?: AirDate;
  readonly year?: number;
  readonly part?: number | undefined;
  readonly special: boolean;
  readonly split: boolean;
  readonly miniSeries: boolean;
  readonly seasonAssumed: boolean;
  readonly ambiguous: readonly Ambiguity[];
}

export type GrammarOutcome =
  | { readonly kind: "match"; readonly match: GrammarMatch }
  | { readonly kind: "refuse"; readonly reason: RefusalReason; readonly detail: string }
  | { readonly kind: "decline" };

export const DECLINE: GrammarOutcome = { kind: "decline" };

export function refuse(reason: RefusalReason, detail: string): GrammarOutcome {
  return { kind: "refuse", reason, detail };
}

export function matched(match: GrammarMatch): GrammarOutcome {
  return { kind: "match", match };
}

export function leadingBracketEnd(tokens: readonly Token[]): number {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined || token.bracket === "none") break;
    index += 1;
  }
  return index;
}

export interface MarkerSpan {
  readonly from: number;
  readonly to: number;
}

/** First and last token positions of a marker list; `undefined` when the list is empty. */
export function markerSpan(tokens: readonly Token[]): MarkerSpan | undefined {
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (first === undefined || last === undefined) return undefined;
  return { from: first.index, to: last.index + 1 };
}

export function isSeparatorText(text: string): boolean {
  return /^[-~–—:|]+$/.test(text.trim());
}

export function hasTitleBefore(tokens: readonly Token[], from: number, markerIndex: number): boolean {
  return tokens
    .slice(from, markerIndex)
    .some(
      (token) =>
        !isTechnicalToken(token) &&
        !isSeparatorText(token.text) &&
        /\p{L}|\p{N}/u.test(token.text),
    );
}

export function cleanTitle(tokens: readonly Token[], from: number, markerFrom: number): string {
  const words = tokens
    .slice(from, markerFrom)
    .filter((token) => !isTechnicalToken(token))
    .map((token) => token.raw);
  return words
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-~–—:|]+|[\s\-~–—:|]+$/g, "")
    .trim();
}

/** A token that only names a position; it can never be the title of a release. */
function isIdentityMarkerToken(token: Token): boolean {
  const text = trimWord(token.text);
  return (
    /^S\d{1,2}(?:E\d{1,3})?$/i.test(text) ||
    /^E(?:P)?\d{1,3}$/i.test(text) ||
    /^\d{1,4}$/.test(text) ||
    /^\d{1,4}\.\d{1,2}$/.test(text) ||
    /^\d{1,4}[-~]\d{1,4}$/.test(text)
  );
}

export function hasWordTitle(tokens: readonly Token[], from: number, to: number): boolean {
  return tokens
    .slice(from, to)
    .some(
      (token) =>
        !isTechnicalToken(token) &&
        !isSeparatorText(token.text) &&
        !isIdentityMarkerToken(token) &&
        /\p{L}/u.test(token.text),
    );
}

export function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

export function hasDescending(values: readonly number[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    const current = values[index];
    const previous = values[index - 1];
    if (current !== undefined && previous !== undefined && current < previous) return true;
  }
  return false;
}

export function expandRange(start: number, end: number, limit = 500): readonly number[] | null {
  if (end < start) return null;
  if (end - start > limit) return null;
  const values: number[] = [];
  for (let value = start; value <= end; value += 1) values.push(value);
  return values;
}
