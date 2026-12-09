## What this changes

<!-- What the change does and why. Link the issue it addresses, if any. -->

## How it was checked

<!-- The tests added or run, and on which systems. -->

- [ ] `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test --workspace` pass
- [ ] `npm run lint`, `npm run typecheck`, `npm run format:check` and `npm test` pass in `web` (when the interface changed)
- [ ] The documentation describes the new behaviour (when there is one)
- [ ] `CHANGELOG.md` has a line under `Unreleased` (when users would notice)

## Compatibility

<!-- Does this change a public contract (docs/public-contracts.md)? The integration API, the adapter protocol,
     the command line, the SDKs, the profile format or the database schema? If so, say how it follows
     docs/compatibility-policy.md. -->
