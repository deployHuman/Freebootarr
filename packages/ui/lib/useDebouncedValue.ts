"use client";

import { useEffect, useState } from "react";

/**
 * The value after it has stopped changing for `delayMs`.
 *
 * Every keystroke in an artist search used to be an outbound provider lookup.
 * Debouncing at the input means typing "opeth" asks once, not five times, and
 * the cleanup cancels a pending ask when the value changes again or the field
 * unmounts.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
