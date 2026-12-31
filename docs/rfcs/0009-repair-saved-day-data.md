# RFC 0009: Repair saved day data after a fix, with provenance

| Field | Value |
|---|---|
| Status | In delivery: #208 and #266 built as section 5 says; #195 marked, not recounted, as section 6 says; #184 and #214 open |
| Created | 2026-12-09 |
| Issue | #184, #195, #208, #214 |
| Depends on | #24 (the saved unit rule), #44 (a history day is replaced only after a whole-day scan by every machine), RFC 0002 (the proof rule), RFC 0007 (two proof values, the day pricing flags) |

## Proposal in short

Every saved day row and every saved scan records the rules version that counted it. A release that fixes
a count or changes a price adds an entry to a rules list. A saved number older than an entry that affects
it is **unrepaired**. When a run shows, machine by machine, that no log of that day was lost, it
recounts the day and replaces it. Otherwise the number stays, marked unrepaired, and is never compared.
A repair never raises the proof of a number.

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
| #214 | A Claude request booked as `unknown` on one day is counted again when its modeled copy lands on another day. | Saved Claude units, and the day rows they fed | A saved scan drops each model-less booking that the fresh scan holds with a model. Needs request identity in saved scans. |
| #184 | A raised price re-prices saved days upward; a cut never reaches them. Days mix two price tables. | `api_usd` in `day_provider`, `day_model`, `history.json` | Days in the scan window that lost no logs are re-priced with the current table. Every day says which table priced it. |

**#184 is included.** Its expected result is that a reader can tell a price change from a usage change.
The stamp that tells a fixed count from an old one does the same for prices, at no extra cost. One limit:
day rows hold output tokens and dollars only, with no input or cache split. Re-pricing therefore needs the
logs. A day without logs keeps the dollars of its old table and says so.

## 1. An over-count is not a floor

A floor means "at least": the true value is this number or higher. A day saved before a fix that lowers
it can be higher than the truth. It is not a floor, and calling it "at least" would be false.

Until it is repaired, the output calls such a day **unrepaired**:

- `worthit days` rows and `months[]` rows carry `unrepaired`: the rules that the period's saved rows
  predate, as `{ rule, issue, kind }` (`kind` is `count` or `prices`). Empty when none. worthit computes
  it from the rows' stamps and `core/rules.json`. The SQLite `month` view, which cannot read that file,
  gains only `rules_version`: `MIN(COALESCE(rules_version, 0))` over its rows, since `MIN` skips `NULL`.
- `worthit days` prints on stderr: `worthit days: rows marked unrepaired were counted before a later fix
  or price change and are not compared`. The dashboard and the Markdown report write "older count".
- An unrepaired period is never compared: no change percentage, no best, no cost per feature.
  `model_mix` carries `unrepaired` for the two blocks it compares. A rule there nulls `change_pts`; one
  in the current block also nulls `usd_per_m_output`, which then means "older count", not "at least".
- An unrepaired period is not a floor either. Where it also has `has_unpriced` 1, "older count" replaces
  "at least" and `≥` (`src/query.mjs:204`, `src/draw.mjs:212`, `bin/worthit.mjs:304`).
- `proof` keeps its two values (RFC 0007). `unrepaired` is a separate flag, never a third proof value.

## 2. Provenance

**The rules list.** `core/rules.json` ships with worthit. Each entry is one fix or price change:
`{ "version": 3, "issue": 208, "kind": "count", "providers": ["codex"], "tables": ["day_provider",
"day_model", "units"], "from": null }`. `kind: "prices"` adds `models`, and never lists `units`: saved
scans keep tokens and are priced on every run. `from` limits the entry to days on or after a date. A
release that changes how a stored number is counted, or changes `core/prices.json`, adds an entry with
the next version. Most releases add none, so most releases repair nothing. Delivery 1 adds the entries
for #208 (fixed by #207) and #195 (fixed by #176). Deliveries 4 and 5 add theirs. #214's `from` is the
first day a build with #210 could book `unknown`.

