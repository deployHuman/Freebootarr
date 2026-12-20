# Shipped site definitions

One JSON document per site, authored here in our schema.

**These are not a copy of anyone's definition corpus.** Each file was written by
reading the facts a site's page structure exposes — the login form's field names,
the search path, the response shape, the category ids — and expressing them in
our own fields. The licence rule that permits this is in
[the licence and provenance rules](../../../../../CONTRIBUTING.md#licence-and-provenance)
("Page structure is a fact, not expression").

| Sites | Facts learned from | Verified |
| --- | --- | --- |
| `torrentleech.json` | The site's public login page (fetched once) and its own JSON search | **Live**: login + search returned real releases |
| 77 `*-api` style files (UNIT3D) | Each site's own reference definition: `id`, `name`, `type`, `links[0]`, `caps.categorymappings`, and the `/api/torrents/filter` request shape | Validated and checked against its reference; **not** live-tested (no account). Four hosts probed with an invalid key answer 401, which is the endpoint and header being right |
| 8 hand-authored files — `byrutor`, `anthelion-api`, `hdforever-api`, `alabala-api`, `amigosshare`, `swarmazon-api`, `ultrabits-api`, `flood` | Each site's own reference definition and the JSON shape it returns | Validated; **not** live-tested |

The UNIT3D family shares one API shape: `GET /api/torrents/filter?name=…` with
`Authorization: Bearer <key>`, answers `data[].attributes`, and maps
`category_id` through the site's own category list. Each file still carries its
own base URL and category map, read from that site's facts.

## Choosing one in the app

Every file here is offered in the type picker of the Indexer step (and the
Indexers page) under its site name — type three letters, pick it, fill in the one
credential its form asks for. Nothing is installed or copied: the row stores the
definition id and the adapter reads the shipped document.

To override a site's facts locally, store an edited copy under the same id
(`POST /api/definitions`); the stored file wins over the shipped one.

## Adding one

1. Learn the site's facts: the login form's `action` and field names, the search
   path and its parameters, the response shape, and the row field that carries
   each of title, link, size, time, category and seeders.
2. Write it in our schema (versions in
   [indexer-definitions.md](../../../../../docs/reference/indexer-definitions.md)).
3. Add a test that reads the file and validates it, and a row test against a
   fixture response, so a schema change cannot silently rot the file.
4. Record in this table where the facts came from.
