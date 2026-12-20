/** Why the definition validator refused a document; `field` is dotted. */
export interface DefinitionRefusalView {
  field: string;
  code: string;
  message: string;
}

/** One definition as `GET /api/definitions` publishes it: a row, not the document. */
export interface DefinitionSummary {
  id: string;
  name: string;
  protocol: string;
  privacy: string;
  modes: string[];
  /** Canonical category ids the definition answers. */
  categories: number[];
  file: string;
}

/** A stored file that no longer validates; the listing reports it, never drops it. */
export interface BrokenDefinition {
  file: string;
  errors: DefinitionRefusalView[];
}

export interface DefinitionsResponse {
  definitions: DefinitionSummary[];
  count: number;
  broken: BrokenDefinition[];
}

/**
 * `POST /api/definitions/:id/test`. `ok: false` is still HTTP 200: the probe
 * answered and the definition did not, and `kind`/`reason` say why.
 */
export interface DefinitionProbeResponse {
  id: string;
  ok: boolean;
  kind?: string;
  reason?: string;
}

/** `DELETE /api/definitions/:id`. */
export interface DefinitionRemoveResponse {
  removed: string;
}
