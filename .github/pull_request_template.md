## Summary

<!-- One short paragraph: what changed and why. Link the issue if there is one.
     Release PRs from dev to main must name the version bump and the vX.Y.Z tag
     that will be created after merge. -->

## What changed

<!-- Bullet the user-visible behaviour and the layers touched (core, HTTP,
     CLI, dashboard, docs). Name anything deliberately left out and why. -->

## Validation

<!-- CI runs `npm run typecheck`, `scripts/check-drift.sh`, `npm run lint`,
     `npm run build` and `npm test`. List the exact commands you ran locally and
     their results; say what you could not run. See
     CONTRIBUTING.md#opening-a-pull-request. -->

- [ ] `npm run typecheck` (also run by CI)
- [ ] `scripts/check-drift.sh` (also run by CI; includes release version checks)
- [ ] `npm run lint` (also run by CI) — result:
- [ ] `npm run build` (also run by CI) — result:
- [ ] Tests via `scripts/test-safe.sh` or `npm test` (also run by CI) — files and result:
- [ ] Container smoke / deploy check — result:
- [ ] Not run (explain why):

## Screenshots or UI evidence

<!-- For UI changes: a short description or redacted screenshot/demo. Never
     include tokens, cookies, private host paths or personal data. -->

## Deployment and migration notes

<!-- Settings, schema migrations, breaking API/CLI changes or rollback notes.
     Write "None" when there are none; a file-changing operation should default
     to dry-run. -->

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