A saved number is **stale** when an entry has a higher version than its stamp and matches its table,
provider, model and day. A row without a model (`day_provider`) matches a `models` entry through those
models' providers. A row with no stamp reads as version 0, older than every entry.

**The stored fields.** This is a public contract.

| Where | Field | Meaning |
|---|---|---|
| `day_provider`, `day_model`, `day` | `rules_version INTEGER` | The rules version of the run that wrote the row's values. `NULL` (older stores) reads as 0. |
| `run-keep/*.json` | `rules_version` | The rules version of the run that wrote the scan. Missing reads as 0. Every unit in it has that version: a run never keeps an older-rules unit (section 3). |
| `run-keep/*.json` | `stale_units` | `{ day, provider }` of each stale unit this machine failed the test for, carried from run to run until the day leaves the scan window (section 3). Missing reads as empty. |
| scan output, kept in `run-keep/*.json` | `unknown_bookings` | One record per model-less Claude booking, `{ key, bucket, delta }`: a short hash of the request id, the identity fields of its bucket and the counts it added, including later output raises, as the scanner's own undo does (`core/extract_usage.py:594-616`). Delivery 4. |
| scan output, kept in `run-keep/*.json` | `request_keys` | Short hashes of the Claude requests the scan booked with a model. Delivery 4. |
| `meta` | `store_schema_version` | Becomes `2`. |

`day_provider` and `day` use local days, `day_model` uses UTC days.

**`history.json` follows the tables.** After the store is written, each `history.json` day is rewritten
from it: `out` and `usd` from the sum of that day's `day_provider` rows, `prs` and `commits` from its
`day` row. A field the tables do not hold for that day keeps its value. The file is never read back into
the tables, which reverses today's order (`day` is written from `history.json`, `src/collect.mjs:885`).
A `history.json` day is stale when any of its rows is. A day only `history.json` holds reads as version 0.

**Older builds and this store.** Released builds name their insert columns and leave `rules_version`
empty. Delivery 1 gives `day_provider`, `day_model` and `day` a `BEFORE INSERT` trigger that aborts a row
without `rules_version`. SQLite runs it for an upsert too (checked with `node:sqlite`). An older build's
store update then fails. On v0.73.0 its whole run stops with `cannot update worthit.db`
(`src/collect.mjs:933`), harsher than RFC 0007's audit note, for the same reason: no older write can pass
for a repaired number. The older build still writes `history.json` and `run-keep` before the store. The
next run rewrites those history days from the tables, and a scan without `rules_version` reads as 0.

**What agents read.** In the delivery PRs, `worthit schema` and `skills/worthit/SKILL.md` describe
`rules_version`, `unknown_bookings`, `request_keys`, `stale_units` and `unrepaired` with the meanings
above. These lines change in the same PRs:

- SKILL "Stored usage never decreases on rescan … Later price cuts or dedupe fixes cannot lower days
  already stored" becomes the repair rule in section 3, and the `history.json` rule above it becomes
  "`history.json` follows the tables".
- SKILL `machines_retained`: an older-rules unit is replaced, not compared; `stale_units` lists the ones
  the run could not recount in full.
- SKILL `model_mix` (`skills/worthit/SKILL.md:41`) and its `worthit schema` note (`src/query.mjs:36`):
  "say at least" when `usd_per_m_output` is null holds only when `unrepaired` is empty; otherwise say
  "older count". Delivery 1 changes both.
- RFC 0007 section 3, `day_provider` and `day_model` rows: `MAX` applies only between rows of the same
  rules version.

## 3. The repair rule

