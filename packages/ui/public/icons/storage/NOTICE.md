# Storage icon notices

Icons for the NAS vendors the storage pass can name, shown beside the device's
own name to identify the box the scan found — nominative use, nothing more. Same
rule as [the service icons](../services/NOTICE.md): the vendor's own mark when a
licence can be verified, our own glyph when it cannot, and never an icon pack.

These are static files shipped with the UI; nothing is fetched at runtime.

## Bundled

| id | label | file | source | SPDX licence |
| --- | --- | --- | --- | --- |
| truenas | TrueNAS | truenas.svg | <https://raw.githubusercontent.com/truenas/webui/master/src/assets/icons/custom/truenas-logo-mark-color.svg> | GPL-3.0 |

The TrueNAS mark is unmodified. `truenas/webui` is GPL-3.0, which this
repository's AGPL-3.0 can combine with; the file is listed above so the source
and licence travel with it.

## Skipped

| id | reason |
| --- | --- |
| synology | No Synology repository, package or official distribution carries the DSM mark under a licence that can be verified and combined. Their brand assets are published for press use under guidelines this repository cannot point at, so no file is bundled: the row draws a two-letter chip instead, next to the vendor's name in text. |
| generic | No vendor owns a generic "file server". `file-server.svg` is drawn for this project (AGPL-3.0): two drive bays and a status dot, in the panel's own grey. |
