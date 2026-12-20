# Service icon notices

These icons are the projects' own marks, bundled here only to identify the
running service in Freebootarr's discovery and setup UI. Each icon remains the
property of its project and is used under the licence named below. These are
static files shipped with the UI: the server does not fetch or cache any icon at
runtime.

All bundled assets were retrieved on 2026-12-07 from the project's own repository
or official distribution. No icon packs, logo aggregators or fair-use files were
used.

Each mark is shown beside the service's name only to identify the instance the
scan found — nominative use, nothing more. The files are unmodified, are not used
as Freebootarr's own branding, and the licence below records where each came from.
Assets whose upstream licence cannot be combined with this project's
AGPL-3.0-only terms are not bundled: the UI asks the service itself for its
favicon and falls back to a monogram when that is unavailable.

## Bundled

| id | label | file | source | SPDX licence |
| --- | --- | --- | --- | --- |
| transmission | Transmission | transmission.svg | <https://raw.githubusercontent.com/transmission/transmission/main/icons/hicolor_apps_scalable_transmission.svg> | GPL-2.0-or-later |
| sabnzbd | SABnzbd | sabnzbd.svg | <https://raw.githubusercontent.com/sabnzbd/sabnzbd/develop/icons/logo-arrow.svg> | GPL-2.0-or-later |
| qbittorrent | qBittorrent | qbittorrent.svg | <https://raw.githubusercontent.com/qbittorrent/qBittorrent/master/dist/unix/menuicons/scalable/apps/qbittorrent.svg> | GPL-2.0-or-later |
| sonarr | Sonarr | sonarr.svg | <https://raw.githubusercontent.com/Sonarr/Sonarr/develop/frontend/src/Content/Images/logo.svg> | GPL-3.0 |
| radarr | Radarr | radarr.svg | <https://raw.githubusercontent.com/Radarr/Radarr/develop/frontend/src/Content/Images/logo.svg> | GPL-3.0 |
| lidarr | Lidarr | lidarr.svg | <https://raw.githubusercontent.com/Lidarr/Lidarr/develop/frontend/src/Content/Images/logo.svg> | GPL-3.0 |
| prowlarr | Prowlarr | prowlarr.svg | <https://raw.githubusercontent.com/Prowlarr/Prowlarr/develop/frontend/src/Content/Images/logo.svg> | GPL-3.0 |
| readarr | Readarr | readarr.svg | <https://raw.githubusercontent.com/Readarr/Readarr/develop/frontend/src/Content/Images/logo.svg> | GPL-3.0 |
| seerr | Seerr / Jellyseerr / Overseerr | seerr.svg | <https://raw.githubusercontent.com/seerr-team/seerr/develop/public/os_icon.svg> | MIT |

Note on Transmission: the repository's `COPYING` permits redistribution under
GPLv2, GPLv3 or any future licence endorsed by Mnemosyne LLC.

## Skipped

| id | reason |
| --- | --- |
| aria2 | No icon, logo or image asset exists in `aria2/aria2` or its official site repository `aria2/aria2.github.io`. With no asset there is no licence to verify. |
| deluge | The upstream SVG declares CC-BY-SA-2.0 (Jakub Steiner, Tuomas Kuosmanen), which cannot be combined with this repository's AGPL-3.0-only terms. The UI uses the service's own favicon, then a monogram. |
| emby | The upstream asset is GPL-2.0, which cannot be combined with this repository's AGPL-3.0-only terms. The UI uses the service's own favicon, then a monogram. Emby is recognised by the shared Jellyfin probe and its integration id, not by a separate catalogue entry. |
| jackett | The upstream asset is GPL-2.0, which cannot be combined with this repository's AGPL-3.0-only terms. The UI uses the service's own favicon, then a monogram. |
| jellyfin | The upstream asset is GPL-2.0, which cannot be combined with this repository's AGPL-3.0-only terms. The UI uses the service's own favicon, then a monogram. |
| kodi | The upstream asset is GPL-2.0, which cannot be combined with this repository's AGPL-3.0-only terms. The UI uses the service's own favicon, then a monogram. |
| plex | The upstream asset is GPL-2.0, which cannot be combined with this repository's AGPL-3.0-only terms. The UI uses the service's own favicon, then a monogram. |
| rtorrent | `rakshasa/rtorrent` contains no icon, logo or image asset, so no licensed mark is available. |
