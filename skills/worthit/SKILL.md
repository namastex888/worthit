---
name: worthit
description: Answer questions about AI coding usage, cost and productivity with the worthit CLI — which subscription gave more, tokens and API value per day/week/month, per tool and per model, merged PRs and commits, unused allowance, open vs closed models — and turn any of it into a ready-to-post card and text with `worthit share`. Use when the user asks how much they used, what a plan is worth, how this week compares, which model or tool they lean on, or wants to share or post a stat.
---

# worthit

`worthit` measures AI coding usage on this machine (and chosen ssh machines): Claude Code, Codex, Antigravity, alex, omp, dsh. Every request is priced at API list rates, except alex's, which has no list price yet. Everything is local.

Run it as `worthit` (or `npx worthit`). All commands below print JSON on stdout; errors go to stderr with a non-zero exit code.

## Pick the cheapest command that answers the question

| Need | Command | Cost |
|---|---|---|
| A number from the last run | `worthit get <section>` | instant, no scan |
| Totals over any dates, by tool or model | `worthit days …` | instant, no scan |
| Anything else the store holds | `worthit sql "SELECT …"` | instant, no scan |
| Fresh numbers | `worthit --json` | 5–10 s warm; first run or `--days 90` is longer |

Start with `worthit get` (no argument): it lists the sections and when the data was generated. If `generated_at` is older than the question needs, run `worthit --json` first, then query.

For safe sample lookups, use `worthit get <section> --demo` (including dotted fields),
or `worthit get --demo` to list the bundled sample's sections. It uses the same data
as `worthit --json --demo`. A standalone `--demo` may also precede the lookup command.
`days --demo` and `sql ... --demo` reject with exit 2 and a one-line error because the
sample has no historical query tables. Demo lookups never read or write the store,
even when it is missing or unreadable. Text containing `--demo` inside a SQL statement
is SQL text, not a CLI flag.

## `worthit get [section[.field…]]`

Parts of the last run. Dots walk into objects and arrays (`plans.0.usd_per_full_week`).

| Section | What it holds |
|---|---|
| `plans` | Per plan: `usd_per_full_week` (API-list dollars one full weekly limit is worth), `times_plan_price`, `proof` (`measured`, `floor`), `not_compared` (reasons including `floor`, `unpriced_model`, `roots_changed`, `no_baseline`, `invalid_baseline`), `stretches`, `meter`, `priced_usd`, `models`, `history` (earlier 7-day blocks, oldest first, then this week), `weeks` (the same with dates and gaps: `weeks_ago`, `to`, `usd`, `proof`, up to 12; a missing week had no meter reading), `change_vs_last_week_pct`, and when machines without a meter log were busy in the same hours: `other_machines_usd` (what those machines spent in those hours, not scaled to a full week) and `usd_per_full_week_all_machines` (an upper figure for one full weekly limit: never `usd_per_full_week` plus `other_machines_usd`) |
| `totals` | Last 7 days against the 7 before: output tokens, API value, changes in % |
| `tools` | Per tool, last 7 days: requests, output, cached and fresh input, dollars, `unpriced_output_tokens`, where the data came from (`source`) and how it is priced (`priced`). Codex fresh input excludes both cache reads and cache writes. An `alex` row (source `session logs`, priced `not priced`) appears when alex logs or bridged alex usage are found |
| `months` | Per month and plan: API value used, times the monthly plan price, days tracked, and `weekly_limit_usd` / `weekly_limit_readings` (averaged over measured `plan_value` rows with `has_unpriced = 0` only; `null` / `0` otherwise) |
| `model_mix` | `weeks`, `series` (per model: `share_pct` per week, `change_pts`, `open`: true, false, or null for `unknown` and the smaller-models row), `open`, `closed` (share, tokens, dollars, dollars per million output). Shares are of all output tokens. `unknown` (usage whose model was not recorded) is neither open nor closed: it is in neither `open` nor `closed`, so open + closed + unknown = 100%; never call it closed. For each series and group, `usd_per_m_output` is null when the current block includes a row flagged for unpriced usage or has no output tokens. When `usd_per_m_output` is null and `output_tokens` is positive, `api_usd` covers priced usage only: say at least. Say “older count” instead when `saved_days.older` has days in that block. `change_pts` is null when either block it compares holds days whose output has an older count. |
| `git` | Merged PRs, commits, repos, cost per merged PR, per-day series, `sources` (GitHub, the usagemeter store, Gitea when `tea` is logged in, and every GitLab host `glab` is logged in to) |
| `delivery` | What the merged PRs were, read from each title prefix (`feat:`, `fix:`, `docs:` ...): `kinds` ranked for this week with last week beside it, `features`, `usd_per_feature`, `fix_share_pct`, and `days` (14), `weeks` (12) and `months` with features, fixes, cost and cost per feature. Null costs mean usage was withheld or insufficient priced days/features were available; see the coverage rules below. Compare a person with their own earlier weeks, not with other people |
| `waste` | One row per plan whose used share a meter reading proves: limit, share used, dollars unused, dollars still open (`at_risk_usd`), and why. Several accounts on one plan are summed into one row (`accounts`, `account_weeks`), named like `ChatGPT Pro 200 (×4)`. A plan with no row was not measured: never say it hit the cap or that every limit was spent. Claude has a row only when its plan is `measured` and the meter line of every weekly window that closed in the last 7 days rose to 100%. Any row covers only the windows with a usable meter line. `open: true` means a week is still running (Claude: `hit the cap, new week open`): never say every limit was spent. Google has no meter, so it has none |
| `events` | Provider events in the window: resets, limit changes, launches, with source links |
| `game` | Level, XP, streak, personal bests |
| `heat` | Output tokens per weekday and hour |
| `week`, `machines`, `days_scanned`, `generated_at` | What the run covered; also `scan_errors`, `unpriced_models_output_tokens`, and `warnings` when readers fail or usage lacks a supported price |
| `machines_missing`, `machines_left_out` | Machines that gave no answer this run (`saved_scan_at` set = their last saved scan was used) and saved machines with usage (or unreadable saved scans) left out. Removing an SSH alias does not clear it; retire the machine or scan a fresh equivalent machine. Either one not empty = the week may be undercounted and every plan is a floor |
| `machines_retained` | Older scans kept for machines that answered with less data. Each row names `machine` (SSH alias or `this machine`), `days_kept` (distinct local days) and `units` (`day`, `provider`). Each machine/local-day/provider keeps the whole scan unit with higher API-list USD at this run's prices, then total tokens; fresh wins a full tie. A saved unit from before a counting fix is replaced, not compared, when the fresh scan still holds its every request. Mention the named machines and days kept. Any retained unit intersecting this week makes every plan a floor and `change_vs_last_week_pct` null: later lost hours remain unknown |

### Pricing coverage and scan diagnostics

These fields apply to run JSON, `get` from `last.json`, weekly checkpoint JSON and the local store.

