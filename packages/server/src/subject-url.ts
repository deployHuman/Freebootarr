/**
 * Turns the URL a person copied into the identity a subject write stores.
 *
 * The parser is core's (`parseProviderUrl`); this module only answers the
 * provider, which is what the route cannot do without a provider map. A
 * missing provider is a 503 with the configuration reason, and a missing
 * entity is a 404 — the two are not the same fact, and collapsing them would
 * send an operator to the wrong page.
 */

import {
  ProviderError,
  parseProviderUrl,
  type SubjectKind,
} from "@freebootarr/core";
import { HttpError } from "./http.js";
import type { MetadataDeps } from "./metadata.js";

export interface ResolvedSubjectUrl {
  readonly provider: string;
  readonly kind: SubjectKind;
  readonly subjectId: string;
  readonly subjectName: string;
}

export async function resolveSubjectUrl(
  metadata: MetadataDeps,
  text: string,
): Promise<ResolvedSubjectUrl> {
  const ref = parseProviderUrl(text);
  if (ref === null) {
    throw new HttpError(
      400,
      "subjectUrl must be an https MusicBrainz entity URL: " +
        "https://musicbrainz.org/{artist|release|release-group|recording|work}/<id>",
    );
  }

  const provider = metadata.providers?.get(ref.provider);
  if (provider === undefined) {
    const unavailable = metadata.unavailable?.find((entry) => entry.providerId === ref.provider);
    throw new HttpError(
      503,
      unavailable?.reason ?? `no metadata provider is configured for ${ref.provider}`,
    );
  }

  try {
    const entity = await provider.lookup({
      provider: ref.provider,
      kind: ref.kind,
      providerId: ref.providerId,
    });
    // The provider's own id is the subject key, exactly as discovery stores it.
    return {
      provider: ref.provider,
      kind: ref.kind,
      subjectId: entity.id,
      subjectName: entity.name,
    };
  } catch (error) {
    if (ProviderError.is(error)) {
      if (error.kind === "missing") {
        throw new HttpError(
          404,
          `${ref.kind} ${ref.providerId} does not exist at ${ref.provider}`,
        );
      }
      throw new HttpError(
        503,
        `the ${ref.provider} provider could not answer: ${error.message}`,
      );
    }
    throw error;
  }
}
