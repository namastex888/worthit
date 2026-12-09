# RFC 0009: Repair saved day data after a fix, with provenance

| Field | Value |
|---|---|
| Status | Queued |
| Created | 2026-12-09 |
| Issue | #184, #195, #208, #214 |
| Depends on | #24 (the saved unit rule), #44 (a history day is replaced only after a whole-day scan by every machine), RFC 0002 (the proof rule), RFC 0007 (two proof values, the day pricing flags) |

## Proposal in short

Every saved day row and every saved scan records the rules version that counted it. A release that fixes
a count or changes a price adds an entry to a rules list. A saved number older than an entry that affects
it is **unrepaired**. When the logs for that day are still on the machine, the next run recounts it and
replaces it. When they are gone, the number stays, marked unrepaired, and is never compared. A repair
never raises the proof of a number.

## Problem

The store keeps the highest value it has seen for each saved day. `history.json` keeps the per-field
maximum (`src/collect.mjs:822`). `day_provider` and `day_model` upsert with `MAX` (`:881`, `:894`).
`day` keeps `MAX` unless every PR source answered and the day is inside git's 14-day window (`:882`).
This rule exists because tools prune their logs: a rescan can find less than was there. Nothing records
which release or price table produced a number. So a fix that lowers a count, or a lower price, never
reaches days already saved. Day, week and month views then mix old and new numbers.

Saved scan units (`run-keep/*.json`) have the same rule. For each machine, local day and provider, the
unit with the higher API value wins (`core/merge_scans.py:56`). Units feed the plans and leave with the
scan window (`--days`, 21 by default). Day rows feed `days`, months, history and delivery, and are kept
for good. The two surfaces get different repairs below.

| Issue | What was saved wrong | Surface | What a repair changes |
|---|---|---|---|
| #208 | Codex cache writes were counted twice in input before #207, so dollars were too high. | Saved units, and Codex rows in `day_provider`, `day_model`, `history.json` | A fresh unit replaces an older-rules unit instead of competing on value. Codex day rows are recounted once. |
| #195 | Merged PRs were counted twice before #176's de-duplication. `MAX` keeps that count while any PR source does not answer, and for good after 14 days. | `day.prs`, `history.json` `prs` | The day is recounted from the stored, de-duplicated PR rows that delivery counts. |
| #214 | A Claude request booked as `unknown` on one day is counted again when its modeled copy lands on another day. | Saved Claude units, and the day rows they fed | A saved unit drops every request the fresh scan already holds. Needs request identity on saved units. |
| #184 | A raised price re-prices saved days upward; a cut never reaches them. Days mix two price tables. | `api_usd` in `day_provider`, `day_model`, `history.json` | Days whose logs remain are re-priced with the current table. Every day says which table priced it. |

**#184 is included.** Its expected result is that a reader can tell a price change from a usage change.
The stamp that tells a fixed count from an old one does the same for prices, at no extra cost. One limit:
day rows hold output tokens and dollars only, with no input or cache split. Re-pricing therefore needs the
logs. A day without logs keeps the dollars of its old table and says so.

## 1. An over-count is not a floor

A floor means "at least": the true value is this number or higher. A day saved before a fix that lowers
it can be higher than the truth. It is not a floor, and calling it "at least" would be false.

Until it is repaired, the output calls such a day **unrepaired**:

- `worthit days`, the `month` view and `months[]` rows carry `unrepaired`: the list of rules that the
  period's saved rows predate, as `{ rule, issue, kind }` (`kind` is `count` or `prices`). Empty when none.
- `worthit days` prints on stderr: `worthit days: rows marked unrepaired were counted before a later fix
  and may be too high`. The dashboard and the day, week and month views write "older count".
- An unrepaired period is never compared: no change percentage, no best, no cost per feature.
- `proof` keeps its two values (RFC 0007). `unrepaired` is a separate flag, never a third proof value.

## 2. Provenance