| Field or command | Meaning |
|---|---|
| `report.json` → `google_weeks`, `plans[].usd_per_full_week` | Google account-weeks require a cap and usage tied to the same known account. Unattributed Antigravity usage still counts in tool totals. If no Google week qualifies, `plans` omits Google. |
| `report.json` → `google_unbound_caps`, `this_week.google_note` | Integer count of Google cap events in the scanned logs with more than 24 hours until reset that were skipped because the account was unknown, unattributed, empty or missing. Always present, zero when none were skipped. this_week.google_note is present when at least one such cap fell in the last 7 days. |
| `report.json` → `claude_stints[].quality`, `plans[].usd_per_full_week` | A cap-matched Claude stretch with at least 40 meter points is clean when same-period unlogged usage is zero or below 10% of its measured API value. At 10% or more it is partial and contributes nothing to the weekly plan value. If no stretch qualifies, `plans` omits Claude. |
| `plans[].proof`, `compared_with.plans[].proof`, `plan_value.proof` | `measured` requires the plan's own meter and complete machine, source and pricing evidence. `floor` means at least and applies whenever `has_unpriced` is true. Legacy monetary observations with unknown pricing coverage cannot serve as baselines. |
| `plans[].has_unpriced`, `compared_with.plans[].has_unpriced` | True when usage in that observation has no supported price. `proof` is `floor` and the dollars and multiple include priced usage only. False means pricing was complete. An absent flag in older data means unknown. A Claude record without a model is counted under `unknown`, which has no price, so a plan that was `measured` can turn `floor` after the upgrade. |
| `plans[].weeks[]`, `plans[].history`, `weeks/ledger.jsonl` | Week 0 carries the plan's proof. Google ledger rows with an `unknown`, `unattributed`, empty or missing account are omitted from allowance history. An earlier week is a floor when any eligible ledger row has `has_unpriced: true` or the existing historical rules make it one. Otherwise it has no proof label. `history` stays numeric. For display, use the matching week's proof or the current plan's proof and mark floors “at least”. Use `change_vs_last_week_pct` for changes. |
| `plan_value.has_unpriced` | 1 with unpriced usage, 0 with complete pricing, `NULL` for legacy unknown pricing coverage. |
| `plans[].not_compared` | Sorted unique reasons. `floor` means either endpoint has floor proof. `unpriced_model` means either endpoint has unpriced usage. Both withhold the change. `invalid_baseline` includes unknown baseline pricing. |
| `scan_errors` | One `{machine, error_count, errors}` per answering machine with reader failures. Detail groups `{provider, class, count}` without paths. `provider` is the `tools[].key` value, `meter` or `null`. The full count may exceed the detail. Affected plans are floors and the weekly checkpoint is unsafe. Empty array when none. |
| `warnings` | Plain-run string array explaining scan errors, cache failures, unpriced usage, a newer store schema and unavailable Antigravity conversation summaries (project attribution only, never a scan error). Empty when none. Use structured fields for decisions. |
| `unpriced_models_output_tokens` | In run and weekly JSON, map from model ID to unpriced output tokens in the last seven days, including long-context output. Use `unknown` for absent IDs or values that cannot safely be shown as model IDs. Keep zero entries when usage was unpriced. Empty object when none. |
| `tools[].unpriced_output_tokens` | Output tokens from this tool in the last seven days with no supported price. Included in output totals and excluded from priced dollars. Zero alone does not establish complete pricing. Say at least for `tools[].usd` when `unpriced_output_tokens` is positive or the matching plan has `has_unpriced: true` (match by key, using `google` for `antigravity`). The plan flag covers its allowance observation. If the run lists unpriced models and input-only usage cannot be ruled out for this tool, also say at least. |
| `tools[].source`, `tools[].priced` | `source` is `session logs` or `usagemeter store`. `priced` is `API list price`, the cost omp reports (dsh at the rates those costs imply), or `not priced` for alex. The alex row includes requests from alex session logs and requests with an `alex` or `alex-*` model in Claude Code or Codex logs. Claude and Codex plan weeks exclude those requests. The alex row counts tokens, with `usd` 0 and output in `unpriced_output_tokens`. Say at least for any dollar total that includes it. Every alex model counts as open-weight in `model_mix`. |
| `weekly.safe_to_post`, `weekly.reasons` | False on a scan error or unpriced usage in a current allowance plan, as well as the existing machine, retained-unit and root blockers. `reasons` explains each blocker. `--allow-partial` changes the exit code only. |
| `months[].weekly_limit_usd`, `months[].weekly_limit_readings` | Average and count of measured observations with known complete pricing. `null` and `0` when none qualify. |
| `day_provider.api_usd`, `day_model.api_usd`, `day_provider.has_unpriced`, `day_model.has_unpriced`, `worthit days`, `month`, `months[].api_usd_used` | On days first stored after the upgrade, API dollars cover usage with a known price. The flag is 1 for unpriced usage, 0 for complete pricing and `NULL` for unknown coverage. Say “at least” for a day or total that includes a row flagged 1. Older saved days may contain fallback-priced dollars, which rescans retain and their flag stays `NULL`. Days stored before a later counting fix are listed in `saved_days` (next row). Totals spanning both bases are historical ledger totals with mixed pricing. The `month` view exposes `MAX(has_unpriced) AS has_unpriced`. A 1 makes the month "at least"; any other value does not certify complete pricing. |
| `saved_days`, `months[].older_count_days`, `older_count_days` in `worthit days` rows | Saved days counted before a later fix. `older` lists the ones still showing the old count: `{ tool, why, days, from, to }`, with `view: "by_model"` for UTC days that are older only in `worthit days --by model`. Their numbers can be too high, so say “older count”, never “at least”, and never compare them; give the `why`. `recounted` lists days counted again from logs that were all still there, with `usd_before`, `usd_after`, `output_before`, `output_after` and `at`, the run that did it; a lower number there is a correction, not less use. `copy` names the file in `~/.worthit` that holds the days as they were, or null. `recount` is `on`, or `off` after `worthit days restore`. `older_count_days` counts such days: in `months[]` 0 means none, a `days` row without any has no such field. |
| `day_model.provider`, `model_days[].provider`, `model_mix.series[].tool`, `days --tool` | Use `google` for Antigravity in model history. `--tool antigravity` remains an alias for `--tool google`. The UTC day basis stays the same. |
| `run-keep`: `errors`, `error_count`, `stats.cache_error` | Classified reader failures, their full count, and an optional cache error class. Cache failures are excluded from the reader count. For old files use the saved detail when the total is absent. |
| `report.json`: `unpriced_models_output_tokens`, `unpriced_by_provider`, `activity[].unpriced_output` | Unpriced output tokens by model and tool over the scanned window, and by tool and UTC hour in `activity`. Public run and weekly counters cover the rolling week. Missing historical fields mean unknown. |
| `report.json`: `project_activity[].cost_complete` | True for a priced usage bucket. For meter rows, true when cost is reported or can be calculated from a fitted rate. |
| `report.json`: `hosts.*.error_count`, `hosts.*.agy_files`, `hosts.*.cache_error` | Full reader error count, Antigravity files read, and optional cache error class for each host. `scan_stats` mirrors `hosts`. |
| `meta.store_schema_version`, `meta.gh_kind_from_ms:<user>`, `meta.gh_kind_fetched_ms:<user>` | Store schema version, initially `1`. Per-author GitHub history boundary and last fetch time in Unix milliseconds. Legacy unscoped keys are ignored during backfill and removed once all authors answer. |
| `--ai`, `--git`, scan failure | Invalid or missing flag values and a requested AI CLI absent from `PATH` exit 2. A failed AI writer uses built-in output. Invalid scan files fail analysis, and store write failures exit 1. If history.json contains invalid JSON, the scan exits 1 before writing anything. Repair the file or restore it from a backup. A missing file starts a new history. |
| `months[].has_unpriced` | Maximum daily flag. Say “at least” for a 1. A 0 or NULL does not certify the entire month. |

