# Security

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security → Advisories) on this repository
instead of opening a public issue. Include steps to reproduce and the `APP_MODE` you were running.

Out of scope: problems that only exist in `APP_MODE=local` while the API is bound to `127.0.0.1` (the default). Local mode trusts
whoever can reach the port by design. Run `APP_MODE=public` for anything reachable from the internet.
