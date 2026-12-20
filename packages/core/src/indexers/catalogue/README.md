# Indexer catalogue

`entries.json` is a **factual directory of indexers**, not a definition corpus.

Every entry may contain only facts a directory could list: a display name, a
stable id, public domain names, whether the site is torrent or usenet, its
privacy class, which media it indexes, coarse categories, whether it speaks a
standard API or would need a site-specific definition, and an optional factual
note.

It deliberately contains **no** login recipe, form field, selector, regex,
request path, API path, category-id mapping, cookie, key or scrape instruction.
Those belong to a definition, and definitions are a separate licensing and
governance decision.

Compiled independently from public knowledge of the tracker ecosystem and the
Torznab/Newznab protocol documentation. No third-party definition file was
opened, copied or transcribed. `entries.json` is strict JSON and therefore
cannot carry this notice itself — this file sits beside it so the provenance
travels with the data.

- Sort order: by `id`.
- `domains: []` means we are not confident of a current domain. A wrong link is
  worse than none.
- `kind: "definition-required"` means the UI must say the site needs a
  definition before it can be used. An entry graduates to `torznab`/`newznab`
  once a standard-API endpoint exists for it (and then it must carry a domain).

Add an entry in id order, keeping every field factual.