When `machines_retained` has a unit inside this week, that week's totals are a lower bound too.

Usage comparisons use the same machine condition as plan proof, independently of
whether any plan has a meter reading. Missing answers (including saved fallbacks),
left-out machines, retained units overlapping the rolling week, and a week starting
before a retirement make usage a floor. `totals.output_tokens_change_pct`,
`totals.api_value_change_pct`, `git.usd_per_pr_change_pct` and
`delivery.usd_per_feature_change_pct` are null if either compared week is a floor.
Any scan error makes both totals change percentages null. Unpriced usage in either
week also makes `totals.api_value_change_pct` null. Each change requires a positive
previous value for its own metric.
An overlapping retained local day counts even when it straddles the week's start.
Complete Git counts can still be compared when usage is a floor.
Eligible usage changes use the ordinary symmetric whole-number percentage rule
(halves away from zero, negative zero normalized to 0); floors remain null.

When current usage is a floor, `git.usd_per_merged_pr`, every entry of
`git.usd_per_pr_per_day`, and `delivery.usd_per_feature` are null. With
`git.merged_prs > 0`, an explicit null `git.usd_per_merged_pr` means **cost withheld
because usage is a floor**, not no PR data. With zero PRs, null means there is no
denominator; a numeric zero cost remains a valid value. The shared
`usageCostWithheld` helper interprets this invariant for the dashboard, card and
share consumers. Say **n/a, partial usage; not compared**, never `$0` or **at least**
for a withheld ratio. Delivery sharing keeps its delivery topic when at least five
features exist but usage withholds their cost; absent delivery or insufficient
features retain the weekly allowance fallback.

Each `delivery.weeks` row with a known machine blocker has null `usd` and
`usd_per_feature`. Daily/monthly cost series are conservatively withheld in full
if either current or previous usage week is incomplete, including months extending
outside those two weeks; their `usd` and `usd_per_feature` are null. This is not
proof of historical daily/monthly coverage. Counts and `days_with_cost` remain
observed data, not coverage certificates. No machine proof is added to the store.

`git.coverage` reports `prs` and `commits` booleans and `sources`, an array of
`{source, answered, metrics, reason?}`. Sources are `usagemeter`, `git log`, `gh:<account>`,
`glab:<host>`, `tea` and `gitea legacy identities`. A new run includes `reason` for
each `answered: false` source and prints one stderr line with its failure class.
The classes are `rate_limited`, `auth`, `timeout`, `page_limit` (search result or
pagination cap), `read_failed` (other command errors, unusable output, a search answer short of its
`total_count` or marked incomplete even at a one-day range, or a meter
sync with work still pending even when saved data was readable), `withheld`
(declared-root saved-only collection) and
`ambiguous_identity` (legacy Gitea overlap). The stderr line contains only the
class. A GitHub search answered with a rate limit that names its reset (`Retry-After`, or
`x-ratelimit-reset` when `x-ratelimit-remaining` is 0; with both, the later of the two) within 60 s is waited for once per run and asked once more; stderr then shows
`worthit: git source rate_limited: waiting Ns once, then asking again` (class only). If the retry exits
non-zero (another rate limit, a timeout, a server error), or the reset is further away or not named (a secondary limit), the source keeps `reason: rate_limited`;
a retry that exits zero but is still short or capped goes through the completeness checks (`read_failed`, `page_limit`). Absent CLIs and explicit empty login inventories are
skipped as a source with an audit note, omitted from `sources`, and do not reduce coverage.
For glab, each host with `No token found` and no login line is skipped; a successful
self-hosted login still counts when token-less gitlab.com makes auth exit 1. Host
errors with a token and process execution failures remain uncovered. Discovery
can contact gitlab.com even without a token; source selection does not imply no network request.
Malformed inventories and command errors remain failures, named `gh discovery`,
`glab discovery` or `tea discovery`. Both multi-account and older `gh` login
output are supported. A logged-in source that gives a partial answer is uncovered.
When `git.coverage.prs` is false, this week's `git.merged_prs`, `delivery.features`
and `delivery.kinds[].prs` are floors: say **at least**. `git.merged_prs_change_pct`,
`git.usd_per_pr_change_pct`, `delivery.features_change_pct`,
`delivery.usd_per_feature_change_pct` and `delivery.kinds[].change_pct` are numbers
or null; all are null without PR coverage. Do not compare floors with earlier
weeks or award PR-derived personal bests. `git.usd_per_merged_pr` and
`delivery.usd_per_feature` retain their observed ratios when usage is complete: label them **partial PR
count** / **partial feature count**, never lower bounds, and do not compare them.
Shares describe observed PRs. Dashboard, report and share text/cards use these
same rules. False `git.coverage.commits` independently means **at least** for
`git.commits`; a commit-only failure does not suppress measured PR comparisons.
No additional proof or commits change field is needed.

PR coverage needs the meter and every selected forge answer. Commit coverage needs
meter repository discovery and every local git log; forge failures do not affect it.
A nonzero sync or pending meter work leaves meter-fed metrics uncovered, while
existing meter PRs and local git logs are still read. For each repo, the newest
existing checkout is used. No checkout left is an audit note, not a failed source;
commit coverage stays false if its exact session overlaps the inclusive interval
from now minus 14 days through now OR a meter file mapped to it has `mtime_ms`
at or after that lower bound. These paths are additive; main Claude transcript
context may contain only cwd. An unavailable session/file recency query keeps MAX
conservatively while readable checkouts still contribute live git-log counts.
Within git's 14-day window, each metric replaces stored daily counts only with full
coverage. Otherwise `history.json` and SQLite `day` keep the per-metric MAX, also
outside the window. On a complete PR scan, saved SQLite days covered from local
midnight are recounted from the deduplicated PRs, including days that now have
zero PRs. Name sources with `answered: false` when reporting failures;
use the audit note to explain no-checkout retention. The audit log names each
source's answer, failure or skip too.

## `worthit days`

Sums from the local store over any period.

```
worthit days --since 2026-10-01 --until 2026-10-31 --group week
worthit days --group month --by tool
worthit days --since 2026-11-01 --by model
worthit days --group week --model opus
worthit days --group day --tool codex --since 2026-11-05
```

- `--group day|week|month` (default day; week is ISO, `2026-W45`)
- `--by total|tool|model` (default total; `total` also returns `merged_prs` and `commits` when neither `--tool` nor `--model` is set)
- `--tool claude|codex|google|alex|omp|dsh`, `--model <part of the id>` (`google` covers Antigravity in both `day_provider` and `day_model`)
- `worthit days restore` puts back every saved day a recount changed and stops recounting; `worthit days recount` allows it again. Both change the store: run them only when the person asks.
- `--model` also matches `unknown` for usage without a model ID.
- Each row has `api_usd`, `output_tokens`, `has_unpriced` (the maximum pricing flag, null when all are unknown), `days` (days with data in the period), and `day_basis` (`local` or `utc`). Rows from `day_provider` also have `requests`. Usage without a model appears as `unknown`. `older_count_days` is only on rows that hold days counted before a later fix, and counts them: do not compare such a row.

