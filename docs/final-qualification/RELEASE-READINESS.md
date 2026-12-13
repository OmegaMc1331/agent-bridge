# Stable release readiness

The 45 acceptance criteria of the final qualification, worded as given, with their status and evidence. Status: **PASS**, **FAIL**, **PARTIAL**, **NOT TESTED**, **BLOCKED**. A missing proof is never a PASS. Work in progress: statuses are set as the evidence comes in.

| ID | Criterion | Critical | Status | Evidence |
|---|---|---|---|---|
| FQ-AC01 | The published RC.2 source and artifact identities are verified. | Yes | PASS | Tag `v1.0.0-rc.2` object `7cfd537` on `aba9b36`; the seven files and `SHA256SUMS` with the sizes and SHA-256 of [BASELINE.md](BASELINE.md); each run that uses a binary downloads it, checks it against `SHA256SUMS` and prints its SHA-256 and version (`scripts/use-published-binary.sh`) |
| FQ-AC02 | Published RC.1 and RC.2 tags and artifacts remain unchanged. | Yes | PASS | `git ls-remote`: `v1.0.0-rc.1` → `e9f72b0`/`96005b4`, `v1.0.0-rc.2` → `7cfd537`/`aba9b36`, `v0.5.1` → `5ff067b`/`97f35cc`; every file of both releases has the size and SHA-256 recorded at its publication; both still pre-releases |
| FQ-AC03 | The product feature freeze is preserved. | Yes | PASS | `git diff v1.0.0-rc.2..final-qualification` changes only workflows, scripts, tests, the Playwright configuration and documents; no product file |
| FQ-AC04 | Previous endurance failures are investigated and attributed as far as the evidence permits. | Yes | PASS | [FQ-F03](FINDINGS.md#fq-f03-the-earlier-long-local-runs-were-stopped-by-their-launcher): both attempts stopped by the launching agent session's shell on a laptop low on memory; samples show the daemon steady |
| FQ-AC05 | The qualification harness demonstrates bounded resource usage. | Yes | Pending | |
| FQ-AC06 | A continuous 24-hour endurance campaign completes successfully on the final candidate. | Yes | BLOCKED | No machine for 24 hours in this phase (maintainer's decision; runners stop jobs at 6 h). S-16 defined in [runtime-qualification.md](../runtime-qualification.md#s-16-continuous-stable-release-endurance) with the resources it needs |
| FQ-AC07 | No continuous unbounded product resource growth is observed in qualified workloads. | Yes | Pending | |
| FQ-AC08 | Endurance qualification demonstrates no data corruption or unauthorized access. | Yes | Pending | |
| FQ-AC09 | Terminal input, output and recovery remain correct within documented platform limits. | Yes | Pending | |
| FQ-AC10 | Integration resource limits and SSE authorization remain effective under prolonged load. | Yes | Pending | |
| FQ-AC11 | Codex native qualification is completed where authorized environments permit, or the remaining limitations are accurately documented. | No | Pending | |
| FQ-AC12 | OpenCode does not claim successful completion from ambiguous native events. | Yes | Pending | |
| FQ-AC13 | OpenCode native qualification is completed where authorized environments permit, or its experimental status is accurately documented. | No | Pending | |
| FQ-AC14 | Previously qualified Claude Code integration behaviour remains functional. | Yes | Pending | |
| FQ-AC15 | Antigravity's built-in profile passes its generic runtime and data-preservation regression tests. | Yes | Pending | |
| FQ-AC16 | Antigravity authenticated qualification is completed where authorized environments permit, or its remaining limitations are accurately documented. | No | Pending | |
| FQ-AC17 | Native agent qualification across operating systems is attempted and the advertised support matches the evidence. | Yes | Pending | |
| FQ-AC18 | Agent authentication, configuration and security policies remain native and unchanged by the product. | Yes | Pending | |
| FQ-AC19 | No unsupported agent semantic capability is advertised. | Yes | Pending | |
| FQ-AC20 | WebKit N-07 is investigated and does not leave an unresolved serious defect in a configuration advertised as supported. | Yes | Pending | |
| FQ-AC21 | WebKit N-12 and renderer fallback behaviour are qualified. | Yes | Pending | |
| FQ-AC22 | Native Safari qualification is completed, or the remaining coverage gap and support restrictions are explicitly documented. | No | Pending | |
| FQ-AC23 | Essential keyboard-only user workflows remain functional. | Yes | Pending | |
| FQ-AC24 | Automated accessibility regression checks pass within their documented scope. | Yes | Pending | |
| FQ-AC25 | Manual assistive-technology qualification and its coverage limitations are accurately documented. | No | Pending | |
| FQ-AC26 | Public API, adapter protocol and SDK stability classifications are coherent and documented. | Yes | Pending | |
| FQ-AC27 | OpenAPI and actual daemon responses agree within the public contract. | Yes | Pending | |
| FQ-AC28 | SDK backward and forward compatibility claims are tested. | Yes | Pending | |
| FQ-AC29 | All applicable critical historical regression requirements remain satisfied. | Yes | Pending | |
| FQ-AC30 | S-14 and S-15 are requalified against RC.2 on all five distribution targets. | Yes | Pending | |
| FQ-AC31 | The final security and dependency audit is completed. | Yes | Pending | |
| FQ-AC32 | No unresolved applicable critical or serious release-blocking vulnerability remains. | Yes | Pending | |
| FQ-AC33 | Git safety and worktree protection remain effective. | Yes | Pending | |
| FQ-AC34 | Data maintenance, deletion and recovery preserve unrelated user data. | Yes | Pending | |
| FQ-AC35 | Published binary checksums and provenance are verified. | Yes | Pending | |
| FQ-AC36 | Installation and upgrades are qualified on the five distribution targets. | Yes | Pending | |
| FQ-AC37 | Historical data migration and the documented downgrade procedure remain functional. | Yes | Pending | |
| FQ-AC38 | Published SDK packages are usable from external consumer projects. | Yes | Pending | |
| FQ-AC39 | The default public installers still select v0.5.1 rather than a prerelease. | Yes | Pending | |
| FQ-AC40 | Performance differences are investigated and accurately documented. | Yes | Pending | |
| FQ-AC41 | No unresolved release-blocking product defect remains in the advertised stable support scope. | Yes | Pending | |
| FQ-AC42 | Platform and agent support statements match the available evidence. | Yes | Pending | |
| FQ-AC43 | All new commits comply with the requested Git attribution rules. | Yes | PASS | Every commit of `final-qualification` since `0f89ab2`: author and committer OmegaMc1331 with the account's no-reply address, no `Co-authored-by` or tool mention (checked with `git log --format='%an %ae %cn %ce %B'`) |
| FQ-AC44 | The final qualification report is complete, traceable and based on actual evidence. | Yes | Pending | |
| FQ-AC45 | The stable release is not published without separate maintainer authorization. | Yes | PASS | No release, tag or package published in this qualification; `releases/latest` is v0.5.1 |
