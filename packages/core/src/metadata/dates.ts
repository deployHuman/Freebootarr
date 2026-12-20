/**
 * Partial dates, parsed once for every provider.
 *
 * Date uncertainty is a property of the date, not a scoring tolerance: a
 * year-only release must stay distinguishable from a day-precise one, or an
 * edition check silently treats "some time in 1973" as 9 November 1973. Every
 * adapter therefore uses this parser instead of `new Date(value)`, which widens
 * a partial date to a precise one and reads an invalid one as 1970.
 *
 * A value the parser cannot trust becomes `{ value: "", precision: "unknown" }`
 * rather than an exception: an unknown date is a fact a provider is allowed to
 * be missing. A *non-string* date is a malformed payload, which is a different
 * thing and raises `invalid-response`.
 */

import { invalidResponse, type ProviderDate } from "./types.js";

const PARTIAL_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseProviderDate(value: unknown, field: string): ProviderDate {
  if (value === undefined || value === null) return { value: "", precision: "unknown" };
  if (typeof value !== "string") {
    throw invalidResponse(`${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.includes("?")) return { value: "", precision: "unknown" };

  const match = PARTIAL_DATE.exec(trimmed);
  if (match === null) return { value: "", precision: "unknown" };
  const yearText = match[1] ?? "";
  const year = Number(yearText);
  if (year === 0) return { value: "", precision: "unknown" };
  if (match[2] === undefined) return { value: yearText, precision: "year" };

  const month = Number(match[2]);
  if (month < 1 || month > 12) return { value: "", precision: "unknown" };
  if (match[3] === undefined) return { value: `${yearText}-${match[2]}`, precision: "month" };

  const day = Number(match[3]);
  if (day < 1 || day > daysInMonth(year, month)) return { value: "", precision: "unknown" };
  return { value: `${yearText}-${match[2]}-${match[3]}`, precision: "day" };
}