Stdout contains the bare JSON row array. If any row has `has_unpriced: 1`, its
`api_usd` is a lower bound. In that case stderr first prints
`worthit days: totals flagged 1 are at least the priced dollars shown`.
The final stderr line always gives the day basis,
`worthit days: local days (day_provider)` for total/tool without `--model`, or
`worthit days: UTC days (day_model)` for `--by model` **or any `--model` filter**,
including `--by total` and `--by tool`. The note is printed in terminals and pipes;
internal question-bar lookups include it alongside the JSON for the model.
Never compare UTC and local views per day. `--since`/`--until` and week/month
grouping use the selected stored basis, so grouped boundaries can differ too.
No stored dates or values are converted.

`day_provider` uses local days; `day_model` (`--by model` or any `--model`
filter, including `--by total` and `--by tool`) uses UTC days. Never compare UTC
and local views per day; date filters and week/month groups use the selected stored
basis too. Stored usage never decreases on rescan because tools prune logs:
`day_provider`, `day_model` and `history.json` usage keep per-field MAX on every day,
including complete, partial, current and outside-window days. One exception lowers a
saved day: a counting fix that reaches it, or a model that got a price, recounts the day
when every machine answered and none of its logs is gone. The old days are copied first
(`days-before-recount.json`). A day that lost logs keeps its numbers and stays marked.
A later price cut never lowers a saved day. Missing or left-out machines still
make allowance values floors. In `day`, PRs and commits replace independently inside
git's 14-day window when all that metric's sources answered; otherwise they keep MAX,
including outside that window.

## `worthit sql "SELECT …"` and `worthit schema`

One read-only `SELECT` or `WITH` statement over `~/.worthit/worthit.db`. Run `worthit schema` first: it returns every table and column with its meaning. At most 500 rows come back.

```
worthit sql "SELECT day, SUM(api_usd) usd FROM day_provider GROUP BY day ORDER BY usd DESC LIMIT 5"
worthit sql "SELECT day, provider, usd_per_full_week FROM plan_value ORDER BY day"
```


## Extra roots: registration only (RFC 0006 delivery 1a part B)

A machine with a declared root is read from saved data only until the next delivery.
Roots are recorded and shown, but **not read yet**. This applies to active, deselected,
retired and removed-setting roots, and to selected SSH aliases whose established physical
machine identity matches a declaration. Fresh default-home scanning, raw-config fallback,
and the local meter sync/store/repository-discovery lane are withheld on that machine.
Existing saved usage remains a floor; without saved data, usage is unknown, not historical
zero. Other machines keep their default-home behavior. Independent forge PR reads retain
their own coverage checks.

```sh
worthit hosts roots local
worthit hosts roots add local --file spec.json
worthit hosts roots select local <root-id> off
worthit hosts roots boundary local <root-id> --file proof.json
worthit hosts roots retire local <root-id> [--since YYYY-MM-DD]
```

For an SSH machine, replace `local` with an existing saved alias. An ordinary scan must
already have saved its salted `machine_id`; older scans containing only a host name do
not qualify. Otherwise add exits 2 with `scan <machine> once before adding a root`.
Run a normal scan once before registering that alias. Commands never connect, scan,
inspect a mount, probe permissions or open root content. The scan's separate metadata-only
preflight establishes physical-machine and effective OS-reader identity, with bounded
private pipes; no root path, spec or HMAC key travels to SSH. Changed or ambiguous matched
identities remain scoped floors with `identity_unknown`; they do not freeze other machines.
Registration cannot confer OS permissions. `boundary` records an operator attestation;
even a verified attestation does not enable usage reads in B.

The private spec is exactly `{path,sources,mappings?}`: `path` is absolute on that machine;
`sources` is a nonempty array of `{kind,home}` bindings, with kind `claude`, `codex` or
`meter` and a relative home (`.` allowed). `mappings` is absent or `[]`. Unknown keys,
duplicate JSON keys/bindings, control characters, traversal, shell expansions and URLs
are rejected. Antigravity, account/model files, nonempty mappings, update/unretire and
answered-root retirement fail explicitly as unsupported. All mutations return path-free
records; terminal output shows ids, selection, lifecycle, coverage and reader hash, while
redirected output is JSON. Exit 0 means success, 2 invalid/conflicting/unsupported input,
and 1 private-store I/O failure. Errors never echo paths or spec contents.

`WORTHIT_HOME/source-roots.json` keeps versioned private declarations and revisions;
`source-roots.key` is a stable 32-byte collector-local HMAC key. Both are owner-only and
settings are replaced atomically. Ordinary scans initialize these identity files even
without extra roots and save the physical `machine_id` for later offline registration.
Missing or malformed initialized settings/key fail closed. Coverage-only records under
`run-keep/roots/` retain tombstones when a setting is removed. A never-answered root can
retire into an empty version-1 snapshot under `run-keep/roots/retired/<root-id>.json`:
“retired with no saved scan, as stated by you”. Its `since` is the registration instant;
an optional retirement date cannot precede registration or be in the future. This is an
attestation, never observed zero usage. No root usage is added from that snapshot.

Run and weekly JSON expose every declaration in `source_roots`, using RFC 0006 statuses
and reasons and salted ids, never raw paths/specs. Selected roots remain `unreadable`;
unselected/tombstoned roots are `left_out`; retired roots remain `retired` with incomplete
coverage. `reader_id` identifies the OS reader separately from physical `machine_id`.
Every plan is a floor, changes are null with `not_compared` including `roots_changed`,
and root reasons make a weekly checkpoint unsafe. Usage/value/model-share/delivery-cost
comparisons and usage improvement claims are withheld; physical PR counts keep their
independent checks. Exact endpoint arrays are saved in nullable `plan_value.source_roots`
and weekly checkpoints. B preserves default-only proof/comparison behavior; part C owns
usage readers and final 1a guards for unknown legacy comparison baselines.

Audit `source_root` events contain only root/machine hashes, revision, attempted time,
status and reason codes, including preflight failures. Saved-only `get`, `projects`,
`days` and `sql` never refresh roots or connect. The demo has explicit empty roots.

## Retire a machine: `worthit hosts`

`worthit hosts` lists selected, not selected and retired SSH aliases; redirected stdout
is JSON. `worthit hosts retire <machine> [--since YYYY-MM-DD]` needs a readable saved
scan; without one, leave the alias out of the selection instead. Retirement moves
`run-keep/<alias>.json` to frozen `run-keep/retired/<alias>.json`. No run writes there.
`hosts.json` keeps `selected` and `retired: [{machine, retired_at, last_scan_at, since?}]`;
legacy stores without `retired` mean none retired. `retired_at` defaults to now.
`--since` means UTC midnight and cannot precede the saved scan timestamp or be future.
It records the user's statement in optional `since`. Measured plans relying on it carry
`retirement_note` and say "<machine>: retired since <date>, as stated by you" in notes,
allowance text and cards. Preserve that disclosure when reporting the plan.

