/**
 * The field vocabulary a configurable implementation publishes.
 *
 * The provider registry owned these shapes first. They live here because a
 * media-server implementation needs the same declaration: a form is generated
 * from the same data the write path validates against, so a required field or a
 * bound cannot drift between the two.
 *
 * A `label` is display only. When it is absent a form falls back to `field`, so
 * an implementation that never needed one does not have to restate it.
 */

export const FIELD_KINDS = ["url", "text", "integer", "enum", "text-list"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export interface FieldSpec {
  readonly field: string;
  /** Human label for a generated form; `field` when absent. */
  readonly label?: string;
  readonly kind: FieldKind;
  readonly required: boolean;
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly help: string;
}

export interface SecretSpec {
  readonly field: string;
  /** Human label for a generated form; `field` when absent. */
  readonly label?: string;
  readonly required: boolean;
  /** A non-secret field whose presence makes this secret mandatory. */
  readonly requiredWith?: string;
  readonly help: string;
}
