# worthit RFCs

An RFC here is a short design for one open decision: something that needs a decision before code or
sets a public contract (a data field, a command, a file the store keeps, what leaves the machine).
Work that is already scoped as an issue ships as a plain fix and needs no RFC.

## Status values

| Status | Meaning |
|---|---|
| Draft | A proposal open for the owner's decisions before it can be scheduled. When the owner answers its questions it becomes Queued, or Accepted if it is scheduled at once. |
| Queued | Written, not yet in delivery. Its open questions wait for the owner. |
| Accepted | Scheduled by the owner, with no delivery merged yet. |
| In delivery | Accepted, with some deliveries merged and the rest still open. |
| Delivered | Every delivery merged. Kept as the record of the design. |
| Parked | Not scheduled. It keeps its number. |
| Superseded | Replaced by a later RFC or owner decision, named in its Status. |

## Process

1. An RFC lands as docs only. Every commit in its PR is typed `docs` (`docs(rfcs): ...` for the RFC
   itself), so the merge cuts no release.
2. The owner schedules it and answers the questions that block it. It moves to Accepted.
3. Each delivery is one issue and one PR that closes it. A delivery is small and complete for the person
   running `npx worthit` at merge. Its PR names the RFC ("RFC 0002") in the title or the description.
4. When the first delivery merges the RFC is In delivery; when the last one merges, Delivered. The status
   line names the PRs, and its date is the date of the last merged change.

Milestones are named for an outcome a person can feel, never for a version: every merge that ships code
cuts a release, so a version number says nothing about what a person gets.

## Index

| # | Title | Status |
|---|---|---|
| [0001](0001-how-worthit-ships.md) | How worthit ships | In delivery, 2026-11-14 (#1: versions and releases; #43: tests on fixture data; deliveries 2-3 open) |
| [0002](0002-retire-a-machine.md) | Retire a machine | Delivered, 2026-11-15 (#62: `worthit hosts`, `hosts retire` / `unretire`, the proof rule, `machines_retired`, the fixture case) |
| [0003](0003-weekly-checkpoint.md) | The weekly allowance checkpoint | Delivered, 2026-11-15 (#56: `worthit weekly`, the `weekly` table, exit codes, fixture cases) |
| [0004](0004-project-stats.md) | Per-project and per-model delivery | In delivery, 2026-11-16 (delivery 1 shipped: #117; delivery 2 shipped: #127; history not scheduled) |
| [0005](0005-day-week-month.md) | Day, week and month: views and the game | Accepted |
| [0006](0006-extra-source-roots.md) | Extra source roots | In delivery, 2026-11-18 (delivery 1a: #147 the fixture, #153 registering roots; reading them is open, #145) |
| [0007](0007-scan-errors-and-unpriced-models.md) | Scan errors and unpriced models | Delivered, 2026-12-03 (#158) |
| [0008](0008-workload-export.md) | Export an inference workload | Queued |
| [0009](0009-repair-saved-day-data.md) | Repair saved day data after a fix, with provenance | In delivery (#208 and #266 built; #195, #184 and #214 open) |
| [0010](0010-delivery-evidence-cache.md) | Keep delivery evidence for merged PRs between runs (amends 0004) | Delivered, 2026-12-10 (#265: `pr_evidence`, the cache rules and the audit line; #268: `projects.delivery.coverage.evidence`) |
| [0011](0011-one-usagemeter.md) | One usagemeter | Queued |
| [0012](0012-worthit-flow.md) | worthit flow: where lead time went and what to change today | Queued |
