/**
 * The registration gate: what a running plugin may declare it contributes.
 *
 * The manifest is the authority on identity, media types and component
 * ownership. A child that announces a contribution the manifest did not grant
 * is a protocol failure, never a silently narrower plugin, so a decision can
 * always name the rule that produced it. `bind.ts` applies the same checks to
 * an in-process implementation; this module applies them to the descriptors
 * that arrived over the wire, before the host routes anything to them.
 *
 * It is pure policy over data: no host state, no timers, no process. A refusal
 * is a `PluginWireError` naming the path the caller records.
 */

import { bindRater, bindScorer, bindValidator } from "./bind.js";
import { PluginManifestError, type PluginManifest } from "./manifest.js";
import { PluginWireError, type PolicyDescriptor } from "./wire.js";

/**
 * The start-time checks are the same ones `bind.ts` applies to an in-process
 * implementation, called with a placeholder that is never invoked. Reusing
 * them keeps identity and component ownership defined in one place; the
 * placeholder exists only to satisfy the call.
 */
function bindCheck(manifest: PluginManifest, descriptor: PolicyDescriptor, at: string): void {
  const version = descriptor.version;
  const priority = descriptor.priority;
  try {
    switch (descriptor.kind) {
      case "rater":
        bindRater(manifest, descriptor.mediaType, {
          id: descriptor.id,
          version,
          priority,
          rate: () => {
            throw new TypeError("a hosted rater answers over the wire");
          },
        });
        break;
      case "scorer":
        bindScorer(manifest, descriptor.mediaType, {
          id: descriptor.id,
          version,
          priority,
          component: descriptor.component,
          score: () => {
            throw new TypeError("a hosted scorer answers over the wire");
          },
        });
        break;
      case "validator":
        bindValidator(manifest, descriptor.mediaType, {
          id: descriptor.id,
          version,
          priority,
          validate: () => {
            throw new TypeError("a hosted validator answers over the wire");
          },
        });
        break;
    }
  } catch (error) {
    if (error instanceof PluginManifestError) {
      throw new PluginWireError(at, error.message);
    }
    throw error;
  }
}

/** Validates announced contributions against the manifest they were launched with. */
export function acceptRegistrations(
  manifest: PluginManifest,
  contributions: readonly PolicyDescriptor[],
): readonly PolicyDescriptor[] {
  const seen = new Set<string>();
  const components = new Set<string>();

  contributions.forEach((descriptor, index) => {
    const at = `contributions[${index}]`;

    if (!manifest.kinds.includes(descriptor.kind)) {
      throw new PluginWireError(
        at,
        `registers a ${descriptor.kind}, which the manifest does not declare`,
      );
    }
    if (descriptor.id !== manifest.id) {
      throw new PluginWireError(
        `${at}.id`,
        `must equal the manifest id ${manifest.id}; identity comes from the manifest`,
      );
    }
    if (!manifest.mediaTypes.includes(descriptor.mediaType)) {
      throw new PluginWireError(
        `${at}.mediaType`,
        `is not declared by the manifest (${manifest.mediaTypes.join(", ") || "none"})`,
      );
    }

    const key = `${descriptor.kind}:${descriptor.mediaType}:${
      descriptor.kind === "scorer" ? descriptor.component : ""
    }`;
    if (seen.has(key)) {
      throw new PluginWireError(
        at,
        `registers ${descriptor.kind} for ${descriptor.mediaType} twice`,
      );
    }
    seen.add(key);

    if (descriptor.kind === "scorer") {
      if (!manifest.components.includes(descriptor.component)) {
        throw new PluginWireError(
          `${at}.component`,
          `produces ${descriptor.component}, which the manifest does not declare`,
        );
      }
      if (components.has(descriptor.component)) {
        throw new PluginWireError(
          `${at}.component`,
          `${descriptor.component} is already registered by another contribution`,
        );
      }
      components.add(descriptor.component);
    }

    bindCheck(manifest, descriptor, at);
  });

  const missing = manifest.components.filter((component) => !components.has(component));
  if (missing.length > 0) {
    throw new PluginWireError(
      "contributions",
      `the manifest declares ${missing.join(", ")} but no scorer registered it`,
    );
  }

  return Object.freeze(contributions.map((descriptor) => Object.freeze({ ...descriptor })));
}