Retired aliases are never scanned, even with `--hosts all` or an explicit alias. They
are neither missing nor left out. The picker displays them without offering them.
`machines_retired` reports `{machine, retired_at, last_scan_at, days_kept}`; the count is
snapshot days selected inside this run window. Mention each retired machine.
`retirement_conflicts: [{machine, same_as}]` means a retired host answers live as that
SSH alias or `this machine`; the snapshot merges into that answer with #24's whole
local-day/provider winner (USD, tokens, fresh tie), never summed. Missing frozen data
fails the run with advice to restore the snapshot or unretire. Unretire without a
snapshot removes the record and reselects the machine. Invalid `retired_at` or corrupt
`hosts.json` fails cleanly on every non-demo command: exit 2,
`worthit: cannot read <path>: <reason>. Fix or remove it.` No stack trace.
The partial oldest day and older history retain per-field MAX; git rows
have their separate coverage window. Frozen snapshots stay byte-stable as windows move.

Measured needs all active answers, none left out, no retained unit in the week, and the
week start >= every `retired_at`. A pre-retirement week stays floor. Machine notes name
the machine and the first possible measured week end (retired_at + seven days).
`plans[].weeks[].proof`: week 0 gets its actual proof; a ledger week gets `floor`
when retirement or a retained unit blocks it; otherwise the key is absent.
Ledger weeks carry no machine check: keep their values, but never label them measured
or use them for a change. `plans[].change_vs_last_week_pct` compares this run's measured
value with the measured `plan_value` observation recorded exactly seven days earlier:
the row exactly seven local calendar days earlier (also across DST), with the same provider and plan and positive
stored USD. That exact stored USD is the denominator, even if the ledger pool differs.
Otherwise the change is null: no nearby-date or floor fallback. Same-day runs replace
that daily observation; it does not record an exact run time or rolling period.
Known retirement/retained floors at either endpoint still suppress the change.
Weekly baseline proof is likewise
checked against current retirements without rewriting saved checkpoints or searching
past a floor. `worthit hosts unretire <machine>` restores the full frozen scan, removes
retirement and reselects the alias. Its next answer merges normally. There is no
automatic retirement; machine notes offer a one-line hint after 14 days without answer.

## Fresh run: `worthit --json`

Scans, prices and prints the whole data object (the same sections as `get`), plus
the root `audit_log` field: the absolute `<date>-worthit-audit.log` path in the
current folder. It uses the shared scan audit format and writes no Markdown or
PNG and runs no Chrome. `audit_log` is null with `--no-files` or `--demo`.
`--no-files` still updates the store; demo reads and writes no store or files.
On exit 1 after activity, the command attempts to retain the audit and names its
path on stderr, without printing success JSON. One cause is a folder where the audit log
cannot be written (`could not write audit log`): the store is already updated, so run it
in another folder or with `--no-files`. This output metadata does not
change saved `last.json` or the output shapes of `get`, `days` and `sql`.
Useful flags:

- `--git yes|no` include merged PRs and commits (default yes)
- `--hosts all|none|a,b` other machines over ssh (default: the remembered selection)
- `--days N` window to scan (default 21; `--days 90` backfills history once)
- Unchanged log files are served from a cache, so repeat runs are fast.

The audit log lands in the folder you run from. Run it from a scratch folder, or pass `--no-files`
when you do not need the evidence, so that no log ends up in the person's repository.

The human dashboard (`worthit` with no flags) also writes `<date>-worthit.md`, `.png` and `-audit.log` to the current folder. Do not run it for an agent task: use `--json`.

## Scheduled allowance checkpoint: `worthit weekly`

```
worthit weekly [--hosts all|none|a,b] [--allow-partial] [--no-files]
```

Fresh headless scan, all SSH hosts by default, git and AI off. It ignores scan-reuse
shortcuts and always uses the fixed `SHARE_TOPICS.allowance` template. No TTY, questions,
browser UI, clipboard or posting. Chrome or Chromium is required to render
`<date>-worthit-share-allowance.png` in the current folder. Alongside it,
`<date>-worthit-audit.log` lists scan reads, commands, selected SSH hosts and output
writes in the same format as a plain scan. `--no-files` skips both output files.
The local store is updated in either case.
`--demo` uses bundled synthetic data and leaves all stores and files untouched;
its baseline is always null.

JSON fields (also documented by `worthit schema`):

- `week: {from, to}` (YYYY-MM-DD), `generated_at` (ISO time), `text` (fixed post),
  `image` (absolute PNG path), `audit_log` (absolute audit log path beside the PNG).
  Both paths are null with `--no-files` or `--demo`.
- `plans: [{plan, usd_per_full_week, times_plan_price, proof, change_vs_last_week_pct, retirement_note?}]`.
  Proof is `measured` or `floor`; change is a whole-number percent or null.
  Ordinary and weekly percentage changes round symmetrically (halves away from zero):
  +5.5% becomes +6%, -5.5% becomes -6%. Negative zero is normalized to 0;
  allowance text, card and TUI show 0% neutrally with no arrow.
- `machines_read` (number included), `machines_missing: [{machine, saved_scan_at}]`,
  `machines_left_out` (aliases), `machines_retired: [{machine, retired_at, last_scan_at, days_kept}]`,
  `machines_retained: [{machine, days_kept, units: [{day, provider}]}]`.
- `compared_with`: null, or `{generated_at, week_to, plans: [{plan, usd_per_full_week, proof}]}`.
  This is the latest earlier checkpoint ending at least six days before this one's end.
  Only the same plan measured at both ends gets a change, in JSON, text and card.
  Never search past a floor. The first checkpoint has null changes even if the meter
  ledger has history; weekly never uses ledger comparisons.
  An unsafe rerun in the same week becomes the newest row, so next week's change is null.
- `moved: [{plan, from, to, pct}]` includes only eligible rounded absolute changes strictly >5%.
  `pct` is the same whole-number percent; +6% and -6% both count as moved, ±5% do not.
- `safe_to_post` is true iff missing and left-out lists are empty and no retained local-day
  unit overlaps this week. A floor alone, including a pre-retirement week, or retained
  units only in earlier weeks are safe.
- `reasons` is an array of explanations naming unsafe machines; retained reasons also
  name each day and provider.

Exit **0**: safe, or `--allow-partial` supplied. Exit **3**: unsafe, JSON still printed.
The override keeps `safe_to_post: false` and its reasons. Exit **1**: no result due to
scan failure, no allowance data this week, or PNG/audit/store failure.
An exit-1 run still writes the audit log; it prints no JSON and saves no weekly row.

SQLite `weekly (generated_at TEXT PRIMARY KEY, week_to TEXT, safe INTEGER, json TEXT)`
records one row per successful checkpoint, including unsafe runs and `--no-files`.
`safe` is 1 or 0 regardless of the exit override; `json` holds the complete printed object.
Query it with `worthit sql "SELECT generated_at, week_to, safe FROM weekly ORDER BY generated_at"`.

## How to read the numbers

