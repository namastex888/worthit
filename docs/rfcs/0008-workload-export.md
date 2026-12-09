# RFC 0008: Export an inference workload

| Field | Value |
|---|---|
| Status | Queued |
| Created | 2026-12-05 |
| Issue | #201 |
| Depends on | RFC 0002 machine proof, RFC 0006 source roots and RFC 0007 unpriced usage. |

## Proposal in short

`worthit workload [--days N] [--hosts all]` prints one copyable JSON object to stdout. A person can
paste it into an external GPU rent-vs-buy calculator. The export describes their observed inference
workload and the monthly price of the subscriptions they declared. The calculator can use those
inputs to compute payback on the person's side.

## Problem and evidence

The extractor reads request usage and then sums it in hourly buckets. `model_hours` in the weekly
report rolls those buckets up again by hour, provider and model. A bucket with 100,000 input tokens
and two requests could describe two requests of 50,000 each or one of 99,000 and one of 1,000.
The daily SQLite tables keep output tokens, request counts and dollars across `day_provider` and
`day_model`. Once a tool prunes its logs, those tables cannot recover token parts, a distribution of
context sizes or the hours that contained requests.
[`buckets` in the extractor](../../core/extract_usage.py#L509),
[`model_hours` in the weekly report](../../core/weekly.py#L416),
[daily table definitions](../../src/collect.mjs#L782).

## 1. Command and JSON

`--days` takes a positive integer and defaults to 30. The window covers that many UTC calendar days,
including the current partial day through the start of the command. Each host uses the same window.
The default reads this machine. `--hosts all` also reads eligible remote summaries already on this
machine. Both forms run without prompts or network requests. Errors that prevent an export go to
stderr with a nonzero exit. A partial export still prints valid JSON with `proof: "floor"`.

The calculator's v1.1 proposal is the starting shape. Replace `spend_usd` and `spend_basis` with
`subscription_usd`, `subscription_prices`, `list_equivalent_usd` and `has_unpriced`. Logs cannot
reliably distinguish API billing from subscription use across tools. Replace `p95_concurrency` with
`p95_sessions_per_hour`. Usage timestamps give request starts and lack durations. `needs_vision`
belongs with the calculator's inputs. Confirm the version string for this revised payload before
delivery. The synthetic example uses the proposed version `1.1`.

```json
{
  "schema_version": "1.1",
  "source": "worthit",
  "period_days": 30,
  "currency": "USD",
  "subscription_usd": 20.00,
  "list_equivalent_usd": 11.40,
  "subscription_prices": { "declared": 0, "bundled": 1, "catalog_as_of": "2026-12-01" },
  "has_unpriced": false,
  "proof": "floor",
  "machines": { "read": 1, "missing": 0, "left_out": 0 },
  "days_with_logs": 12,
  "tokens": {
    "input_uncached": 1000000,
    "cache_read": 3200000,
    "cache_write": 200000,
    "output_total": 400000,
    "output_reasoning": null
  },
  "workload": {
    "active_hours": 38,
    "p95_sessions_per_hour": 3,
    "p95_context_tokens": 48000,
    "max_context_tokens": 120000
  }
}
```

### Field sources and proof

Every number inherits the top-level `proof`. `measured` requires direct evidence of complete
coverage for the requested window, fresh answers from every relevant machine, usable request data and
known prices for the included usage. A scan with unknown log retention, missing or left-out machines,
relevant reader errors, unsupported usage, saved-only coverage or unpriced usage is a `floor`. Days
with logs can contain partial coverage. An empty day may be quiet or pruned, and even a log on every
date cannot prove completeness. Existing plan meters do not establish request-level coverage. Until a
source can attest coverage, export a floor. Consumers leave floors out of period comparisons.

An export marked `floor` describes the available sample. Additive usage counts and priced dollars are
lower bounds. Missing requests can move either percentile in either direction. Counts describing the
request, machine coverage and configured price still mean what their individual definitions say.

| Field | Code source and meaning | Proof and behavior with a missing machine |
|---|---|---|
| `schema_version`, `source`, `currency` | New command in [`bin/worthit.mjs`](../../bin/worthit.mjs) and public contract in [`src/query.mjs`](../../src/query.mjs). Fixed version string, `worthit` and `USD`. | Contract metadata. A missing machine leaves these strings unchanged. |
| `period_days` | The command's UTC window, passed into the request window filter built on the extractor's `CUT_TS`. | Requested day count, unchanged when a machine is missing. |
| `subscription_usd` | The `subscriptions` list in `WORTHIT_HOME/settings.json`, priced from the plan catalog in [`core/prices.json`](../../core/prices.json). See [Declared subscriptions](#declared-subscriptions). Sum one monthly price per declared entry, regardless of `--days` or where it was used. | Declared payback base, unchanged when a machine is missing. Return `null` if the declaration or any declared price is unknown, and `0` for an explicitly empty declaration. |
| `subscription_prices` | The same entries: how many used a declared price, how many used the bundled one, and the catalog's `as_of` date. | `null` when `subscription_usd` is `null`. `catalog_as_of` is `null` when no entry used a bundled price. Unchanged when a machine is missing. |
| `list_equivalent_usd` | `price()` in [`core/pricing.py`](../../core/pricing.py) and bundled `core/prices.json` applied to the same included requests. Sum known rates, including existing cache and long-context tiers, and round the final USD subtotal to cents. | Priced subtotal for `period_days`. A missing machine contributes only eligible saved evidence. The subtotal is a floor with missing coverage, including when no usage has a known rate. |
| `has_unpriced` | `price()` reports missing rates to the unpriced counter used by `core/weekly.py`. Check membership even for a request with zero output. | True when any included usage has no rate. False describes the sample and says nothing about a missing machine's uncovered usage. |
| `tokens.input_uncached` | Claude usage `input_tokens`, Codex input less `cached_input_tokens`, and equivalent normalized input for other verified sources in `core/extract_usage.py`. Include normal and `lc_` counters. | Sum over included requests. A missing machine contributes only eligible saved requests. |
| `tokens.cache_read` | Claude `cache_read_input_tokens`, Codex `cached_input_tokens` and equivalent verified fields. Include both context tiers. | Sum over included requests. A missing machine contributes only eligible saved requests. |
| `tokens.cache_write` | Claude `cache_creation_input_tokens`, Codex `cache_write_input_tokens` when reported, and equivalent verified fields. Claude's cache TTL counters divide that total for pricing. | Sum over included requests. A source known to have no separate cache-write usage contributes zero. An unknown token part limits coverage. A missing machine contributes only eligible saved requests. |
| `tokens.output_total` | Codex `output_tokens` includes reasoning, as the extractor comment records. Claude reads `usage.output_tokens`, which Anthropic defines to include thinking. Admit only source formats whose output total is known to include reasoning or can be normalized from disjoint counters. [Codex reader](../../core/extract_usage.py#L682), [Claude reader](../../core/extract_usage.py#L574). | Sum includes reasoning once. A missing machine contributes only eligible saved requests. Unverified output semantics leave that usage outside the sample and make it a floor. |
| `tokens.output_reasoning` | Codex `reasoning_output_tokens`, Claude `output_tokens_details.thinking_tokens` and equivalent verified counters. The extractor currently defaults absent detail to zero, so preserve presence before aggregation. | An informative subset of `output_total`. Return `null` if any included request lacks the split or the sample is empty. An explicit reported zero is zero. A missing machine contributes only eligible saved requests. |
| `workload.active_hours` | UTC request hours in `core/extract_usage.py`, using the same included requests as the token totals. | Count distinct hours with at least one request, across all machines. A missing machine can leave hours uncovered. This measures clock buckets with recorded work. |
| `workload.p95_sessions_per_hour` | The extractor's provider and session IDs, associated with the UTC hours of included requests. Count distinct sessions with a request start in each active hour, then take nearest-rank p95. | Each hourly count is an upper bound on overlap among sessions with a recorded start that hour. The p95 summarizes those hourly bounds. It cannot bound overlapping requests, earlier starts still running or parallel requests inside one session. A missing machine changes the sample. Return `null` with no active hours. |
| `workload.p95_context_tokens` | New request histogram from normalized `input_uncached + cache_read + cache_write` in `core/extract_usage.py`. | Nearest-rank p95 of the observed request sample. A missing machine can raise or lower the sample's percentile relative to the full workload. Return `null` with no samples. |
| `workload.max_context_tokens` | Maximum context key in the same histogram. | Observed maximum. A missing machine may have a larger request. Return `null` with no samples. |
| `days_with_logs` | Distinct UTC dates from included raw-log usage during the window. A saved remote summary describes logs present at its capture. | Count observed dates once across hosts. A missing machine can leave additional dates uncovered. The daily tables supply no workload samples. |
| `machines.read`, `machines.missing`, `machines.left_out` | Count distinct machine identities using `savedLeftOut()` and the machine checks in [`src/collect.mjs`](../../src/collect.mjs), plus retirements from [`src/hosts.mjs`](../../src/hosts.mjs). | `read` counts fresh answers, `missing` counts selected machines with no fresh usable answer, and `left_out` counts relevant machines omitted from the selection. A saved-only answer counts in `missing` even when it contributes data. Aliases of the same machine count once. |
| `proof` | New export coverage check using machine status, source coverage, scanner diagnostics and unpriced usage. | Any relevant missing machine makes the entire export a `floor`. The export evaluates its own window rather than inheriting an allowance checkpoint's proof. |

### Declared subscriptions

The owner answered where a person declares what they pay. This settles the former question 2.

**Plan catalog.** The delivery adds a structured plan catalog to `core/prices.json`. It becomes the
source of truth for monthly plan prices. Today the file has none: `plan_usd_per_week` holds one
weekly rate per provider, and the monthly prices live in prose in `_sources.plans`. The catalog has
an `as_of` date and one entry per plan id. Each entry names the plan, its provider and its
`usd_per_month`. A synthetic example:

```json
"plan_catalog": {
  "as_of": "2026-12-01",
  "plans": {
    "example-plan": { "name": "Example Plan", "provider": "claude", "usd_per_month": 20 }
  }
}
```

- The delivery adds one catalog entry for each plan that `PLAN` in `src/collect.mjs` names today.
  Each provider in `plan_usd_per_week` maps to exactly one of those plan ids.
- `as_of` is the date the catalog prices were read. A release that changes any catalog price also
  changes `as_of`.
- `plan_usd_per_week` stays a stored number. It is not computed from the catalog at run time.
- A delivery check asserts that each provider's weekly rate equals its plan's monthly price
  × 12 / 52, rounded to cents. The current three rates pass that check.
- The existing weekly rates do not change in the delivery PR unless an RFC says so. After it, the
  check keeps the catalog and the weekly rates in step.
- `subscription_usd` reads `usd_per_month` from the catalog. It never computes weekly × 52 / 12:
  46.15 × 52 / 12 is 199.98, not 200.
- The monthly display in `src/collect.mjs` and the share card in `bin/worthit.mjs` still derive
  monthly prices from the weekly rate. The delivery leaves them as they are.

**Declaration.** The existing `WORTHIT_HOME/settings.json` holds a `subscriptions` list. Each entry
names a catalog plan id in `plan` and may set `usd_per_month`. Without it, the entry uses the
catalog's monthly price. With it, the person's price wins. The same plan id may appear more than
once, for example several accounts on one plan; each entry counts once. The export reads only `plan`
and `usd_per_month`. A synthetic example:

```json
{ "subscriptions": [{ "plan": "example-plan" }, { "plan": "example-plan", "usd_per_month": 15 }] }
```

A declared price changes only `subscription_usd`. It does not change `plan_usd_per_week`,
`times_plan_price`, the monthly display or the weekly checkpoint.

**When the sum is unknown.** `subscription_usd` is `0` only for an explicit empty list,
`"subscriptions": []`. It is `null` when:

- `settings.json` is missing, or has no `subscriptions` key;
- `settings.json` cannot be read or parsed;
- `subscriptions` is not a list, or an entry is not an object;
- an entry's `plan` is not a catalog plan id;
- an entry's `usd_per_month` is present and is not a finite number of zero or more.

`settings()` in `src/settings.mjs` returns `{}` when the file fails to parse. The export must not turn
that, or a missing key, into an empty list. A file that fails to parse gives `null`, never `0`.

**Writes.** No command in the delivery writes `subscriptions`; the person edits the file. The
delivery adds no new writer of `settings.json` and must never overwrite a file that fails to parse.
Every existing write goes through `saveSettings` in [`src/settings.mjs`](../../src/settings.mjs).
It reads the file first and refuses to write when it fails to parse. Its shallow merge keeps
`subscriptions` when it saves `last` or `skill`. The delivery keeps both behaviors.

**Provenance.** An entry without `usd_per_month` follows the bundled price. When a release changes
that price, `subscription_usd` moves with no edit by the person. `subscription_prices` shows this:
`declared` and `bundled` count the entries that used each price, and `catalog_as_of` dates the
bundled prices. A reader who sees `bundled` above zero knows the sum can move with a release, and
from which catalog date. The export does not list entries one by one, for the privacy rule below.

**`--demo`.** The demo never reads `settings.json`. Its export uses one synthetic entry with the
bundled price.

## 2. Keep the request distribution through the scan

After the reader identifies a unique request and normalizes its token parts, add one observation to a
sparse histogram keyed by exact input-context token count. Store its counts alongside the hourly scan
data by provider, session and UTC hour, before the weekly `model_hours` rollup. Keep the histogram,
token and reasoning coverage, and activity for the same requests. Repeated Claude usage with a
higher final output and Codex cumulative resets must follow the extractor's existing deduplication
and delta rules. Hourly `meter_usage` rows can reveal uncovered usage, but cannot supply per-request
context. Do not infer missing request samples from those rows or from old daily totals.

For `R` requests, histogram collection adds `R` expected constant-time increments without another
pass through the logs. Working memory and serialized scan size grow with the number of distinct
context keys across session-hours, up to `O(R)` when every size differs within its group. The reducer
adds counts for equal keys, then sorts the `K` distinct pooled context sizes in `O(K log K)` time.
The first cumulative count reaching `ceil(0.95 × R)` gives p95, and the last key gives max. Measure
cold- and warm-cache scan time, peak memory and snapshot bytes on synthetic large inputs before
shipping. No scan-time or memory measurements are available in this RFC.

### Merge offline with `--hosts all`

The existing collector invokes SSH for its own fresh multi-host scans. Workload export runs a local
reader and opens compatible remote summaries already in the local `run-keep` store. Delivery extends
the existing scan envelope so ordinary scans can capture request histograms for a later offline
export. Workload export never invokes the collector's SSH path. A remote without a usable new-format
snapshot supplies no samples. A compatible remote snapshot may supply covered hours through capture,
with the remote still counted as missing a fresh answer. Local data comes from available logs on
this run. A retained unit or old snapshot without matching workload evidence cannot substitute for
raw-log observations.

Use the machine identity and retirement rules from RFC 0002. Select at most one observation for a
machine's overlapping scan unit. Preserve the existing provider/session deduplication in
[`core/weekly.py`](../../core/weekly.py#L67) before pooling context counts, hourly sessions or token
totals. The existing saved-unit chooser in [`core/merge_scans.py`](../../core/merge_scans.py) keeps a
whole machine/day/provider unit. Keep its workload fields paired with its token buckets so a saved
and live copy never add the same requests twice. Pool histogram counts across the selected units,
take the union of request dates and clock hours, and union sessions within each hour. Compute the
percentiles on that merged sample. Averaging host percentiles loses the request distribution.

## 3. Privacy and the agent contract

The export is personal usage. Nothing leaves the machine unless the person copies the JSON out.
Payback is computed on the person's side. Output only the named aggregates on stdout. Repository,
machine and account names, paths, IDs and log content stay out of the export and its diagnostics.
Construct the payload from the field list rather than printing a scanner report with fields removed.

The subscription declaration follows the same rule. `settings.json` is private. The export is local
output, and an agent may run it through the skill. From the declaration, only `subscription_usd`
and the counts and date in `subscription_prices` leave in the export. The export has no row per
entry: no plan id and no price per entry. The two counts do show the total number of entries, and
with one declared entry the sum is that entry's price. Other settings keys and the file's path never
leave. This settles the
conflict with the `settings.projects` text in [`src/query.mjs`](../../src/query.mjs), which says
settings are "never tracked or forwarded to agents". The settings file and its entries are never
forwarded. A command may print an aggregate derived from them only when its own contract names
that aggregate.

The delivery adds this command to the README's “What leaves your machine” section and records the
local reads in the audit log. The README will say that the export makes no network requests and the
person chooses whether to copy the result into an external GPU rent-vs-buy calculator.

Update [`skills/worthit/SKILL.md`](../../skills/worthit/SKILL.md) and the `worthit schema` output in
the same delivery PR. Include the command, options, fields, nullability, proof and the precise
session upper bound in both. Explain that `subscription_usd` is always monthly and API-list dollars
follow `period_days`. The export has no billing, upload or payback calculation of its own. The
delivery PR also adds a `settings.subscriptions` entry to `worthit schema` and rewords the
`settings.projects` text in `src/query.mjs` to match the rule above. This RFC change edits neither
the schema nor `SKILL.md`.

## 4. Delivery and fixtures

Ship the command, scan envelope, README and agent contract in one delivery PR that names RFC 0008.
Add these fixtures to the delivery gate with synthetic logs, an isolated home and a scratch store.

| Fixture | Assertions |
|---|---|
| `workload-export` | Parse the CLI's stdout with the default window and a custom window. Cover a UTC boundary, missing versus zero reasoning, Codex reasoning already in output, duplicate Claude usage and Claude thinking inside output. Assert one histogram sample per request, exact p95 and max, distinct active hours and session counts, and `null` percentiles on an empty sample. |
| `workload-offline-hosts` | Merge unequal host distributions where pooling produces a different p95 from averaging. Cover overlapping hours and dates, duplicate aliases and sessions, a read failure, missing and omitted machines, a retired machine, and an old snapshot without a histogram. A fail-on-call network stub covers both command forms. Check that synthetic names, paths and IDs appear nowhere in export or diagnostics. |
| `workload-log-coverage` | Save daily rows for dates whose logs were pruned. Check that the command keeps `period_days` and exports only log-derived samples, with `days_with_logs` and `proof: "floor"`. Cover the distinction between an empty declaration and an unknown one, `has_unpriced` for an input-only unknown model, and agreement between the skill and schema. Cover a declared and a bundled price for the same plan, a repeated plan id, an unknown plan id and an unparsable `settings.json` that gives `null` and stays byte-identical after the run. Check that the weekly rates match the catalog. |
| `workload-antigravity-reasoning` | Use a redacted synthetic transcript for each tested layout, with independent usage evidence that distinguishes visible output from thinking. Compare the transcript `output_tokens` and optional `thinking_tokens` with that evidence. Test the inclusion rule and guard against double counting. Unverified layouts stay outside the export and give a floor. |

## Questions

1. Does Antigravity's transcript `output_tokens` include `thinking_tokens` for each supported layout
   and backend? The extractor currently copies `output_tokens` and records `thinking_tokens`
   separately when present. Use the fixture above to settle which layouts can contribute and whether
   any need a normalization step before they do.
2. Answered: see [Declared subscriptions](#declared-subscriptions).
3. Can any current source establish complete request coverage for the selected window, including quiet
   dates and log rotation? Treat unknown coverage as a floor until evidence can support `measured`.
4. Does the calculator accept this revised shape under `1.1`, or does it need a new version and a
   corresponding import rule for floor exports and nullable fields?