**The rules list.** `core/rules.json` ships with worthit. Each entry is one fix or price change:
`{ "version": 3, "issue": 208, "kind": "count", "providers": ["codex"], "tables": ["day_provider",
"day_model", "history", "units"], "from": null }`. `kind: "prices"` adds `models`. `from` limits the entry
to days on or after a date. A release that changes how a stored number is counted, or changes
`core/prices.json`, adds an entry with the next version. Most releases add none, so most releases repair
nothing. Delivery 1 adds the entries for #208 (fixed by #207) and #195 (fixed by #176). Deliveries 4
and 5 add theirs.

A saved number is **stale** when an entry has a higher version than its stamp and matches its table,
provider, model and day. A row with no stamp reads as version 0, older than every entry.

**The stored fields.** This is a public contract.

| Where | Field | Meaning |
|---|---|---|
| `day_provider`, `day_model`, `day` | `rules_version INTEGER` | The rules version of the run that wrote the row's values. `NULL` (older stores) reads as 0. |
| same tables | `rules_check TEXT` | A short hash of the row's values and `rules_version`. A row whose check does not match reads as 0. |
| `history.json`, each `days[<day>]` | `rules` | Same as `rules_version`. A missing key reads as 0. |
| `run-keep/*.json` | `rules_version` | The rules version of the scan. Missing reads as 0. |
| `run-keep/*.json`, each unit | `request_keys` | Short hashes of the tool's request ids (delivery 4). Missing means unknown identity. |
| scan output, per machine and tool | `logs_from` | Last-write time of the oldest log file the tool still keeps. Used by the repair rule. |
| `meta` | `store_schema_version` | Becomes `2`. |

Each table keeps its own day basis: `day_provider`, `day` and `history.json` use local days, `day_model`
uses UTC days. A `history.json` day is stale when any `day_provider` row or the `day` row of the same local
day is stale.

**Older builds and this store.** Released builds name their insert columns. They see store version 2,
warn and keep writing (`src/collect.mjs:852`). Their `MAX` upsert can raise a repaired row and leave its
stamp in place. `rules_check` catches that: the values no longer match the check, so the row reads as
version 0 and is repaired again. Older builds rewrite a scanned `history.json` day without `rules`, and a
saved scan without `rules_version`, so both read as 0 too. No older write can pass for a repaired number.

**What agents read.** In the delivery PRs, `worthit schema` and `skills/worthit/SKILL.md` describe
`rules_version`, `rules_check`, `rules`, `request_keys`, `logs_from` and `unrepaired` with the meanings
above. These lines change in the same PRs:

- SKILL "Stored usage never decreases on rescan … Later price cuts or dedupe fixes cannot lower days
  already stored", and the `history.json` rule above it, become the repair rule in section 3.
- SKILL `machines_retained`: an older-rules unit is replaced, not compared.
- RFC 0007 section 3, `day_provider` and `day_model` rows: `MAX` applies only between rows of the same
  rules version.

## 3. The repair rule

**Day rows.** On a run, each stale row is recounted from the logs with the current rules. The recount
replaces the row, values and stamp together, when all of these hold:

1. The scan covers the whole day, on that table's day basis.
2. Every machine answered, as #44 requires for replacing a history day: no machine missing, none left out.
   A retired machine's frozen scan counts for the days it holds (RFC 0002).
3. The recount is not lower, or the logs are still there. The logs of a day are still there when each
   answering machine has a `logs_from` before the day starts. This assumes tools prune whole log files,
   oldest first. A tool that does not report `logs_from` fails the test.

Otherwise the row keeps its value and its old stamp, and stays unrepaired. Between rows of the same rules
version, `MAX` still applies, so pruned logs never lower a day.

**When the logs are gone, keep the row and flag it.** The old value is the only record of that day.
Dropping it would turn a real day of work into zero: wrong the other way, and not even a floor. The flag
keeps it out of every comparison and tells the reader why.

