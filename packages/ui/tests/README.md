# UI tests

`node:test` via `tsx`, with `jsdom` + `@testing-library/react` for interaction.
`dom.ts` must be imported first: React and the testing library read `window`
when they are evaluated.

```bash
npm test --workspace @freebootarr/ui
```

Each file runs in its own process. jsdom keeps handles past a finished file, and
a shared runner then waits on them.

## Cap the heap, never the address space

```bash
NODE_OPTIONS=--max-old-space-size=800 timeout -s KILL 120 \
  npx tsx --test --test-force-exit --test-timeout=20000 tests/<file>
```

`ulimit -v` limits **virtual** size. A plain `node` process reserves ~1.3 GB of
address space and uses ~40 MB of RAM, so a virtual cap makes the runner hang
silently — no output, flat RSS, and `--test-timeout` never fires. That trap cost
two rounds of misdiagnosis here; use `--max-old-space-size`, which V8 enforces
against the heap it actually uses, or a cgroup limit (`mem_limit` in compose).

## Never compare a DOM node with `assert.equal`

```ts
assert.equal(node, null)          // on failure: inspects to depth 1000
assert.ok(node === null)          // 0 ms
```

A React-owned jsdom node carries `__reactFiber$…` and `__reactProps$…` as own
properties, so `node:assert`'s failure message walks the whole fibre tree. One
such assertion took a suite from 114 MiB to **1,860 MiB** and got it killed; the
same assertion written as a boolean threw in 0 ms. Compare primitives, or assert
the boolean.

## Every deferred must settle

A `deferred<Response>()` resolved only on the success path leaves a pending
promise when an assertion fails first, which node:test reports as *"Promise
resolution is still pending but the event loop has already resolved"*. Register
deferreds in the helper and settle any still open in `afterEach`.

## History

Four suites (`settings`, `decisions`, `tags`, `wanted`) were excluded as
"hanging". They were not looping: they failed instantly with `React is not
defined`, a missing import from before the automatic JSX runtime. The hang was
the virtual-size cap above. The `tags` suite was later removed with the tags
feature; the others are re-enabled.
