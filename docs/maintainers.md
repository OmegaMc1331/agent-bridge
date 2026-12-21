# Maintainer documentation

How Agent Bridge is developed, tested and released, and the records of what was tested. You do not need these pages to use Agent Bridge.

## Working on Agent Bridge

- [Contributing](../CONTRIBUTING.md): building, developing, checks and guidelines
- [Architecture](architecture.md): how the pieces fit
- [Testing](testing.md): what to run, and what each suite covers
- [Runtime qualification](runtime-qualification.md): the long scenarios (`S-01` to `S-16`), and how to run them
- [Release process](release-process.md): versions, tags, the release workflow and its checks
- [Installer transactions](installer-transactions.md): locks, recovery and guarantees of the installers
- [Security policy](../SECURITY.md): supported versions and private reports

## Migrations

What each version changed in the data of the one before. To update today, follow [updating](installation.md#updating).

- [To v0.2.0](migration-v0.2.0.md), from v0.1.0
- [To v0.3.0](migration-v0.3.0.md), from v0.2.x
- [To v0.4.0](migration-v0.4.0.md), from v0.3.0
- [To v0.5.0](migration-v0.5.0.md), from v0.4.0

Later versions, up to v1.0.1, keep the database schema of v0.5.0.

## Releases and qualification

> **These are records.** They say what was true and tested at the time, and are not updated. Some name defects fixed since. Do not rewrite them: add a new record instead. What is supported today is in [platform and browser support](platform-support.md) and [known limitations](known-limitations.md).

The [delivery report](../DELIVERY.md) covers every release in order, with commits and run numbers. The [changelog](../CHANGELOG.md) says what changed.

| Release | Audit | Qualification and results |
|---|---|---|
| v1.0.1 | | [Delivery report](../DELIVERY.md#v101-clipboard-and-terminal-input-fix-2026-12-21) |
| v1.0.0 | | [Release report](V1.0.0_RELEASE_REPORT.md), with the exceptions accepted for this release |
| v1.0.0-rc.4 | [Audit](v1.0.0-rc.4-audit.md) | [Qualification](v1.0.0-rc.4-qualification.md), [security invariants](v1.0.0-rc.4/SECURITY-INVARIANTS.md), [regression results](v1.0.0-rc.4/REGRESSION-RESULTS.md), [release readiness](v1.0.0-rc.4/RELEASE-READINESS.md), [publication](v1.0.0-rc.4/PUBLICATION.md), [evidence](v1.0.0-rc.4/evidence) |
| v1.0.0-rc.3 | [Audit](v1.0.0-rc.3-audit.md) | [Qualification](v1.0.0-rc.3-qualification.md), then [Final Qualification II](FINAL_QUALIFICATION_II.md) ([details](final-qualification-ii)) |
| v1.0.0-rc.2 | | [Qualification](v1.0.0-rc.2-qualification.md), then [Final qualification](FINAL_QUALIFICATION.md) ([details](final-qualification)) |
| v1.0.0-rc.1 | [Audit](v1.0.0-rc.1-audit.md) | [Qualification](v1.0.0-rc.1-qualification.md) |
| v0.5.1 | [Audit](v0.5.1-audit.md) | [Qualification](v0.5.1-qualification.md) |
| v0.5.0 | [Audit](v0.5.0-audit.md) | [Delivery report](../DELIVERY.md) |
| v0.4.0 | [Audit](v0.4.0-audit.md) | [Delivery report](../DELIVERY.md) |
| v0.3.0 | [Audit](v0.3.0-audit.md) | [Delivery report](../DELIVERY.md) |
| v0.2.3 | [Audit](v0.2.3-audit.md) | [Delivery report](../DELIVERY.md) |
| v0.2.2 | [Audit](v0.2.2-audit.md) | [Delivery report](../DELIVERY.md) |
| v0.2.0 | [Audit](v0.2.0-audit.md) | [Delivery report](../DELIVERY.md) |

An audit describes the version before the release, and what the release fixed.

## Detailed records

Guides that held test results were shortened. Their full text, as it was in v1.0.1, is kept here:

- [Agent qualification record](agent-qualification-record.md): each agent and adapter, version by version
- [Platform qualification record](platform-qualification-record.md): what ran on each system and browser
- [Testing record](testing-record.md): every scenario, with past results
- [Measurements](measurements): raw performance results