**Merged PRs (#195).** PR counts do not come from logs. A stale `day` row is recounted with delivery's
count path (`pr_kind` and the usagemeter rows, de-duplicated at count time, `src/collect.mjs:570-605`).
The recount replaces the row when the day is inside the 12 weeks `pr_kind` keeps and every PR source's
saved watermark (`gh_kind_fetched_ms:<user>`, `forge_fetched_ms:<id>`) is past the day's end. An older
day stays unrepaired.

**Saved units.** In `core/merge_scans.py`, before the #24 comparison:

- A saved unit drops every request whose `request_keys` appear in any fresh unit, on any day (#214).
- A stale saved unit never competes on value. A fresh unit for the same key replaces it (#208).
- A stale saved unit with no fresh unit is left out of the plan, and the plan is a floor. Leaving it out
  gives "at least"; keeping it could overstate. The run names the machine and days, as `machines_retained`
  does today. Saved units leave with the scan window, so this lasts one window after an upgrade.

**How far back.** A run scans `--days` back (21 by default). After a release adds an entry, the first run
widens its scan once to the oldest stale day, up to a limit (question 2). Older days stay unrepaired.

**A repair never raises proof.**

- `plan_value`, `weeks/ledger.jsonl`, `weeks/<date>/report.json` and `weekly` checkpoints are
  observations of their own run. A repair never rewrites them, and never makes a past week measured.
- A partial recount never replaces a row, so a repair can never turn partial evidence into a complete one.
- `has_unpriced` keeps `MAX` until question 1 is answered. A repair never clears a 1 on its own.

**What a run reports.** One `warnings` line and one audit note per repair:
"recounted N days for rule 3 (#208, count)" or "re-priced N days for rule 5 (prices: <models>)".

## 4. Deliveries

Each delivery is one issue and one PR, complete for the person at merge, in this order. Delivery 3
depends only on delivery 1.

| # | Issue | Delivery | Fixture that proves it |
|---|---|---|---|
| 1 | New issue, filed on acceptance | `core/rules.json`, the stamps, `rules_check`, store version 2, `unrepaired` in `days`, months and the views, no comparison of unrepaired periods. No repair yet. | `day-provenance`: a legacy store reads as version 0. Rows a rule affects are marked unrepaired, others are not. New writes are stamped. An older-build `MAX` upsert breaks the check and the row reads as 0. |
| 2 | #208 | The repair rule for day rows and saved units, `logs_from`, the widened first scan. | `codex-cache-write-repair`: logs present and every machine answered, so the day is lowered and stamped. Logs pruned, so it is kept and unrepaired. One machine missing, so it is kept. A stale saved unit is replaced by the fresh one, and the plan is not a floor because of it. |
| 3 | #195 | PR recount from the stored rows and watermarks. | `days-merged-prs-repair`: a `day.prs` saved too high, a run where one source did not answer, watermarks past the day. `days`, `git.prs_per_day` and delivery agree. A day older than 12 weeks stays unrepaired. |
| 4 | #214 | `request_keys` on saved units, and the drop before comparison. | `claude-moved-request`, the synthetic case from #214: an `unknown` booking on day 1 and its modeled copy on day 2 count once. Usage whose log is really gone is still kept. A legacy unit follows question 3. |
| 5 | #184 | `kind: "prices"` entries. A check in `make check` fails when `core/prices.json` changes without a new entry. | `price-cut-repair`: after a price cut, days with logs are re-priced lower and stamped. Days without logs stay unrepaired with `kind: prices`. |

Deliveries 2 and 3 update the fixtures that pin today's `MAX` rule (`keep-saved-days`,
`history-scan-coverage`, `day-model-complete-day`, `days-merged-prs-match`) for stale rows only. Rows of
the current rules version keep their current cases.

## Questions for the owner

1. **May a complete recount clear `has_unpriced`?** #208's comment: a day flagged 1 before a model was
   priced stays 1 after a rescan prices every row, so the model mix withholds that day. Recommended: yes,
   only when the recount replaces the row under section 3. Dollars and flag then come from one complete
   recount. A partial recount, or a row of the same rules version, keeps `MAX`.
2. **How far back may the first run after a new entry scan?** A wider scan costs time on every machine,
   once. Recommended: automatic, up to 90 days, with progress shown. The alternative is a command
   (`worthit repair --since <date>`) that the person runs.
3. **What happens to saved Claude units without `request_keys`?** #214 shows a moved request and a really
   lost one look the same without identity. Recommended: treat them as stale, as in section 3 (left out,
   plan a floor) for one scan window. The alternative keeps them as today: a request can count twice
   while the plan is still called a floor.
