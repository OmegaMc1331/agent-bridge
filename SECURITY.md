# Security policy

Agent Bridge gives a web page control over terminals that can run anything your user account can, so security reports are taken seriously.

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x | Yes |

Fixes are released as new patch versions; please update to the latest one.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability** (<https://github.com/OmegaMc1331/agent-bridge/security/advisories/new>).

Include what you can of:

- the version (`agent-bridge --version`), operating system and browser;
- what an attacker needs (a web page the user visits, another local user account, network access, …);
- steps to reproduce, or a proof of concept;
- the impact you expect.

You should get a first answer within 7 days. Once the issue is confirmed, a fix and an advisory are prepared together with you, and you are credited unless you prefer otherwise.

## Scope

In scope, for example:

- a web page, another website or another machine reaching the API, a terminal or the event stream;
- getting around the Host, Origin or token checks, the Content Security Policy or the sign-in flow;
- tokens, launch codes, terminal content or environment secrets leaking into logs, URLs, files or other users' reach;
- running a program or arguments other than those in the profile, including through `.cmd` launchers, `PATH` lookup, Git or crafted repositories;
- processes surviving a stop that Agent Bridge claims to clean up;
- path traversal or file disclosure through the static files, the folder picker or projects.

Out of scope: software already running under the same user account (it can read the data directory directly), what the agents themselves do with the permissions you grant them, and denial of service by the local user against their own instance.

The threat model and the protections are described in [docs/security.md](docs/security.md).