- **API value** is what the same usage would cost at API list prices. It is not what the user paid.
- **`usd_per_full_week`** pools every clean, finished meter stretch of the week: priced dollars divided by meter points consumed. `times_plan_price` divides it by the plan's weekly price ($200/month ≈ $46/week).
- **Proof:** `measured` is read from the plan's own meter with every selected machine answering; `floor` means usage elsewhere may be missing, so the true value is at least this. Say "at least" for a floor and do not compare a floor week to week.
- **One account on several machines** draws the same meter line on each; worthit joins those lines into one stretch. Use on machines that keep no meter log cannot be tied to an account: it is left out of `usd_per_full_week` and counted only in `usd_per_full_week_all_machines`.
- **Week over week:** use `change_vs_last_week_pct`, comparing measured values recorded seven local calendar days apart.
- Ledger weeks in `plans[].weeks` must not be used to work out a change.
- **Months:** "times plan price" is against one subscription. A user with several accounts on a plan should divide by the number of accounts.
- **Resets** are listed in `events` and never assumed used. Usage counts in the period it happened.
- **omp and dsh** come from the Automagik usagemeter store. The scanner checks a nonempty
  `METER_STATE_DIR` first, then `$AM_HOME/meter` when `AM_HOME` is absolute, then the default
  `~/.automagik/meter` and legacy locations. omp's own reported cost is used, and dsh is priced
  at the rates those costs imply. Their source history only goes back as far as that store.
  No fixed retention period is assumed.
- **alex** is read from its session logs (`~/.alex/sessions`, one JSONL file per run and per subagent) and from Claude Code and Codex records with model `alex` or `alex-*`. Its `tools` row says `not priced`, its output is in `unpriced_models_output_tokens`, and dollar totals that include it are "at least". Every alex model counts as open-weight.
- **Open vs closed:** open = DeepSeek, GLM, Kimi, Qwen, Llama, Mistral, Gemma, MiniMax and every alex model. Everything else with a recorded model is closed; `unknown` (model not recorded) is neither, so open + closed + unknown = 100%.
- A partial period is partial: check `days` before comparing months or weeks.

## Answering well

1. Quote the number with its period and unit ("$19,526 of API value in November so far, 12 days").
2. For a floor, say “at least”.
3. For "why" questions, look at `events` for the same dates before guessing.
4. Never invent a number that no command returned; if the store has no data for the period, say so and offer `worthit --json --days 90`.

## Sharing a stat

`worthit share <topic>` turns the last finished run into a post for X. It does not scan and it never posts.

```
worthit share allowance     # weekly limits per plan and whether they moved
worthit share delivery      # what a shipped feature costs, week by week
worthit share open          # open vs closed models
worthit share models        # the models used, most to least
worthit share value         # the best plan: dollars per weekly limit and times its price
worthit share ranking       # all plans side by side
worthit share waste         # allowance paid for and not used
worthit share "what each merged PR cost me"     # anything else: the person's agent writes it from the data
```

Piped (as you run it), it prints JSON: `{topic, written_by, text, characters, image, url, data_generated_at, warnings}`.

With no allowance plans in the saved run, `allowance`, `value`, `ranking` and fallbacks to `allowance` print `worthit share: no allowance data for this week` to stderr and exit 1 with no JSON. With no model data in it, `open` and `models` do the same with `worthit share: no model data for this week`. Topics with usable plan-independent data still work, including delivery with at least five features whose cost is withheld: `n/a, partial usage; not compared`.

- `text` is the suggested post. `image` is the card (`./<date>-worthit-share-<topic>.png`). `url` opens X with the text filled in.
- X's link cannot carry an image: tell the person to attach or paste the card.
- Free text is written by the person's own agent; if any number in it is not in the data, worthit falls back to the built-in `allowance` post and says so in `warnings`.
- `--ai no` keeps it to the built-in topics. `--demo` uses sample data and asks no agent.
- It writes `./<date>-worthit-share-audit.log` and names the path on stderr: the AI call with the data it sent (lines over 4,000 characters are cut and say their length), the card and the files. When that log cannot be written, no agent is asked and `warnings` says so. `--no-files` writes neither card nor log. `hosts retire` / `unretire` and `install-skill` write a log of their own in the same way.
- Inside the worthit screen the person can simply type it in the question bar ("share my open model stats"): the card and the post appear there and enter opens X.

## Helping the person

1. **A question about usage:** answer from `get`, `days` or `sql`; run `worthit --json` first only when `generated_at` is too old for the question.
2. **"Share this", "make me a post", "what should I post":** if they did not say what, offer the topics above in one line each. Run `worthit share <topic>`, then show them the `text`, the `image` path and the `url`, and repeat any `warnings`. Offer to adjust the wording yourself; keep every number exactly as in `text`.
3. **A weekly habit** (for example a Monday allowance post): `worthit weekly`; check `safe_to_post`, reasons and exit code before using its text and image.
4. **Never** post for them, open a browser for them unless asked, or read their logs yourself: worthit is the only reader.
5. If `worthit share` says there is no finished run, run `worthit --json` once and try again.


## Project usage: RFC 0004 deliveries 1 and 2

`worthit projects` reads the last saved run only: no scan, model or network. Terminal table;
piped JSON is the `projects` block plus `week`, `generated_at`, `machines_missing`,
`machines_left_out`, `machines_retained`, `machines_retired`. `worthit get projects` returns
the saved block. `worthit projects --demo` uses synthetic projects without reading a store.
An older saved run needs `worthit --json`. Repository identities stay local: never forward
them to an AI summary, question-bar tool or custom share topic, or put them in dashboard,
Markdown or share cards. AI lookups expose only usage data, not project/PR identity tables.

`projects` fields (not a new SQL table):

- `floor`: false only with full machine proof and `coverage.unresolved_rows === 0`.
  Log-derived usage is never called measured. When true, every usage USD/token/request
  number is “at least”; no project week-over-week field exists.
- `coverage`: `machines` requires every active machine answered, none left out, no retained
  day/provider unit overlapping the rolling seven days, and week start on/after every retirement.
  `unresolved_rows` counts core project_activity rows, including zero-dollar rows;
  `unresolved_usd` is their rounded value. `attributed_pct` is rounded 100 * project raw USD /
  (project raw USD + no_repository raw USD), null at zero total.
  `prs_sources` is git.coverage.prs; `prs_attributed` is true iff no PR lacks a project.
  Both are null with git off.
- `rows`: `{project, name, api_value_usd, output_tokens, requests, merged_prs,
  usd_per_merged_pr, work_elsewhere, models}`. Dollars round to whole dollars; tokens/requests are exact.
  Rows plus no_repository reconcile with totals within dollar rounding. Includes PR-only
  projects. `name` is the last path component, qualified with owner on collision.
  `models` holds `{model, tool, api_value_usd, output_tokens, requests, share_pct}`.
  `share_pct` is rounded 100 * raw model USD / raw project USD, null when project USD=0 or when none
  of the model's usage has a known price (say it is not in the split, never 0%);
  it is a value share, with no PR credit per model. `usd_per_merged_pr` divides rounded
  project USD by PR count without rounding the ratio; null with zero PRs.
- `rows[].work_elsewhere`: `{located_requests, elsewhere_requests, share_pct, source, warning}` or null.
  All usage of a session is filed under the project of the folder it started in. This says how
  often it worked in another project; no number moves. `located_requests` counts requests that name a
  place in a known project: a file opened or changed, or a command with `cd` or `git -C` and a full path.
  `elsewhere_requests` counts those with a place in another project. `source` is `claude`: other tools
  are not read for this and most requests name no place, so never call it a share of all usage or cost.
  `warning` is a sentence for people from 25% of at least 10 such requests, else null. When it is set, say that this project's cost can be too high and others' too low.
