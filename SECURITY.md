# Security Policy

## Supported versions

The latest release on npm.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub:
[Report a vulnerability](https://github.com/thembalawi/dobun/security/advisories/new).

Please do not open a public issue for a security report. You get a response within a week.

## What counts

- A task running with another environment than the one dobun printed or resolved.
- A secret value reaching a log, a report or an error message that should have masked it.
- A way to make dobun, a git hook it installed or the CI workflow it wrote run code the project did not declare.
