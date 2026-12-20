# The documentation map

A document belongs to exactly one kind, and that is what stops the same conclusion
living in three places and being true in one.

| Kind | Home | Lifetime | Read it when |
| --- | --- | --- | --- |
| **Orientation** | [../README.md](../README.md), [../packages/README.md](../packages/README.md), `packages/*/README.md` | true until the shape changes | first, and when you need to run something |
| **Rules** | [../CONTRIBUTING.md](../CONTRIBUTING.md) | permanent | before the first edit |
| **Conclusions** | [reference/](reference/) | true until the code changes — then *fix the note in the same commit* | designing anything |

## The directories

### `reference/` — current behaviour

One file per **subject**, not per finding. A subject file answers the question that
made us look, in a form we can implement from. Its index is
[reference/README.md](reference/README.md) and every file has a row there.

- **Describe the invariant, not the fix.** A review lists findings; what survives is
  the rule — a bound, a refusal, a reason — and that belongs in the subject note it
  protects.
- **No file per change.** If a subject file already answers the question, add a
  section there instead.
- **Cite the symbol, not the line.** `import/plan.ts` (`planImport`) survives a
  split; `plan.ts:448-459` does not.

## Adding a document

Ask which kind it is, then:

- **a conclusion** → a row in `reference/README.md` and a file named after the
  subject. If a subject file already answers it, add a section there instead.
- **a rule** → `CONTRIBUTING.md` or the relevant package README, and nowhere
  else.

`scripts/check-drift.sh` enforces that every reference file has an index row and
every relative markdown link resolves. The rest is the habit above.
