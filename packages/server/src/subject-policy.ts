/**
 * The durable subject policy, resolved for the discovery engine.
 *
 * The SQLite store is the one source of truth; this adapter only maps a
 * wanted subject identity to the catalog key the policy row uses.
 */

import {
  catalogKeyOf,
  selectSubjectPolicy,
  type SubjectPolicyOracle,
} from "@freebootarr/core";

export function subjectPolicyOracle(): SubjectPolicyOracle {
  return {
    forSubject(subject) {
      const key = catalogKeyOf(subject.mediaType, subject.subjectKind, subject.subjectId);
      const record = selectSubjectPolicy(key);
      return record === null
        ? null
        : { tracking: record.tracking, favourite: record.favourite, priority: record.priority };
    },
  };
}