- `no_repository`: `{api_value_usd, output_tokens, requests, why_usd}`. why_usd has all six
  reasons: outside_a_repository, no_origin, origin_not_supported, folder_gone,
  no_folder_read, saved_before_projects. The last four are unresolved, even at $0.
- `prs_without_project`: `{merged_prs, why: {no_host_in_key}}`. PR keys with no host
  never match by repository name. Project counts plus this count equal git.merged_prs.
  When either PR coverage check is false, counts are “at least” and numeric costs use
  “partial PR count”, NEVER a lower bound. Per-PR costs follow the single rule below:
  machine floors override to null; with machines complete and full PR proof, usage-only
  floors retain numeric “at least” costs. Git off sets this block, both checks and every
  row's merged_prs/usd_per_merged_pr to null; suggest `worthit --json`.

Scan buckets gain `project` (canonical origin id or null) and `project_why` (null with
project, else one of six reasons). Claude resolves per request; Codex per session.
Walk upward from cwd to .git; gitfile -> gitdir -> commondir -> shared config origin.
File reads only, no git process, include or insteadOf. Canonical lowercase host[:nondefaultport]/path
supports http/https/ssh/git and user@host:path, strips scheme/user/credentials/trailing .git/slash,
and drops default ports. No-dot alias hosts, local paths, multiple origin URLs, remotes without
origin and unreadable configs are origin_not_supported. No remotes is no_origin; existing
folder outside git is outside_a_repository. Antigravity resolves per conversation from the first
local file:// folder in conversation_summaries.db workspace_uris, branchless. Native alex logs resolve per run
from session_meta.cwd, branchless. Bridged alex requests keep the project and branch from the Claude Code or Codex log. Missing cwd, omp/dsh
and an Antigravity conversation without a folder are no_folder_read. The summaries file names folders,
not usage: when it is missing beside recent transcripts, unreadable, corrupt, or has no table or an
unknown layout, that is not a scan error. Usage, proof, pricing, totals, weekly safety and delivery
leads are unchanged; its conversations stay no_folder_read (a project attribution floor) and
`warnings` and the audit log say "Antigravity project attribution only, conversation summaries
unavailable (<class>, <count>)", class missing_file, missing_table, unknown_layout,
permission_denied, database_locked or read_failed. A row that does not decode is skipped alone.
Absent project key on an older saved bucket means saved_before_projects.

For a deleted folder, try the sanitized Codex URL, then the versioned remembered live resolution.
If neither resolves it, the nearest enclosing repository must still register the exact logged
folder in `worktrees/*/gitdir`, and its corresponding `worktrees/*/HEAD` branch must match the
logged branch. A missing branch, detached HEAD, or mismatch leaves the reason `folder_gone`.
So does a worktree removed with `git worktree remove`, or deleted and then pruned, before any scan
saw it: git deletes the registration, and nothing else proves the repository.
`folder_project (path TEXT PRIMARY KEY, project TEXT, resolved_at TEXT, ver INTEGER)`
lives only in that machine's scan-cache.db, never worthit.db or SSH payload. Only live resolution
inserts/replaces; mismatched ver ignored. WORTHIT_NO_CACHE/unwritable cache works without it.
The remembered map keeps the repository from the latest successful live resolution. The hostless
usagemeter cwd_repo map is not used.
Scan every machine daily with git on to remember folders before worktrees disappear.

`claude_identity` in each machine's private `scan-cache.db` remembers the Claude login
by resolved transcript path. The primary key is `(path, ver)`. `ver`: 2 = settled (known
login with full coverage, or a confirmed conflict stored as unattributed); 1 = written by
the older rule or without a known login. Both are read; a later scan rewrites a ver-1 row
as ver 2, keeping its account unless homes now disagree. One row per path. `account` holds
a salted account tag or `unattributed`, and `org` holds a salted organization tag or null.
The scanner looks up only transcripts inside the scan window. It stores no new assignment
when the cache is off or unwritable or the config read failed. If homes disagree and the
transcript grew, the scanner rewrites a settled row as `unattributed`.

A moved, renamed or archived transcript takes the current login when its new path is first
seen. Changing `USAGE_ACCT_SALT` leaves cached account and organization tags in place, so
one account can appear under two tags until you delete `scan-cache.db`. Deleting it also
drops remembered logins for homes that have since logged out. The next scan uses each
home's current login. Rows for deleted transcripts persist
because an unavailable folder or skipped source root can also hide a path.

The core report adds `project_activity`: `{hour, provider, model, project, project_why, branch, cost_complete, output,
requests, usd}` from the exact selected/deduplicated/priced rows used for activity, including
meter rows. buildData uses the same rolling totals window; USD retains pricing precision until
display rounds. Persistent project history and days --by project remain delivery 3.

Delivery 1 adds no network request. Audit read lines name each additional .git/commondir/config
file; existing SSH scans return sanitized repository IDs with usage. URL credentials are
removed on the originating machine before any cache/transport. Fork origins and upstream PRs,
or nondefault clone ports and forge keys, stay separate without guessing.


### Delivery 2: saved branch-cost association and opened date proxy

One per-PR cost floor rule (RFC 0004 section 3): a machine floor withholds null every
per-PR ratio in git.usd_per_merged_pr, projects.rows[].usd_per_merged_pr and every
projects.delivery models/project_models/daily usd_per_pr_led. A usage-only floor retains
linked implementation lead/prs_led and numeric costs as at least, with projects.floor and
D2 cost_floor:true plus reasons; omp/dsh/Antigravity rows remain unlinked. A floor at either
comparison endpoint withholds cost comparisons (including git.usd_per_pr_change_pct),
while independent physical PR/commit count comparisons remain available. Under a machine floor, raw linked USD
is still visible as a floor while per-PR ratios are withheld. Terminal USD has two decimal places and percentages whole
numbers; JSON precision is unchanged.

`projects.delivery` is null with git off. `worthit get projects.delivery.daily` reads saved
UTC completion-day project/model rows without network; token-spend day is separate. The block
contains `source: opened`, `label: opened date proxy`, ISO `window {from,to}`, `coverage`,
`deliveries`, `models`, `project_models`, `daily`. Never forward repository/branch/PR identities
from it to agents, question lookups, custom share topics, Markdown, dashboard or cards.

Each delivery: `root,members,project,completed_day,lead_model,lead_api_value_usd,lead_share_pct,
implementation_api_value_usd,review_api_value_usd,api_value_usd,cost_floor,cost_reasons,
link_reasons,first_pass,provenance`. Provenance records member `key,branch,head_sha,merged_at,
completeness,reasons`. No-lead deliveries remain visible under `model:null`. The lead is the
unique positive largest linked implementation USD by model (tools combined), never review USD;
ties, absent or incomplete implementation/machine/link/window evidence produce no lead.
This association is not authorship or a model-quality ranking. Exact project/head branch and
merge-hour cutoff link usage; reused branch names are ambiguous. Scan buckets carry logged
`branch` (Claude per request, Codex per session start), null for old/unknown sources.
`cost_complete` is false for missing/fallback pricing. omp/dsh-tui never infer branches.
A branch that is the head of a same-repository PR/MR links as that item's implementation first, whatever
its name. Otherwise review branches `review/[pr-|pr]<number>-<sha>[-<word>]` (sha: 7-40 hex characters;
word: ASCII letters, digits and underscores) link as review only when sha prefixes exactly one commit in
the complete commit history of that same-repository PR/MR. A failed proof, a fork PR/MR `<number>` included,
and a `review/pr-` or `review/pr<digit>` name outside that grammar stay `review_unverified`; then a fork
PR/MR whose head has that name gets that reason and no lead. Invalid, ambiguous and review-only cases never
manufacture a lead.

