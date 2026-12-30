# RFC 0007: Scan errors and unpriced models

| Field | Value |
|---|---|
| Status | Delivered, 2026-12-03 (#158) |
| Created | 2026-12-01 |
| Issue | #171 |
| Depends on | RFC 0002 machine proof and RFC 0003 weekly checkpoints. RFC 0006 root guards still apply. |
| Delivery | #158 |

## Proposal in short

Count all usage and price only the part with a known rate. Missing prices make the allowance a floor,
with a flag to explain why. Keep incomplete observations in the store and leave them out of comparisons
and monthly allowance averages. Report reader failures by tool using short error classes and counts.

## Problem and evidence

#158 surfaces failures that a scan used to skip. It also counts tokens for models without a listed
rate, prices them at another model's rate, and adds a proof label for the resulting dollars. The
plain run and `weekly` can give different reasons for withholding the same comparison. One tool's
database failure can lower every plan's proof. The new diagnostics can carry filenames from scanner
exceptions into saved output and AI prompts.

**Owner decision, 2026-12-01**

`proof` has two values, `measured` and `floor`. Remove `estimate` from every writer, reader, display,
fixture and contract, including the stale `plan_value.proof` wording on `dev`. Old stores on `dev`
have no such values to migrate. For stores from unreleased builds, ignore observations with that value
when reading history or baselines and leave their rows in place.

## 1. What the dollars mean

- **Fallback rate.** A nearby model keeps the dollar column filled, but its price may be higher or
  lower. The result cannot support either proof claim.
- **Leave unpriced usage out of dollars (chosen).** Keep its requests and tokens, including
  input, cache and long-context usage. Use only known rates in API-list dollars. Existing meter-tool
  reported or fitted costs keep their own basis and wording. An unpriced row contributes no priced
  dollars, even when it has only input or cache usage.

`plans[].has_unpriced` is true when any bucket used for that allowance has no supported rate, including
a bucket with zero output. Use false for a new observation with complete pricing. Whenever
`has_unpriced` is true, set `proof` to `floor`. Otherwise apply the meter and coverage rules. Say
“at least” and disclose the missing prices beside the dollars and price multiple in the dashboard,
Markdown, allowance text and cards. Keep a plan with a valid meter and only unpriced usage visible
and say “no priced usage” for its zero subtotal. Withhold costs per delivery and dollar comparisons
when either required usage window has missing prices. Token and Git counts keep their own coverage
rules.

Use the plan's proof for week 0 in `plans[].weeks[]`. An earlier week is a floor when any of its
ledger rows has `has_unpriced: true` or the existing historical rules make it one. Otherwise it has
no proof label. `plans[].history`
keeps its numeric entries. For display, use the matching `weeks[]` entry's proof, or the plan's
proof for the current point. Show floors as “at least” and leave points with absent proof unlabeled.
Use neither series to compute changes.

The plain run uses its dated `plan_value` baseline. `weekly` selects the earlier checkpoint by date
under RFC 0003 and copies its `has_unpriced` into `compared_with.plans[]` when known. Both require the
same plan, measured proof, known complete pricing at both ends and a positive baseline. Add `floor`
when either endpoint has floor proof and also add `unpriced_model` when either has unpriced usage.
Keep the other reason codes and sort uniquely. An absent baseline gets `no_baseline`. An existing
observation with unknown price coverage is `invalid_baseline`.
Do not search past an ineligible baseline. The percentage stays `null` and the plan stays out of
`moved`. A clean current week can still be safe when only its baseline had missing prices.

`weekly.safe_to_post` is false when a current allowance plan has `has_unpriced: true` or the scan has
errors. Existing rules for roots, missing or left-out machines and retained units overlapping this
week still apply. A floor can be safe when none of these blockers applies. Give each blocker in
`reasons`. Exit 3 still prints and saves the checkpoint. `--allow-partial` changes that exit to 0 and
keeps the same JSON and labels.

### What to keep in `plan_value`

- **Skip the row.** No column migration, but a week with unpriced usage becomes indistinguishable
  from a missed run. A same-day rerun would also have to invalidate the earlier row.
- **Keep the row with a column (chosen).** Add nullable integer `has_unpriced` in place on the
  first write. Save 1 or 0 on each new observation, including same-day replacements. Old rows keep
  `NULL` for unknown pricing coverage. Treat a missing column the same way on reads before the first
  write. Unknown pricing makes an existing row ineligible as a comparison baseline.

`months[].weekly_limit_usd` averages only rows with `proof = 'measured'` and `has_unpriced = 0`.
`weekly_limit_readings` counts those same rows. With none, return `null` and `0`. The Markdown cell
uses this result directly and stays blank for `null`. Remove the `weekly_limit_proof` check in #158
because the field is never set. Read older weekly checkpoints as written, with unknown pricing
coverage when the flag is absent. New checkpoint JSON records the diagnostics and the pricing flag
without a table migration.

## 2. A machine can answer with errors

`scan_errors` is an array of `{machine, error_count, errors}` in the plain and weekly results. `machine`
uses the existing alias or `this machine`. `errors` groups failures as `{provider, class, count}`.
Set `provider` to the affected `tools[].key` value (`claude`, `codex`, `antigravity`, `omp` or `dsh`),
`meter` for a shared usage store, or `null` when scope is unknown. Use fixed classes such as
`permission_denied`, `invalid_config`, `corrupt_archive`, `database_locked`, `missing_table` and `read_failed`.
`error_count` is the full number of failures on the machine, even when diagnostic detail is capped.
Count each failed source operation once after retries.
An answering machine stays out of `machines_missing` unless it independently meets the missing rule.

`warnings` in the plain run is a string array of scan, cache, pricing and store disclosures. Build
scan and cache warnings from the classes and counts. Weekly reports unsafe causes in `reasons`. New
saved diagnostics, JSON, warning text and AI inputs contain no paths or raw exception text. A local
audit may identify a source by a fixed `~/`-relative tool root or store label, with no private path
components. Omit paths and machine aliases in diagnostic summaries sent to AI or used in public
share text. Apply the same rule when reading older diagnostics, before they can reach `last.json`,
a report cache or a prompt.

**Which plans are floors?** In #158, every plan is lowered. The owner chose to lower only plans
that use the failed source for usage, attribution or meter proof. A Claude log or meter-readings file
failure affects Claude. An Antigravity conversation failure affects Google, including when the model
comes from another vendor. A store shared by tools affects each of its dependent readers. An unscoped
failure that could affect any plan lowers every plan. A usage read failure makes the affected usage
aggregate a floor and blanks its comparisons. A machine that gave no usable answer still follows the
existing whole-machine rule. Any `scan_errors` entry makes the current weekly checkpoint unsafe, even
when another plan still has measured proof.

An absent optional database, or a readable supported format known to omit the relevant table, means
there is no source of that kind. For example, a recognized Git-only meter store can lack `usage`, and
an Antigravity database with no generation metadata can be read from a complete transcript with model
evidence. A missing required table in a present database, an unrecognized schema, corruption, or a
lock that still prevents a read after the bounded retry is a scan error. A config read failure counts
when it leaves usage, model or account evidence incomplete. Optional metadata or scan-cache failures
with a complete source read are warnings only.

## 3. What an existing store sees

| Surface | New writes and existing stores |
|---|---|
| `day_model.provider` | Migrate `antigravity` to `google` in place on the first updating scan. For a matching UTC day and model, keep each metric's maximum and remove the duplicate in one transaction. The migration is safe to retry. `days --tool` accepts either spelling, reads legacy rows before migration and resolves overlapping keys with the same maximum rule. `model_mix.series[].tool` uses `google`. Raw `tools[].key` still uses `antigravity`. |
| `day_provider`, `day_model` | On the first write, use the same `PRAGMA table_info` guard to add a nullable integer `has_unpriced` to each table. Write 1 for usage with a missing price and 0 for complete pricing. A missing column or a legacy `NULL` means unknown. On rescan, a saved `NULL` stays `NULL`, because the row's kept dollars may be fallback-priced. Between known values, keep the `MAX`. Rescans also keep `MAX` of saved and recomputed `api_usd`, so older days retain fallback-priced amounts. Days first recorded after the upgrade exclude unpriced usage from dollars. Say “at least” for a day or total that includes a row with `has_unpriced = 1`. `worthit days`, the `month` view and `months[].api_usd_used` draw from these ledgers and can span both pricing bases. Recreate the `month` view (`DROP VIEW IF EXISTS`, then create) with `MAX(has_unpriced) AS has_unpriced`. A 1 makes the month "at least"; any other value does not certify complete pricing. |
| `plan_value` | On the first write, use the same `PRAGMA table_info(plan_value)` guard as `source_roots` to add `has_unpriced` only when absent. A missing column or a `NULL` value reads as unknown. The plain run looks for a baseline dated exactly seven days earlier, so it skips comparisons throughout the first seven days after upgrading. An existing legacy baseline gets `invalid_baseline`. Past months show no weekly limit (`weekly_limit_usd: null`, `weekly_limit_readings: 0`, blank in Markdown). |
| `weekly` | Store `has_unpriced` in new checkpoint JSON. Older checkpoints without the flag have unknown price coverage. The first `weekly` after the upgrade reports no changes, with `invalid_baseline` for plans with a legacy baseline. Keep the saved checkpoints as written. |
| `weeks/ledger.jsonl` | Include boolean `has_unpriced` in each new row. Append new rows and leave saved rows intact. An earlier week is a floor when any of its ledger rows has `has_unpriced: true` or the existing historical rules make it one. Otherwise it has no proof label. |
| `run-keep/*.json` | Add full integer `error_count` and optional `stats.cache_error` with a sanitized cache error class. `errors` carries bounded classified detail. Cache failures stay out of `error_count`. Read old files without rewriting them. Use the length of legacy error detail when no total was saved, separate known cache errors and reduce other legacy error strings to safe classes with unknown scope if needed. Only a valid fresh scan can replace a usable saved file. |
| `weeks/<date>/report.json` | New reports hold `unpriced_by_provider` for the scanned window and `activity[].unpriced_output` per UTC hour and tool. Meter summaries and pools carry `has_unpriced` and `unpriced_output_tokens`. `hosts.*` and its `scan_stats` mirror hold sanitized `errors`, `error_count`, `agy_files` (Antigravity files read) and optional `cache_error`. `model_days[].provider` uses `google` for Antigravity. There is no `hosts[<file>].error` entry for a corrupt run file. Read older report fields as optional, use the legacy provider alias on read, and leave old reports as written. Missing historical pricing detail is unknown. |
| `meta` | Record `store_schema_version` with initial value `1` when the migration succeeds. Use `gh_kind_from_ms:<user>` and `gh_kind_fetched_ms:<user>` for every GitHub author, including the first. Keep existing scoped keys. Ignore old unscoped values and backfill missing scoped history through the existing bounded search. This can use more searches on upgrade. Retry unanswered slices and remove the unscoped keys and any `gh_kind_owner` marker once all discovered authors have answered and scoped progress is saved. Keep existing PR rows. No table migration or copy of an unscoped watermark to an author. |

### Older builds and this store

v0.51.0 added `plan_value.source_roots` through a `PRAGMA table_info` guard. v0.50.0 still inserts
seven positional values, so SQLite rejects the statement with “table plan_value has 8 columns but 7
values were supplied”. The daily store update aborts before commit. It saves no `day_provider`, `day`,
`plan_value` or `day_model` rows, and its run shows no `months` or `model_mix`.
The only notice is the audit note “worthit.db not updated” (see `src/collect.mjs:667` on v0.54.0).
The daily store stays frozen while the older build is the one running. Of the four daily-store
inserts on `dev` (v0.54.0), only `plan_value` names its columns. `day_provider`, `day` and `day_model`
still use positional values (`src/collect.mjs:629`, `:630` and `:645`).

The table covers v0.50.0 through v0.54.0. It describes each change on its own. The `day_provider`
insert failure applies to every released build when the changes ship together.

| Store change | Older builds reading | Older builds writing |
|---|---|---|
| `day_provider`, `day_model` flags | The regular run reads the store only after these inserts. With the `day_provider` column it shows no `months` and no `model_mix`. With only the `day_model` column it shows `months` but no `model_mix`. `worthit days` and `worthit sql` read the saved totals and ignore `has_unpriced`. | Either extra column breaks the corresponding positional insert in every released build. With both columns, the daily update fails before it saves any day or plan rows. |
| `plan_value` flag | Every covered build compares dated baselines by the old rules. v0.51.0–v0.54.0 monthly averages can include rows the new rules exclude. v0.50.0 shows no months (see above). | v0.50.0 already fails on `source_roots`. In isolation, v0.51.0–v0.54.0 can still insert by name, leaving the flag `NULL` and clearing it on same-day replacements. |
| `day_model.provider` | Read `google` as stored. A filter for `antigravity` misses the migrated rows. If both keys are present, unfiltered model totals can count both. | The key migration alone permits writes. New scans by the older builds use `antigravity` and can recreate a second row for a migrated day and model. |
| `month` view | Read the existing columns and ignore the added flag. Short or mixed-pricing totals can appear without the new disclosure. | `CREATE VIEW IF NOT EXISTS` leaves the recreated view in place. The view itself does not block writes. |
| Unscoped `meta` watermarks | Treat the first GitHub author's progress as missing and can repeat the bounded history search. Later authors still use scoped keys. | A successful search can recreate the unscoped keys even when the daily store update fails. |
| `run-keep/*.json` | Read the scan and the saved error detail with the old rules. Ignore the full count and cache error field. | A replacement from an older scan can omit the new count and cache field and restore legacy error strings. |
| `weeks/ledger.jsonl` | Read existing rows and ignore the flag when deciding historical proof. | Append rows without the flag, leaving existing rows intact. |
| `weeks/<date>/report.json` | Read known fields and ignore the new pricing and diagnostic detail. Model rows carry `google` as stored. | A same-date report can replace the newer report with the old fields and `antigravity` model rows. |
| `weekly` checkpoint JSON | Read the saved proof and ignore the pricing flag and scan diagnostics. | Can still save a checkpoint with the old fields and safety rules. |

- **A (chosen). Add columns to `day_provider` and `day_model`.** Every released build stops saving day rows
  on the upgraded store until it is updated. Their regular report also shows no monthly history or
  model mix. Older builds report the failure only in the audit note.
  The next newer run rebuilds missing days still in `days_scanned` (21 days by default). `plan_value`
  records only the run day's observation, so missed plan readings are lost. Publish the npm release
  in the same delivery step.
- **Alternative B. Keep the flag in a side table** such as `day_pricing(day, provider, has_unpriced)`. The day
  tables keep accepting older writes. v0.50.0 still has the separate `plan_value` failure. The other
  older builds can save fallback-priced dollars without updating the flag. `MAX` can retain those
  dollars under a missing or stale flag, including a flag that says pricing was complete.

The owner chose Option A because it keeps pricing coverage with the dollars, so upgraded reports can label short
totals and older writers cannot introduce inflated totals that appear complete.

In the delivery, name the destination columns in every store `INSERT`, including `meta` and `pr_kind`.
Record `store_schema_version` in `meta` when the migration succeeds. A build that finds a higher store
version reports it on stderr and in the plain run JSON's `warnings` array, then continues without
lowering the stored version. `worthit weekly` prints the notice on stderr only because weekly JSON
has no `warnings`. Already released builds lack this check.

## 4. Exit codes and flags

`--ai claude|codex|omp|dsh|no` and `--git yes|no` take space-separated values. Missing values,
unsupported values, `--ai=…` and `--git=…` exit 2. An explicitly requested AI CLI absent from `PATH`
also exits 2. `--ai no` disables AI. If the selected agent fails, show the built-in report. A custom
share can fall back to the built-in allowance topic. The run never sends the prompt to another vendor.
`share --demo` uses synthetic data with no saved settings, output files or clipboard changes.

Analysis and retention exit non-zero on a corrupt or invalid run file handed to them. Name the safe
file label and error class on stderr. Do not emit a successful result from the surviving files. Use the
same validation for fresh scans and saved fallbacks, with the explicit saved-only envelope allowed
where RFC 0006 calls for it. An invalid fresh local scan is exit 1. An invalid remote payload is a
missing answer. Use a valid saved copy if available. Reject a corrupt fallback, keep the machine
missing and give a successful partial `weekly` exit 3 unless `--allow-partial` was given. If reuse
fails validation, a fresh run may recover. A `worthit.db` or `last.json` write failure fails the command
with exit 1 and no success JSON. Replace `last.json` atomically.

## 5. What agents read

Use the wording below in `skills/worthit/SKILL.md` and `worthit schema` in #158. Cover run JSON,
`get` from `last.json`, weekly JSON and its checkpoint table, and the named store fields. Update the
README's coverage, store and CLI descriptions in the same delivery.
In `skills/worthit/SKILL.md`, update step 2 of “Answering well” to say “For a floor, say ‘at least’.”

| Field or command | Wording |
|---|---|
| `plans[].proof`, `compared_with.plans[].proof`, `plan_value.proof` | `measured` requires the plan's own meter and complete machine, source and pricing evidence. `floor` means at least and applies whenever `has_unpriced` is true. Legacy monetary observations with unknown pricing coverage cannot serve as baselines. |
| `plans[].has_unpriced`, `compared_with.plans[].has_unpriced` | True when usage in that observation has no supported price. `proof` is `floor` and the dollars and multiple include priced usage only. False means pricing was complete. An absent flag in older data means unknown. |
| `plans[].weeks[]`, `plans[].history`, `weeks/ledger.jsonl` | Week 0 carries the plan's proof. An earlier week is a floor when any of its ledger rows has `has_unpriced: true` or the existing historical rules make it one. Otherwise it has no proof label. `history` stays numeric. For display, use the matching week's proof or the current plan's proof and mark floors “at least”. Use `change_vs_last_week_pct` for changes. |
| `plan_value.has_unpriced` | 1 with unpriced usage, 0 with complete pricing, `NULL` for legacy unknown pricing coverage. |
| `plans[].not_compared` | Sorted unique reasons. `floor` means either endpoint has floor proof. `unpriced_model` means either endpoint has unpriced usage. Both withhold the change. `invalid_baseline` includes unknown baseline pricing. |
| `scan_errors` | One `{machine, error_count, errors}` per answering machine with reader failures. Detail groups `{provider, class, count}` without paths. `provider` is the `tools[].key` value, `meter` or `null`. The full count may exceed the detail. Affected plans are floors and the weekly checkpoint is unsafe. Empty array when none. |
| `warnings` | Plain-run string array explaining scan errors, cache failures, unpriced usage and a newer store schema. Empty when none. Use structured fields for decisions. |
| `unpriced_models_output_tokens` | In run and weekly JSON, map from model ID to unpriced output tokens in the last seven days, including long-context output. Use `unknown` for absent IDs or values that cannot safely be shown as model IDs. Keep zero entries when usage was unpriced. Empty object when none. |
| `tools[].unpriced_output_tokens` | Output tokens from this tool in the last seven days with no supported price. Included in output totals and excluded from priced dollars. Zero alone does not establish complete pricing. |
| `weekly.safe_to_post`, `weekly.reasons` | False on a scan error or unpriced usage in a current allowance plan, as well as the existing machine, retained-unit and root blockers. `reasons` explains each blocker. `--allow-partial` changes the exit code only. |
| `months[].weekly_limit_usd`, `months[].weekly_limit_readings` | Average and count of measured observations with known complete pricing. `null` and `0` when none qualify. |
| `day_provider.api_usd`, `day_model.api_usd`, `day_provider.has_unpriced`, `day_model.has_unpriced`, `worthit days`, `month`, `months[].api_usd_used` | On days first stored after the upgrade, API dollars cover usage with a known price. The flag is 1 for unpriced usage, 0 for complete pricing and `NULL` for unknown coverage. Say “at least” for a day or total that includes a row flagged 1. Older saved days may contain fallback-priced dollars, which rescans retain and their flag stays `NULL`. Totals spanning both bases are historical ledger totals with mixed pricing. Recreate the `month` view (`DROP VIEW IF EXISTS`, then create) with `MAX(has_unpriced) AS has_unpriced`. A 1 makes the month "at least"; any other value does not certify complete pricing. |
| `day_model.provider`, `model_days[].provider`, `model_mix.series[].tool`, `days --tool` | Use `google` for Antigravity in model history. `--tool antigravity` remains an alias for `--tool google`. The UTC day basis stays the same. |
| `run-keep`: `errors`, `error_count`, `stats.cache_error` | Classified reader failures, their full count, and an optional cache error class. Cache failures are excluded from the reader count. For old files use the saved detail when the total is absent. |
| `report.json`: `unpriced_models_output_tokens`, `unpriced_by_provider`, `activity[].unpriced_output` | Unpriced output tokens by model and tool over the scanned window, and by tool and UTC hour in `activity`. Public run and weekly counters cover the rolling week. Missing historical fields mean unknown. |
| `report.json`: `project_activity[].cost_complete` | True for a priced usage bucket. For meter rows, true when cost is reported or can be calculated from a fitted rate. |
| `report.json`: `hosts.*.error_count`, `hosts.*.agy_files`, `hosts.*.cache_error` | Full reader error count, Antigravity files read, and optional cache error class for each host. `scan_stats` mirrors `hosts`. |
| `meta.store_schema_version`, `meta.gh_kind_from_ms:<user>`, `meta.gh_kind_fetched_ms:<user>` | Store schema version, initially `1`. Per-author GitHub history boundary and last fetch time in Unix milliseconds. Legacy unscoped keys are ignored during backfill and removed once all authors answer. |
| `--ai`, `--git`, scan failure | Invalid or missing flag values and a requested AI CLI absent from `PATH` exit 2. A failed AI writer uses built-in output. Invalid scan files fail analysis, and store write failures exit 1. |

Add this line to the AI report and custom share prompts:

> When `proof` is `floor`, describe the value as “at least” and omit the week-over-week change. If `has_unpriced` is true, explain that some model prices are missing.

## Questions (owner answers recorded)

The owner accepted all 4 recommended answers below. The RFC is Accepted; none of its deliveries has shipped.

1. How should we price an unlisted model? Leave its usage out of dollars and keep the token counts.
   **Answer: Exclude unpriced usage from dollars and keep the tokens.**
2. Where should we record missing prices? Keep the allowance readings and daily totals, and mark which ones have missing prices. Once the store is upgraded, older builds stop saving daily totals and allowance readings, and stop showing monthly history and model mix, until they are updated. The next newer run fills in days still in its scan window. Missed allowance readings are lost. The regular report skips weekly changes for the first seven days after upgrading. The first `weekly` also skips comparisons, and past months show blank weekly limits.
   **Answer: Keep and flag allowance readings and daily totals in place (Option A).**
3. Which plans should a bad read affect? Lower only the plans that depend on that source, and lower all when the scope is unknown.
   **Answer: Lower only dependent plans, or all plans when scope is unknown.**
4. When is a missing table or database lock a scan error? Allow known optional absences and report required tables or reads that are still blocked.
   **Answer: Allow known optional absences and report missing required tables or reads still blocked.**
