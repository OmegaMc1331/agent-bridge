# Release process

How a version of Agent Bridge is prepared, qualified and published. Every release so far followed it; the [v1.0.0-rc.1 qualification](v1.0.0-rc.1-qualification.md) is the latest example.

## Versions

- The version is set once, in `[workspace.package]` of `Cargo.toml`, and copied to `web/package.json`, `sdk/typescript/package.json` and `SDK_VERSION` in `sdk/typescript/src/client.ts`. `cargo update --workspace` refreshes `Cargo.lock`; `npm version --no-git-tag-version <version>` the two npm packages.
- A pre-release has a SemVer suffix: `1.0.0-rc.1`. The release workflow publishes any version with a `-` as a GitHub pre-release that is never marked latest. Installers keep installing the latest stable release by default ([installation](installation.md#pre-releases)).
- The integration API, the adapter protocol, the profile format and the manifest have their own versions; a product release changes them only when their contract changes ([compatibility policy](compatibility-policy.md)).

## Branches and tags

1. Work happens on a branch (`release-candidate` for 1.0.0-rc.1 and 1.0.0-rc.2). Nothing is pushed to `main` until the release is qualified.
2. CI runs on the branch (`gh workflow run ci.yml --ref <branch>`), then the runtime qualification (`qualification.yml`), which takes several hours.
3. When everything passes, `main` is fast-forwarded to the branch: `git push origin <branch>:main`. No merge commit, no force push.
4. The release commit is tagged with an annotated tag whose subject is the release title: `git tag -a v1.0.0-rc.1 -m "Agent Bridge v1.0.0-rc.1 — Release Candidate"`, then `git push origin v1.0.0-rc.1`.
5. Published history is never rewritten, a tag is never moved and a published file is never replaced. A problem found after publication is fixed in a new version.

## What the release workflow does

`.github/workflows/release.yml` runs on the tag:

1. Builds the web interface once, then the binary for each target (Windows x64, Linux x64 and ARM64, macOS Apple silicon and Intel), runs it, and packages it with `scripts/package-release.sh`.
2. Runs the macOS Intel build on an Intel Mac.
3. Packages both SDKs (`cargo package`, `npm pack`) and runs them from projects of their own against the new binary (`examples/sdk-consumers/check.mjs`).
4. Runs the installer tests on every system, against the archives just built.
5. Publishes: refuses a tag without a `## [<version>]` section in `CHANGELOG.md`, writes `SHA256SUMS`, attests the build provenance of every archive, and creates the GitHub release with the changelog section as notes, as a pre-release when the version has a suffix. It then checks how the release was published: a pre-release must not be the latest.
6. After publication: downloads the archives and checks their checksums and provenance (`gh attestation verify`); uses the published SDK packages; uses the published release through its integration API; installs it on every system with the public installers (`tests/installers/public.sh`, `public.ps1`). For a pre-release these first install the latest stable release, then the candidate by name, then go back to the stable release with `--allow-downgrade`, on the same data.

The jobs run with `contents: read`; only the publishing job can write to the repository, create attestations or ask for an OIDC token. Actions are pinned to full commit SHAs, each followed by the release it is; Dependabot proposes updates. `dtolnay/rust-toolchain` is pinned to commits of its `stable` and `1.94` branches, which Dependabot does not follow: update those by reading `gh api repos/dtolnay/rust-toolchain/branches/<branch> --jq .commit.sha` and checking the diff.

## Checks before tagging

- CI passes on the release commit on every system: formatting, Clippy, tests, the minimum Rust version, the dependency audit (`cargo audit`, `npm audit`), the installers, the SDKs and the API contract, the end-to-end suite.
- The runtime qualification passes on the release commit, or each difference is explained in the qualification document.
- `CHANGELOG.md` has the section of the version; the audit and qualification documents and `DELIVERY.md` describe what was tested and what was not.
- No crate or npm package is published by this process. The SDKs are attached to the GitHub release; publishing them to crates.io and npm needs a separate decision.

## After publication

1. Wait for the post-publication jobs of the release workflow.
2. Check the release page: title, notes, assets, pre-release flag, the latest release.
3. Record the run numbers in the qualification document and `DELIVERY.md`, and push that to `main`.

If a post-publication check fails, the release stays as published, the failure is recorded, and the fix goes into the next version. When the failure was in a test rather than in the release, fix the test on `main` and run the **Published release** workflow (`.github/workflows/published.yml`) with the tag: it runs the public installer tests of `main` against the release as published, on every system. Its optional `previous` input names an earlier pre-release (`v1.0.0-rc.1` for 1.0.0-rc.2): the tests then install that one by version over the stable release first, upgrade it to the new release, and check that the built-in profiles the new release adds are there, also once back on the stable release.

## Supply chain

- `Cargo.lock` and both `package-lock.json` are committed; builds use `--locked` and `npm ci`.
- The archives are built by GitHub-hosted runners from the tagged commit, and their provenance is attested with `actions/attest-build-provenance`. `gh attestation verify <archive> --repo OmegaMc1331/agent-bridge` checks it.
- Builds are not reproducible bit for bit: the archives were never rebuilt and compared, and nothing removes build paths or times from them. What can be checked is that an archive was built by this repository's workflow from a given commit (the provenance attestation) and that it is the file published (`SHA256SUMS`).
- No software bill of materials (SBOM) is published. The complete list of Rust dependencies and their versions is `Cargo.lock` at the tag, and that of the web interface `web/package-lock.json`; only the web interface's production dependencies are bundled into the binary.
