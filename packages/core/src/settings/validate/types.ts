/** One refused value: where it is and why. */
export interface ValidationError {
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; errors: [] }
  | { ok: false; errors: ValidationError[] };

/**
 * The two resolver primitives a domain validator needs. `resolve.ts` owns
 * `validateSetting()` (the kind switch check-drift pins); handing it in rather
 * than importing the resolver back keeps the settings validation modules
 * acyclic.
 */
export interface ValidationContext {
  validateSetting(key: string, value: unknown, errors: ValidationError[]): void;
  getPath(obj: unknown, dotted: string): unknown;
}