All aggregate rows have `prs_led,api_value_usd,usd_per_pr_led,cost_floor,cost_reasons,first_pass,
not_first_pass,unknown,not_measured,eligible,first_pass_pct,first_pass_reason,coverage`;
project_models adds project and daily adds UTC completion day/project. Cost uses all retained
linked implementation + review USD for led deliveries / prs_led, null at zero. It retains
pricing precision; `cost_floor` boolean and named `cost_reasons` identify incomplete evidence.
`eligible=first_pass+not_first_pass`; exclude unknown/not-measured; below five eligible keep
counts but percentage null with insufficient_sample. No comparisons of partial periods.

First-pass record `{state,source:opened,reason,complete}` has four states: first_try,
not_first_try, unknown, not_measured. Opening and committer dates are UTC, never push times.
A strictly later material change on implementation first parents means not_first_try.
Pre-merge target ancestry and parent roles must prove a base integration; ignore sole
base-parent history, never use today’s target membership or commit subjects. Files compare
against the relevant parent, considering both old/new paths. Nonmaterial allowlist: docs/
paths, root README/README.md/LICENSE/LICENSE.md/CHANGELOG.md, .md/.mdx/.rst/.txt and
.png/.jpg/.jpeg/.gif/.webp/.svg/.ico. Complete empty changes harmless; mixed/code material.
Incomplete/rewritten/unproven evidence is unknown, never false. GitHub PR commit cap 250,
commit file cap 3000; GitLab uses complete recursive parent/commit tree inventories including
mode instead of trusting its silently capped commit /diff. Missing inventory/parents/times,
old host capability and bounded budgets have named unknown reasons.

LOCAL `WORTHIT_HOME/settings.json` key `projects.first_pass_exclude` is a canonical-id array,
e.g. `["github.com/acme/app-api"]`; it displays not measured and excludes denominators,
preceding every classifier/chain. Actual identifiers/config stay local and untracked.

Entire title Supersedes #n (GitHub) or Supersedes !n (GitLab) forms same-repository predecessor
chains. Combine costs once, root at original, complete on first merged member UTC day, even
when root closed unmerged; resolved chain not_first_try, later merge updates instead of adds.
Cycle/self/forks/wrong-type/cross-repository/unavailable targets remain unresolved/unknown
with no lead. Physical git.merged_prs and project merged_prs/ratios are never deduplicated.

Coverage globally and per model/project-model/day: raw merged_prs, canonical_deliveries,
linked_prs,linked_deliveries,ambiguous_prs,signal_known_prs,eligible,unknown,not_measured,
superseded_prs,unresolved_chains; implementation/review {rows,output_tokens,api_value_usd};
unlinked same counters plus by_reason (omp_no_branch,dsh_tui_no_branch,missing_branch,
no_repository,ambiguous_branch,no_matching_branch,review_unverified,incomplete_link_evidence,
after_merge); forges per host answered,reasons,metadata/commits/parents/diffs {complete,reasons}.
Global coverage alone also has `evidence`, the delivery metadata request counts described below.
Branchless Antigravity usage counts as no_repository with project null even when its folder
resolves a project: never a PR candidate, never unlinked_usage on a delivery, and delivery costs
stay a project_usage_incomplete floor. Project rows still carry its usage.
Unlinked rows use observed model/project/UTC spend day; deliveries use completion day.
Machine/usage floors stay separate from forge-source/completeness and first-pass eligibility.
Only authored merged items observed in 14 days plus predecessors are known, never unseen
successors. No new project-history SQL table. GitHub gh and self-managed GitLab glab included;
Gitea unknown/unlinked, host-qualified keys preserved.

Every metadata/commit/parent/compare/tree/chain request and pagination page is audited net and
named in README. Immutable metadata reused within run. Delivery metadata uses at most 1,200 requests per run.
The collector keeps proved merged GitHub PR and GitLab MR evidence in local `worthit.db` table
`pr_evidence` for 12 weeks. A matching discovery merge time costs zero requests. A changed
or absent time (including an undiscovered predecessor) costs one item request to revalidate
the number, head SHA, merge SHA and merge time. A mismatch takes the full walk.
Hits preserve completeness and reasons. Costs and floors use the current run.
`WORTHIT_NO_CACHE` disables evidence caching. The built-in `--ai` writer's SQL cannot read this table; `worthit sql` can.
PRs merged in the rolling seven-day window are visited newest first with their predecessors.
Other PRs use any remaining requests. When the budget runs out, remaining PRs without usable cached evidence report
`first_pass` as `unknown` with reason `request_budget`. The audit counts cached, revalidated, network and unread records and gives the limit and requests used.
The global `projects.delivery.coverage.evidence` (never on aggregate rows) holds the same counts as
that audit line: `{from_cache, from_network, revalidated, not_read, requests_used, request_limit}`.
`from_cache` counts records taken from `pr_evidence`, revalidated ones included; `revalidated` is
the part of `from_cache` that cost one item request. `from_network` counts GitHub and GitLab
records whose item was requested this run and whose evidence was not taken from the cache. A
successful revalidation requests the item but counts in `from_cache` and `revalidated`, not here.
`from_network` includes a failed revalidation, a failed item request, and a PR whose walk
`request_budget` cut off after its item was read: that PR's evidence is incomplete, it carries
`request_budget` in its provenance `reasons`, and it is not in `not_read`. `not_read` counts records whose item was never requested because the budget ran out.
So never derive `not_read` from `request_budget` reasons, and read `not_read: 0` only as "no item
skipped at the budget gate", never as "all evidence complete". Records include predecessors and
PRs merged before the seven-day window, and Gitea keys count in none, so the counts need not add
up to merged PRs. With `not_read` N > 0, say "N PRs not read: the request budget ran out before
their item was requested". Later runs can pick them up as cache hits free budget; that is not
guaranteed while newer walks keep failing or running out of budget, because those records are not
cached. With `WORTHIT_NO_CACHE` set the walk
still runs (`from_cache` and `revalidated` are 0) but every run starts over. `evidence` is null
when no forge walk ran (`--demo`); with `--git no`, `projects.delivery` itself is null.
Limits are 30 pages per inventory, 40 predecessor hops per chain and 250 lineage/base nodes. Exhaustion yields unknown. --git no makes none.


Delivery 2 upgrade/privacy rules: a legacy `gitea/path#n` row overlapping a host-qualified
Gitea path/number/exact merge time remains in pr_kind but is omitted from current physical
counts. Source `gitea legacy identities` is incomplete; audit says ambiguous legacy. Never
infer its host, even with one candidate. Unmatched legacy history/counts remain intact.
Privacy redacts implementation/review branches, commit ids and known short #N/!N references
as well as canonical repository/PR keys from all agent prose, lookups and custom shares.
GitHub commit JSON may return patch text; it is ignored and never persisted. No separate
raw-source request is added.