**The test: no log of the day was lost.** Tools prune logs, so a recount can be partial. Only saved
scans (`run-keep/<alias>.json`) keep counts per machine, and only for the scan window (`--days`, 21 by
default). A machine passes for a local day and tool when its saved scan and the fresh scan both cover the
whole day, and the fresh scan holds at least as many requests for them as the saved scan held. The fixes
in this RFC do not change how many requests there are (#214's moved bookings are dropped first, below),
so fewer requests means lost logs. Each machine is tested on its own: more usage found on one machine
never hides a loss on another. A fix that changes the request count fails the test where it applies.
A machine also fails for every `{ day, provider }` in its saved scan's `stale_units`: the run that
dropped a stale unit overwrote the only count that showed the loss, so the next run cannot see it again.
The whole-day rule fails safe: a stale unit whose day the saved scan covered only in part, as after a
mid-day run, fails and stays listed. An upgrade after a mid-day run so keeps that rolling week a floor for
#208 and #214, and that day's rows unrepaired, with no logs lost.

**Day rows.** On a run, each stale row is recounted from the logs with the current rules. The recount
replaces the row, values and stamp together, when all of these hold:

1. Every machine answered, as #44 requires for replacing a history day: none in `machines_missing` or
   `machines_left_out`, none with a scan error (RFC 0007). A saved scan standing in for a machine would
   pass the test against itself, so it never counts as an answer.
2. No retired machine's frozen scan holds usage for the day: that scan cannot be recounted (RFC 0002).
3. Every machine passes the test for the row's tool and day. A `day_model` row is on a UTC day: every
   local day it overlaps must pass.

Otherwise the row keeps `MAX` and its old stamp, and stays unrepaired. A day older than the scan window
cannot be tested, so it stays unrepaired. Repairing it would need per-machine counts the store does not
keep. Between rows of the same rules version, `MAX` still applies, so pruned logs never lower a day.

**When the logs are gone, keep the row and flag it.** The old value is the only record of that day.
Dropping it would turn a real day of work into zero: wrong the other way, and not even a floor. The flag
keeps it out of every comparison and tells the reader why.

**Merged PRs (#195).** PR counts do not come from logs. A stale `day` row is recounted with delivery's
count path (`pr_kind` and the usagemeter rows, de-duplicated at count time, `src/collect.mjs:570-605`).
A day inside git's 14 days already takes the recount when every source answers (`:882`). An older day
inside the 12 weeks `pr_kind` keeps is replaced when all of these hold, and otherwise stays unrepaired:

1. `coverage.prs` is true for this run: every PR source answered, with no failed discovery and no
   `ambiguous_identity` (`:578`).
2. Each GitHub author's `gh_kind_from_ms` is at or before the day's start, and `gh_kind_fetched_ms` is
   after its end. The second is written before the backfill (`:485`), so alone it proves nothing.
3. Each forge's `forge_fetched_ms` is after the day's end.
4. The usagemeter `pr` rows of that day are read (today only 14 days are, `:363`), and question 2
   allows it.

**Saved units.** A saved unit is any unit the run did not read fresh: from `run-keep/<alias>.json`, from
a missing machine's saved scan standing in for it, or from a retired machine's frozen scan. In
`core/merge_scans.py`, before the #24 comparison:

- #214: each `unknown_bookings` record of a saved scan whose `key` is in the fresh scan's `request_keys`
  is taken out of its bucket (its `delta` subtracted, an emptied bucket dropped). This is the one change
  to a saved unit before comparison, an exception to "keep ONE whole unit" (`core/merge_scans.py:55`):
  it only removes a request the fresh scan holds elsewhere. A saved unit that wins the #24 comparison
  keeps its unmatched `unknown_bookings`, so a later move can still be found. A saved scan without these
  fields is stale under #214's entry and follows the next two rules.
- A stale saved unit never competes on value. The fresh unit for the same key replaces it, or nothing
  does.
- When that machine fails the test for the unit's day and tool, the rolling week holding that day is a
  floor, as with `machines_retained` units (`src/collect.mjs:642`). The run lists these units in
  `stale_units` as `{ machine, day, provider }`, and so does `worthit weekly`, where one inside the week
  sets `safe_to_post` to false, as `machines_retained` does (`src/weekly.mjs:70-72`). The fresh count is
  a lower bound; keeping the stale one could overstate. The machine's saved scan carries the entry
  forward, and every later run lists it again until its day leaves the scan window.

A run never keeps an older-rules unit, only its `{ day, provider }` in `stale_units`, so every unit of the
scan it saves has the run's rules version.

**A repair never raises proof.**

- `plan_value`, `weeks/ledger.jsonl`, `weeks/<date>/report.json` and `weekly` checkpoints are
  observations of their own run. A repair never rewrites them, and never makes a past week measured.
- A partial recount never replaces a row, so a repair can never turn partial evidence into a complete one.
- `has_unpriced` keeps `MAX` until question 1 is answered. A repair never clears a 1 on its own.

**What a run reports.** One `warnings` line and one audit note per repair:
"recounted N days for rule 3 (#208, count)" or "re-priced N days for rule 5 (prices: <models>)".

## 4. Deliveries

Each delivery is one issue and one PR, complete for the person at merge, in this order. Delivery 3
depends only on delivery 1 and question 2.

| # | Issue | Delivery | Fixture that proves it |
|---|---|---|---|
| 1 | New issue, filed on acceptance | `core/rules.json`, the stamps and their insert triggers, store version 2, `history.json` written from the tables, `unrepaired` in `days` and `months[]`, "older count" in place of "at least", no comparison of unrepaired periods. No repair yet. | `day-provenance`: a legacy store reads as version 0. Rows a rule affects are marked unrepaired, others are not. New writes are stamped. An insert without a stamp is refused. A history day follows its rows. |
| 2 | #208 | The test, the repair rule for day rows and saved units, `stale_units`. | `codex-cache-write-repair`: every machine passes and answered, so the day is lowered and stamped. One machine lost the day's logs while another found more, so it stays unrepaired. One machine missing, so it is kept. A stale saved unit replaced by a fresh one with as many requests leaves the plan as it was; one with fewer makes it a floor. Two runs: the second, whose saved scan holds only the fresh count, still lists the unit, keeps the week a floor and leaves the day unrepaired. |
| 3 | #195 | PR recount from the stored rows and watermarks, after question 2. | `days-merged-prs-repair`: a `day.prs` saved too high, a run where one source did not answer, watermarks past the day. `days`, `git.prs_per_day` and delivery agree. A `gh_kind_from_ms` after the day, or a day older than 12 weeks, stays unrepaired. |
| 4 | #214 | `unknown_bookings` and `request_keys` in scans, and the drop before comparison. | `claude-moved-request`, the synthetic case from #214: an `unknown` booking on day 1 and its modeled copy on day 2 count once. Usage whose log is really gone is still kept. A saved scan without the fields is stale: its day-1 unit is replaced and the week is a floor. |
| 5 | #184 | `kind: "prices"` entries. A check in `make check` fails when `core/prices.json` changes without a new entry. | `price-cut-repair`: after a price cut, days that pass the test are re-priced lower and stamped. Days that fail it stay unrepaired with `kind: prices`. |

Deliveries 2 and 3 update the fixtures that pin today's `MAX` rule (`keep-saved-days`,
`history-scan-coverage`, `day-model-complete-day`, `days-merged-prs-match`) for stale rows only. Rows of
the current rules version keep their current cases.

## Questions for the owner

1. **May a complete recount clear `has_unpriced`?** #208's comment: a day flagged 1 before a model was
   priced stays 1 after a rescan prices every row, so the model mix withholds that day. Recommended: yes,
   only when the recount replaces the row under section 3. Dollars and flag then come from one complete
   recount. A partial recount, or a row of the same rules version, keeps `MAX`. Delivery 5 applies it: a
   newly priced model is a `kind: "prices"` entry, which makes that model's rows stale.
2. **May the PR recount trust the usagemeter store past 14 days?** worthit reads its `pr` rows for 14
   days only (`src/collect.mjs:363`), and nothing in this repository shows how long the store keeps them.
   A lost meter row and a removed duplicate look the same. Recommended: yes, if usagemeter never deletes
   `pr` rows. If it does, delivery 3 has nothing to repair that `day` does not already, and is dropped.

## 5. As built: #208 and #266

Deliveries 1 and 2 shipped as one PR, because marks alone would withhold comparisons for days that the
same run can recount. Where this section and sections 1-4 differ, this section describes the code.

- **Rules.** `core/rules.json` has #208 and #266 (requests answered by alex counted under Claude Code or
  Codex as well). #266 matches a `day_provider` row only on a day that also has an `alex` row, and a
  `day_model` row only for an `alex` model.
