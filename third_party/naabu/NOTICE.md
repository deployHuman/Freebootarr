# naabu

- Project: naabu
- Version: 2.8.0
- Copyright: ProjectDiscovery, Inc.
- Licence: MIT (see [LICENSE.md](LICENSE.md))
- Source: <https://github.com/projectdiscovery/naabu>
- Assets:
  - `naabu_2.8.0_linux_amd64_musl.zip` — sha256 `1f03d72ba77b72fd48d603c3e151c2eb83dbf770c5a79fd08e3ed6ac37b767d9`
  - `naabu_2.8.0_linux_arm64_musl.zip` — sha256 `60b65b3e74943ea9264eacf562365cfb92780fb258e7ebb5853f22ae2fafcf84`

The binary is downloaded at image-build time when `WITH_NAABU=1`, copied into
the image with this notice, and invoked as a separate process. No upstream
source is copied into this repository.
