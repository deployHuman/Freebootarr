# Security policy

## Supported versions

Freebootarr is pre-1.0. Security fixes land on `main` and in the latest tagged
0.1.x release. Older snapshots do not receive backports.

## Reporting a vulnerability

Do not open a public issue for a suspected vulnerability.

Report it privately through GitHub's vulnerability reporting:
<https://github.com/deployHuman/Freebootarr/security/advisories/new>

Please include the affected version or commit, the steps or payload needed to
reproduce the issue, and the impact you expect. Redact real credentials, API
keys, tokens, cookies, host addresses and library names before attaching logs
or screenshots.

You can expect an acknowledgement and a preliminary assessment, and a coordinated
disclosure once a fix is ready. Credit is offered unless you ask to stay
anonymous.

## Scope

This policy covers the code in this repository: the HTTP API and token guard,
the import and placement pipeline, the plugin manifest and host, the CLI, and
the dashboard's static hosting.

An instance is operated by whoever deploys it. Configuration choices such as
exposing it beyond loopback with the token guard off, a weak or shared token, or
unsafe media-server credentials belong to the operator rather than to this
repository.