- **Fields.** `days` rows and `months[]` carry `older_count_days`, a count, and the run carries `saved_days`
  with the tools, dates and reasons in words. They replace `unrepaired`. `day.rules_version`, store version
  2 and the `month` view's `rules_version` wait for a delivery that needs them.
- **The test** has two parts, and a day must pass both. (1) Today's logs, counted by the rules the row was saved
  with, must give at least every number the row holds: dollars, output tokens and requests. For this the core
  reports `before_fix`, what each fix took out of a tool's hour. (2) No earlier scan of that machine holds a
  request, by session and hour, that is gone now; days that failed stay in the saved scan as `lost_units`.
  Where no earlier scan reaches the day (a machine's first scan, or a longer `--days`), part 1 must match the
  tokens and requests exactly, and the scan carries `compared_from` so it is never taken as proof about itself.
  A row that failed once, or grew in a run that could not recount, is remembered and stays marked: it holds
  today's numbers by then, so matching them proves nothing.
- **Saved units.** A unit from before a fix is replaced only when its machine passes the test. One that fails
  competes on value as before and makes its week a floor through `machines_retained`. Section 3 dropped it
  instead; this way a day with lost logs is never lowered, only marked.
- **`history.json`.** Only recounted days follow the tables. All other days keep their maximum.
- **One commit point.** The recounted rows, the record of them (`meta.recounted`) and the new history rows are
  saved in one database transaction. `history.json` follows after it, or on the next run if that one stopped.
- **A copy and a way back.** Before the first recount all saved days are written to
  `days-before-recount.json`. `worthit days restore` puts the recounted ones back, touches no other day, and
  stops recounting until `worthit days recount`.
- **Question 1** is built as recommended: a day's unpriced flag is cleared only by a complete recount in
  which every record has a price. It needs no rule entry.
- **Not built: the insert trigger.** A build older than v0.76.0 that writes to an upgraded store can raise a
  recounted Claude Code or Codex row again (a day with alex usage; before the cache-write fix, any Codex day),
  and that row keeps its new stamp.
  Use the updated CLI on every machine that writes to the store.

## 6. As built: #195 is marked, not recounted

Where this section and sections 1-4 differ, this section describes the code.

- **No saved merged PR count is lowered.** A recount was built and given up. The store keeps a number per day, not
  the pull requests behind it, so two real merges look exactly like one counted twice once the time zone changes,
  the usage meter's store is new, or the two sources date a merge on two days. Each of these took a real merge off a day.
- **Which days are marked.** The fault counted a GitLab merge request twice when the meter also knew it. A saved day
  is doubtful when it lies within a day of a stored merge request and holds more merged PRs than the forges' own
  rows for that day explain. A store without GitLab gets no mark.
- **Once.** The first run that sees a saved row decides and stores it in `day.older_prs`: 1 doubtful, 0 not. It does
  not depend on what a later run can read. A day a complete scan replaces inside git's 14 days, and a day this
  version adds, has 0.
- **Limits.** The mark says "can be too high". A right day is marked when only the meter knew one of its pull
  requests. A doubled day can go unmarked when the forges' rows for it grew after it was saved, or when the time zone
  changed before the first run.
- **Fields.** `day.older_prs`, `saved_days.merged_prs`, `older_pr_count_days` in `days` rows and `months[]`. Dollars
  are not affected, so `older_count_days` stays as it is. Nothing is replaced: no copy, and `worthit days restore`
  has nothing to put back here.
