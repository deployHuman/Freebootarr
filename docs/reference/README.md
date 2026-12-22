# Reference

One file per subject, describing behaviour that exists today. Each file answers a
question in a form you can implement from; when a change makes a sentence wrong,
fix it in the same commit.

Every file in this directory has a row here. New notes are written in our own
words, never as copied code or documentation.

## Setup and operation

| File | Answers |
| --- | --- |
| [first-run.md](first-run.md) | How `GET /api/setup` derives the first-run checks from existing state, and how the wizard composes the existing routes |
| [storage.md](storage.md) | Which already-mounted share looks like which library, and why a name is only a suggestion |
| [path-picker.md](path-picker.md) | How the folder picker filters, pages and suggests a library root: the visibility lists, the language vocabulary and the matching tiers |
| [backup.md](backup.md) | The three backup levels, passphrase encryption, configuration merge semantics and staged full-state restore |
| [settings-transfer.md](settings-transfer.md) | The settings document: overrides only, a merge that is atomic, and the three doors that write it |
| [settings-page.md](settings-page.md) | The Settings page's scope tabs and task pages, how search and the Changed filter work, the one Save model, and how deep links and old category names resolve |

## Privacy, artwork and metadata

| File | Answers |
| --- | --- |
| [direct-providers.md](direct-providers.md) | Every service this instance calls, what each one learns, what is never called, and how that differs from the *arr proxies |
| [online-lookups.md](online-lookups.md) | The three online credentials, the stored-setting-over-environment precedence, and how a saved key takes effect without a restart |
| [encryption.md](encryption.md) | The key that seals stored credentials: where it lives, the envelope, rotation without data loss, and what it does and does not defend |
| [artwork.md](artwork.md) | How a poster is found: sidecar, embedded, then cached provider image, and why only a reference is stored |
| [artwork-cache.md](artwork-cache.md) | Where cached covers live, why they are content-addressed, how the bounds and prune work, and why the library stays untouched |
| [subtitles.md](subtitles.md) | The provider-agnostic subtitle port, OpenSubtitles credentials, sidecar naming, after-import fetching and undo |

## Search and downloads

| File | Answers |
| --- | --- |
| [how-a-download-works.md](how-a-download-works.md) | The end-to-end path of one download: what is still external, the stage map, and where each contract lives |
| [sites.md](sites.md) | What a configured search row is (a site), the shapes it can take, and what the page and wizard ask for |
| [indexer-definitions.md](indexer-definitions.md) | The definition schema version 1 admits, every rule the validator enforces and why, and what a definition deliberately cannot do |

## Access and observability

| File | Answers |
| --- | --- |
| [access-and-tokens.md](access-and-tokens.md) | The guard, the four credential forms, the scope vocabulary and what a token records as an actor |
| [notifications.md](notifications.md) | Why one webhook is a leaf, how the forward-only cursor avoids silent drops, and what the off state does |
| [metrics.md](metrics.md) | What a scrape sees, why every number is a count over the record, and how the endpoint borrows the API token |
| [limitations.md](limitations.md) | The non-ready rows of the feature matrix, what exists and what is still missing |
