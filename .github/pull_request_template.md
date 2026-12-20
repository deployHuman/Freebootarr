## Summary

<!-- What changed and why. Link the issue if there is one.
     Release PRs from dev to main should name the version bump and the tag
     that will be created after merge. -->

## Validation

<!-- CI runs only `npm run typecheck` and `scripts/check-drift.sh`.
     List everything you ran locally and its result; say what you could not run.
     See CONTRIBUTING.md#opening-a-pull-request. -->

- [ ] `npm run typecheck` (also run by CI)
- [ ] `scripts/check-drift.sh` (also run by CI)
- [ ] `npm run lint` — result:
- [ ] Targeted tests via `scripts/test-safe.sh` — files and result:
- [ ] `npm run build` or container smoke — result:
- [ ] Not run (explain why):

## Checklist

- [ ] Commits carry a DCO sign-off (`git commit -s`).
- [ ] Release PR from `dev` to `main`: version bumped and the `vX.Y.Z` tag is
      planned for after merge.
- [ ] Added myself to [CONTRIBUTORS.md](../CONTRIBUTORS.md) exactly as I want
      to be credited, or I prefer not to be listed.
- [ ] Public capabilities are wired through core, HTTP, CLI, dashboard and
      docs, or the layer left out is named above.
- [ ] Schema, settings or public-route changes include their migration,
      settings metadata, feature-matrix update and end-to-end coverage.
- [ ] No secrets, tokens, cookies, private host paths, local state or private
      research notes are included.
- [ ] Anything adapted from a reference has its licence and provenance
      recorded (see the licence boundary in CONTRIBUTING.md).
