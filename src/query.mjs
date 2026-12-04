// worthit query commands: instant answers from earlier runs or the bundled --demo sample (no scan, no model, no network).
//   worthit get [section[.field…]]      a part of the last run's data (plans, months, model_mix, tools, waste, git, events, game, totals…)
//   worthit days [--since D] [--until D] [--group day|week|month] [--by total|tool|model] [--tool X] [--model X]
//   worthit sql "SELECT …"              read-only SQL over the local store
//   worthit schema                      tables and columns of the store, with what each means
//   worthit --skill                     the full guide for agents (Markdown)
import './quiet.mjs';
import fs from 'node:fs'; import path from 'node:path';
import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');   // loaded here, after quiet.mjs, so its 'experimental' warning stays silent
import { demoData } from './demo.mjs';
import { dataForAgent, redactProjectValues } from './project-privacy.mjs';
import { HOME, ROOT } from './collect.mjs';
import { openStore } from './store.mjs';

const DB = path.join(HOME, 'worthit.db'), LAST = path.join(HOME, 'last.json');
const out = v => console.log(JSON.stringify(v, null, 1));
const fail = msg => { throw new Error(msg); };
const open = () => { if (!fs.existsSync(DB)) fail('no local store yet. Run `worthit --json` once to scan and fill it.'); return openStore(DB, { readOnly: true }); };

const pricingFlag = '1 for unpriced usage, 0 for complete pricing, NULL for unknown legacy coverage';
export const SCHEMA = {
  'pricing.coverage': { about: 'Run JSON, get from last.json, weekly checkpoint JSON and local store evidence.', fields: {
    "plans[].proof, compared_with.plans[].proof, plan_value.proof": "measured requires the plan's own meter and complete machine, source and pricing evidence. floor means at least and applies whenever has_unpriced is true. Legacy monetary observations with unknown pricing coverage cannot serve as baselines.",
    "plans[].has_unpriced, compared_with.plans[].has_unpriced": "True when usage in that observation has no supported price. proof is floor and the dollars and multiple include priced usage only. False means pricing was complete. An absent flag in older data means unknown.",
    "plans[].weeks[], plans[].history, weeks/ledger.jsonl": "Week 0 carries the plan's proof. An earlier week is a floor when any of its ledger rows has has_unpriced: true or the existing historical rules make it one. Otherwise it has no proof label. history stays numeric. For display, use the matching week's proof or the current plan's proof and mark floors “at least”. Use change_vs_last_week_pct for changes.",
    "plan_value.has_unpriced": "1 with unpriced usage, 0 with complete pricing, NULL for legacy unknown pricing coverage.",
    "plans[].not_compared": "Sorted unique reasons. floor means either endpoint has floor proof. unpriced_model means either endpoint has unpriced usage. Both withhold the change. invalid_baseline includes unknown baseline pricing.",
    "scan_errors": "One {machine, error_count, errors} per answering machine with reader failures. Detail groups {provider, class, count} without paths. provider is the tools[].key value, meter or null. The full count may exceed the detail. Affected plans are floors and the weekly checkpoint is unsafe. Empty array when none.",
    "warnings": "Plain-run string array explaining scan errors, cache failures, unpriced usage and a newer store schema. Empty when none. Use structured fields for decisions.",
    "unpriced_models_output_tokens": "In run and weekly JSON, map from model ID to unpriced output tokens in the last seven days, including long-context output. Use unknown for absent IDs or values that cannot safely be shown as model IDs. Keep zero entries when usage was unpriced. Empty object when none.",
    "tools[].unpriced_output_tokens": "Output tokens from this tool in the last seven days with no supported price. Included in output totals and excluded from priced dollars. Zero alone does not establish complete pricing. Say at least for `tools[].usd` when `unpriced_output_tokens` is positive or the matching plan has `has_unpriced: true` (match by key, using `google` for `antigravity`). The plan flag covers its allowance observation. If the run lists unpriced models and input-only usage cannot be ruled out for this tool, also say at least.",
    "weekly.safe_to_post, weekly.reasons": "False on a scan error or unpriced usage in a current allowance plan, as well as the existing machine, retained-unit and root blockers. reasons explains each blocker. --allow-partial changes the exit code only.",
    "months[].weekly_limit_usd, months[].weekly_limit_readings": "Average and count of measured observations with known complete pricing. null and 0 when none qualify.",
    "day_provider.api_usd, day_model.api_usd, day_provider.has_unpriced, day_model.has_unpriced, worthit days, month, months[].api_usd_used": "On days first stored after the upgrade, API dollars cover usage with a known price. The flag is 1 for unpriced usage, 0 for complete pricing and NULL for unknown coverage. Say “at least” for a day or total that includes a row flagged 1. Older saved days may contain fallback-priced dollars, which rescans retain and their flag stays NULL. Totals spanning both bases are historical ledger totals with mixed pricing. Recreate the month view (DROP VIEW IF EXISTS, then create) with MAX(has_unpriced) AS has_unpriced. A 1 makes the month \"at least\"; any other value does not certify complete pricing.",
    "model_mix.series[], model_mix.open, model_mix.closed": "usd_per_m_output is null when the current block includes a row flagged for unpriced usage or has no output tokens. When `usd_per_m_output` is null and `output_tokens` is positive, `api_usd` covers priced usage only: say at least.",
    "day_model.provider, model_days[].provider, model_mix.series[].tool, days --tool": "Use google for Antigravity in model history. --tool antigravity remains an alias for --tool google. The UTC day basis stays the same.",
    "run-keep: errors, error_count, stats.cache_error": "Classified reader failures, their full count, and an optional cache error class. Cache failures are excluded from the reader count. For old files use the saved detail when the total is absent.",
    "report.json: unpriced_models_output_tokens, unpriced_by_provider, activity[].unpriced_output": "Unpriced output tokens by model and tool over the scanned window, and by tool and UTC hour in activity. Public run and weekly counters cover the rolling week. Missing historical fields mean unknown.",
    "report.json: project_activity[].cost_complete": "True for a priced usage bucket. For meter rows, true when cost is reported or can be calculated from a fitted rate.",
    "report.json: hosts.*.error_count, hosts.*.agy_files, hosts.*.cache_error": "Full reader error count, Antigravity files read, and optional cache error class for each host. scan_stats mirrors hosts.",
    "meta.store_schema_version, meta.gh_kind_from_ms:<user>, meta.gh_kind_fetched_ms:<user>": "Store schema version, initially 1. Per-author GitHub history boundary and last fetch time in Unix milliseconds. Legacy unscoped keys are ignored during backfill and removed once all authors answer.",
    "--ai, --git, scan failure": "Invalid or missing flag values and a requested AI CLI absent from PATH exit 2. A failed AI writer uses built-in output. Invalid scan files fail analysis, and store write failures exit 1.",
    'months[].has_unpriced': 'MAX of the daily flags. Say at least for a 1. A 0 or NULL does not certify the entire month.',
  } },
  source_roots: { about: 'RFC 0006 delivery 1a part B: registration only. A machine with a declared root is read from saved data only until the next delivery. Matching established physical-machine aliases also withhold fresh default and meter reads. No root content is read or counted. Saved evidence is a floor; no saved data means unknown usage. Default-only machines retain existing proof/comparison behavior; C owns usage readers and legacy unknown-baseline guards. Commands never connect; remote add requires machine_id already present in a saved scan, otherwise exit 2: scan <machine> once before adding a root. Local is accepted. Boundary attestation grants no OS permission and enables no reads.', fields: {
    id: 'full lowercase 64-hex collector-local root-v1 HMAC of private registration key; never a raw path/spec',
    machine_id: 'physical reported-host machine-v1 HMAC | null; saved by ordinary scans for offline registration. Host-name identity limitations remain; changed/ambiguous matched aliases are identity_unknown floors',
    reader_id: 'reader-v1 HMAC of physical machine plus effective OS reader identity | null; established only by metadata preflight, separate from machine_id',
    canonical_id: 'null in B; no root-path resolution or file identity inventory',
    revision: 'positive settings revision; changes with selection/lifecycle; boundary does not advance it',
    registered_at: 'immutable ISO UTC registration instant', selected: 'boolean', lifecycle: 'active | retired; removed settings retain unselected active tombstones',
    status: 'B: unreadable for selected active roots, left_out for unselected/tombstoned roots, retired for empty-retired roots; never read',
    reasons: 'sorted unique RFC 0006 codes: boundary_unverified, boundary_failed, identity_unknown, transport_failed, not_selected, removed_setting or legacy_coverage_unknown; no exception/path text',
    attempted_at: 'ISO UTC preflight attempt | null for unattempted/left-out/retired roots', last_scan_at: 'ISO UTC last usage answer | null; B preflight is not an answer', retired_at: 'ISO UTC retirement instant | null',
    window: '{from:null,to:null,complete:false} in B: no observed root usage window', boundary: 'verified | unverified | failed; current revision/reader must match proof',
    sources: 'array of {id,kind,status,reasons,source_ids,account,model,mapping}; binding-v1 HMAC ids; claude/codex/meter only, no raw home. B source_ids=[], metadata {status:disabled,rows_unknown:0}, mapping {status:disabled,reasons:[]}',
    attribution: '{account_complete:false,model_complete:false,unattributed_rows:0,unattributed_output_tokens:0,unattributed_api_value_usd:0,model_unknown_rows:0,unpriced_rows:0}; no root observations, never complete proof',
    retained: 'array of retained local-day/provider units; B adds no root usage. Existing machine saved evidence remains a floor' } },
  'plans.not_compared': { about: 'Sorted unique reason array beside change_vs_last_week_pct in run/weekly plans. A root-bearing current or known baseline endpoint withholds changes with roots_changed; floor also applies to incomplete proof; unpriced_model applies when either endpoint has unpriced usage; no_baseline means absent dated baseline, invalid_baseline an unusable matching value. Empty means no reason withheld comparison. B preserves default-only legacy behavior; C supplies final 1a unknown-root-baseline guards. No RFC 0005 periods/game machinery.' },
  'source-roots.settings': { about: 'Private owner-only source-roots.json v1: machines maps local/saved SSH aliases to {machine_id,roots}; records contain key,selected,revision,spec,registered_at,boundary,revisions,retired_at,last_scan_at,since. Collector-only source-roots.key is 32 random bytes. Strict duplicate-key/path/schema validation; unsupported antigravity/account/model/mappings/update/unretire/answered retirement exit 2. Never-answered empty retirement freezes no_saved_scan:true, last_scan_at:null, since:registered_at, empty usage/source_ids. Disclose retired with no saved scan, as stated by you. Registration commands read only private store/spec/proof, never roots/network; exit 1 private I/O, 2 input/conflict. Scan preflight sends fixed metadata-only script, never root paths/spec/key; raw identity stays in bounded collector memory. source_root audit events contain root_id,machine_id,attempted_at,status,reasons,revision only.' },
  projects: { about: 'RFC 0004 deliveries 1 and 2. Last-run JSON block; worthit get projects. worthit projects reads last.json without scanning or network: terminal table, piped JSON adds week, generated_at, machines_missing, machines_left_out, machines_retained and machines_retired. --demo is synthetic and never reads a store. No dashboard, Markdown, share card, project history or week-over-week comparison. Per-PR floor rule (RFC 0004 section 3): machine floor withholds null every git/project/model per-PR cost; usage-only floor preserves linked leads and numeric at-least costs with projects.floor/delivery cost_floor; neither endpoint floor is compared. Terminal USD has 2 decimals and percentages whole numbers; JSON precision unchanged. Project identities are excluded from summary prompts, question-bar lookups and custom share topics.', fields: {
    floor: 'boolean: false only when coverage.machines and unresolved_rows === 0. Usage is log-derived, never called measured. Every value/token/request is at least when true.',
    coverage: '{machines: boolean, unresolved_rows: integer, unresolved_usd: whole dollars, attributed_pct: whole percent | null, prs_sources: boolean | null, prs_attributed: boolean | null}. machines uses RFC 0002: every active machine answered, none left out, no retained unit overlaps rolling week, week starts on/after all retirements. Unresolved rows include $0 rows. attributed_pct is rounded 100 * project USD / total USD, null at zero. prs_sources is git.coverage.prs; prs_attributed requires zero unattributed PRs; both null with git off.',
    rows: 'array of {project, name, api_value_usd, output_tokens, requests, merged_prs, usd_per_merged_pr, models}. project=canonical origin host[:nondefaultport]/path, lowercase, no scheme/user/credentials/trailing .git or slash. name=last path part, with owner when names collide. Includes PR-only projects. Same rolling seven-day usage window as totals; project_prs merge times use git rolling week. Dollars whole; tokens/requests exact; rows plus no_repository reconcile with totals (USD within rounding). merged_prs integer | null; usd_per_merged_pr=rounded project USD / PRs, unrounded ratio, null with zero PRs, git off or a machine floor.',
    models: 'rows[].models: [{model, tool, api_value_usd, output_tokens, requests, share_pct}]. Model id as logged, tool provider. share_pct=rounded 100 * model raw USD / project raw USD, null when project USD=0; no PR credit per model.',
    no_repository: '{api_value_usd, output_tokens, requests, why_usd: {outside_a_repository, no_origin, origin_not_supported, folder_gone, no_folder_read, saved_before_projects}}. Last four reasons are unresolved, even at zero USD.',
    prs_without_project: 'null with git off, else {merged_prs, why: {no_host_in_key}}. Hostless keys never matched by repository name. Ambiguous legacy gitea/path#n rows overlapping a qualified Gitea path/number/exact merge time stay in pr_kind but are omitted from current counts, with incomplete gitea legacy identities source and audit reason; unmatched legacy counts stay intact. No host inferred. Project PRs plus this count equal git.merged_prs. When prs_sources or prs_attributed is false, PRs say at least and cost says partial PR count, NEVER lower bound. With complete PR proof and a usage-only floor, cost says at least; a machine floor always withholds the ratio as null under the single per-PR floor rule. Git-off rows have null merged_prs/usd_per_merged_pr; run worthit --json to fill them.' } },
  'scan.buckets.project': { about: 'RFC 0004 machine scan bucket key parts, per request for Claude Code and per session for Codex.', fields: {
    project: 'canonical origin id | null; walk cwd upward to .git, resolve gitfile -> gitdir -> commondir -> shared config origin. File reads only, no git subprocess/includes/insteadOf. Supported http/https/ssh/git URLs and user@host:path; default ports omitted; nondefault ports kept. Alias hosts without a dot/local paths/multiple origin URLs/unreadable config/non-origin remotes are unsupported. Credentials removed on originating machine before any cache or SSH transport.',
    branch: 'logged branch | null, Claude per request and Codex at session start. Never inferred from cwd/time. Old units and omp/dsh-tui are branchless and stay unlinked.',
    project_why: 'null with project; otherwise outside_a_repository (live folder, no .git), no_origin (no remotes), origin_not_supported, folder_gone, no_folder_read (Antigravity/omp/dsh/missing cwd), saved_before_projects (old bucket lacks project key). Deleted folder: sanitized Codex URL first, then current-version live-resolution map, else folder_gone. No hostless cwd_repo guess.' } },
  project_activity: { about: 'Core report array of {hour, provider, model, project, project_why, branch, cost_complete, output, requests, usd}; same selected, deduplicated, priced scan and meter rows as activity, including omp/dsh no_folder_read rows; buildData filters with totals rolling window. USD retains pricing precision until project display rounds. Not a worthit.db table.' },
  'projects.delivery': { about: 'RFC 0004 delivery 2; local saved result only, null with git off. Lookup worthit get projects.delivery.daily; no new SQL table or days --by project. An observed branch-cost association, not authorship/quality.', fields: {
    source: 'opened; label=opened date proxy. Commit committer timestamps and PR/MR opening times are UTC dates, not push times. Rewritten/unproven history is unknown.',
    window: '{from,to}: ISO rolling seven-day completion window. Costs use all retained scan usage through each member merge hour, not only completion-day tokens. scan_window means opening predates available scan.',
    deliveries: 'array of {root,members,project,completed_day,lead_model,lead_api_value_usd,lead_share_pct,implementation_api_value_usd,review_api_value_usd,api_value_usd,cost_floor,cost_reasons,link_reasons,first_pass,provenance}. Root is original same-repository typed Supersedes #n (GitHub) / !n (GitLab); transitive chains count once at first merged member UTC day, including closed unmerged roots. Costs combine once. Unresolved cycles/self/forks/unavailable/wrong-type/cross-repository targets have unknown signal/no lead. Raw git/project merged_prs unchanged. provenance has key/branch/head_sha/merged_at/completeness/reasons per member.',
    lead_model: 'unique largest positive linked implementation API value by model, combined across tools; tie/missing/incomplete implementation/machine/branch/window evidence yields null. lead_api_value_usd and lead_share_pct describe own implementation USD/share. Review branches review/pr-<number>-<sha8> require unique SHA-prefix match in complete same-repository commit history; review USD never selects lead. Reused branches ambiguous across observed scan items. omp/dsh-tui no branch, old units no branch: never linked.',
    first_pass: '{state:first_try|not_first_try|unknown|not_measured,source:opened,reason,complete}. Local opt-out wins over all automatic/chain states. A resolved supersede chain is not_first_try. Traverse implementation first parents against proven pre-merge target ancestry; base integration/sole base history ignored only with parent proof. Classify old/new file paths against relevant parent; docs/ paths, root README/README.md/LICENSE/LICENSE.md/CHANGELOG.md and .md/.mdx/.rst/.txt/.png/.jpg/.jpeg/.gif/.webp/.svg/.ico are nonmaterial. Empty complete changes harmless; mixed/code material regardless of subject. Incomplete timestamps/parents/inventories unknown.',
    aggregates: 'models by model; project_models by project/model; daily by UTC completion day/project/model. All rows: prs_led,api_value_usd,usd_per_pr_led,cost_floor,cost_reasons,first_pass,not_first_pass,unknown,not_measured,eligible,first_pass_pct,first_pass_reason,coverage. usd_per_pr_led=ALL linked implementation+review USD of deliveries led / prs_led, null at zero or under a machine floor. A usage-only floor retains lead/prs_led and numeric costs as at least, with cost_floor true and reasons; never compared. cost_floor boolean, named reasons separate. eligible=first_pass+not_first_pass; unknown/not_measured excluded; percentage null below 5 eligible with insufficient_sample. model:null keeps no-lead deliveries visible; unlinked counters use observed usage model/project/UTC usage day.',
    coverage: 'global and each aggregate: merged_prs (physical),canonical_deliveries,linked_prs,linked_deliveries,ambiguous_prs,signal_known_prs,eligible,unknown,not_measured,superseded_prs,unresolved_chains,implementation/review {rows,output_tokens,api_value_usd},unlinked {rows,output_tokens,api_value_usd,by_reason}. Reasons include omp_no_branch,dsh_tui_no_branch,missing_branch,no_repository,ambiguous_branch,no_matching_branch,review_unverified,incomplete_link_evidence,after_merge. forges per host has answered,reasons and metadata/commits/parents/diffs {complete,reasons}. Machine/usage floors separate from forge completeness. Observation limited to 14-day merged scan + predecessor resolution; no unseen superseder inference.',
    requests: 'GitHub gh pull metadata/commits, commit parents/files, ancestry compare; GitLab glab MR metadata/commits, commit parents, compare and complete recursive parent/commit tree inventories (path/type/id/mode). Every request/page audited net. GitHub commit JSON can return patch text, ignored and never persisted. GitHub commit cap 250, file cap 3000; GitLab tree proof avoids silent /diff caps; incomplete/older host unknown. Delivery metadata uses at most 1,200 requests per run. PRs merged in the rolling seven-day window are read newest first with their predecessor chains. Other PRs use any remaining requests. When the budget runs out, remaining PRs report first_pass as unknown with reason request_budget. Audit reports requests used and limit. Limits of 30 pages per inventory, 40 predecessor hops per chain and 250 graph nodes. Immutable responses cached per run. Gitea host-qualified keys retained but model link/signal unsupported.' } },
  'settings.projects': { about: 'Private existing WORTHIT_HOME/settings.json config; never tracked or forwarded to agents.', fields: { first_pass_exclude: 'array of canonical repository ids, e.g. github.com/acme/app-api. Opt-out yields not_measured and excludes rate denominator, ahead of all classifiers/chains. Local output only; demo never reads settings.' } },
  folder_project: { about: 'Only in each machine scan-cache.db, never worthit.db or transported. Optional; disabled with WORTHIT_NO_CACHE or unwritable cache. Only live resolutions insert/replace; mismatched ver is ignored; path reuse remembers latest live origin.', columns: { path: 'TEXT PRIMARY KEY: folder as logged', project: 'TEXT: sanitized canonical id', resolved_at: 'TEXT: ISO live-resolution time', ver: 'INTEGER: identity-rule version (1)' } },
  'scan.result': { about: 'worthit --json: fresh headless scan, git on by default, no AI, Markdown, PNG or Chrome. The usual last-run data plus output metadata; saved last.json and get/days/sql query results are unchanged.', fields: {
    audit_log: 'root field: absolute <date>-worthit-audit.log path in the current working directory, using the shared scan audit format; null with --no-files or --demo. --no-files still updates the store; demo reads and writes no store or output files. Exit 1 after activity attempts to retain the audit and names its path on stderr, with no success JSON.',
    scan_errors: 'array of {machine, errors, error_count}: non-empty when any scanner/reader failed internally; makes dependent plans floors and weekly safe_to_post to false',
    unpriced_models_output_tokens: 'In run and weekly JSON, map from model ID to unpriced output tokens in the last seven days, including long-context output. Use unknown for absent IDs or values that cannot safely be shown as model IDs. Keep zero entries when usage was unpriced. Empty object when none.',
    warnings: 'array of human-readable disclosure notes (scan and cache errors, missing prices and a newer store schema)' } },
  'days.result': { about: 'worthit days returns a bare JSON row array on stdout. Each row includes day_basis (local for total/tool without --model, utc for --by model or any --model filter) and has_unpriced (MAX of the pricing flags, null when all are unknown). A 1 makes api_usd a lower bound and prints "worthit days: totals flagged 1 are at least the priced dollars shown" on stderr before the day basis. The final stderr line names the selected basis, in terminals and pipes: "worthit days: local days (day_provider)" or "worthit days: UTC days (day_model)". --since/--until and day/week/month grouping use that stored basis. Compare only matching bases; grouped boundaries can differ too. Usage without a model appears as unknown.' },
  'weekly.result': { about: 'worthit weekly [--hosts all|none|a,b] [--allow-partial] [--no-files]: fresh headless allowance scan; hosts default all, git/AI off. Fixed allowance template, no questions, browser UI, clipboard or posting. Exit 0 safe or explicitly allowed partial, 1 scan/no-data/render/audit/store failure, 3 unsafe with JSON still printed. Chrome/Chromium renders the PNG unless --no-files.', fields: {
    week: '{from, to}: YYYY-MM-DD rolling seven-day window', generated_at: 'ISO checkpoint time', text: 'fixed SHARE_TOPICS.allowance post', image: 'absolute <date>-worthit-share-allowance.png path, or null with --no-files; --demo uses synthetic data with null baseline/image and never reads or writes a store or files',
    audit_log: 'absolute <date>-worthit-audit.log path beside the PNG, same audit format as a plain scan; null with --no-files or --demo; checkpoint store still updated with --no-files',
    plans: 'array of {plan, usd_per_full_week, times_plan_price, proof: measured | floor, has_unpriced: boolean, change_vs_last_week_pct: whole-number percent | null, not_compared: sorted reason array, retirement_note?: string}; change rounds symmetrically (halves away from zero), normalizes negative zero, and displays 0% neutrally without an arrow; retirement_note quotes any --since statement beside a measured plan; change requires same-plan measured proof at both checkpoint endpoints; ledger changes never used',
    machines_read: 'number of machines included in the scan', machines_missing: 'array of {machine, saved_scan_at}: no fresh answer, saved scan may stand in', machines_left_out: 'saved machines with usage or unknown saved data omitted from this scan; aliases removed from SSH config stay left out until retired or covered by a fresh equivalent-machine answer', machines_retired: 'array of {machine, retired_at, last_scan_at, days_kept}; frozen retired snapshots, never missing or left out', machines_retained: 'array of {machine, days_kept, units: [{day, provider}]} as in the last-run field',
    scan_errors: 'array of {machine, errors, error_count}: non-empty when any scanner/reader failed internally; forces safe_to_post false without falsely marking the machine missing',
    unpriced_models_output_tokens: 'In run and weekly JSON, map from model ID to unpriced output tokens in the last seven days, including long-context output. Use unknown for absent IDs or values that cannot safely be shown as model IDs. Keep zero entries when usage was unpriced. Empty object when none.',
    compared_with: 'null or {generated_at, week_to, source_roots, plans: [{plan, usd_per_full_week, proof, has_unpriced?}]} from the latest earlier checkpoint ending at least six days earlier; never search past a floor; a baseline week starting before a current retirement is treated as floor without rewriting the saved checkpoint',
    moved: 'array of {plan, from, to, pct}: pct is a whole-number percent rounded symmetrically (halves away from zero); only eligible rounded absolute changes strictly greater than 5%', safe_to_post: 'false for every declared root in B; reasons include hashed root id and RFC reason code. Otherwise true iff no missing/left-out machines, no scan errors, no retained units overlap this week, and no published plan relies on missing prices; floors alone, including pre-retirement weeks, and prior retained units are safe', reasons: 'array of unsafe explanations (roots, missing/left-out machines, scan errors, overlapping retained units, unpriced usage)' } },
  weekly: { about: 'One row per worthit weekly checkpoint, including unsafe runs and --no-files. Compared endpoints must both be measured for the same plan in JSON, text and card; first checkpoint changes are null even with ledger history.', columns: {
    generated_at: 'TEXT PRIMARY KEY: ISO checkpoint time', week_to: 'TEXT: end of rolling week (YYYY-MM-DD)', safe: 'INTEGER: 1 safe to post, 0 unsafe (unaffected by --allow-partial)', json: 'TEXT: complete weekly.result JSON' } },
  totals: { about: 'Last-run usage totals. Usage uses the existing machine condition independently of plan availability: missing answers (including saved fallbacks), left-out machines, retained local days overlapping the rolling week (including a straddling day), or a week starting before retirement make it a floor. Eligible changes are whole-number percentages rounded symmetrically (halves away from zero), with negative zero normalized to 0; floors remain null. Complete Git count comparisons remain independent.', fields: {
    output_tokens_change_pct: 'number | null: null on any scan error, when either usage week is a floor, or when the previous output is zero or absent',
    api_value_change_pct: 'number | null: null on any scan error, when either usage week is a floor or includes unpriced usage, or when the previous API value is zero or absent' } },
  git: { about: 'Last-run Git data, with usage cost coverage independent of Git count coverage. buildData sets cost = allMachines && merged_prs ? API value / merged_prs : null. usageCostWithheld is the shared dashboard/card/share interpretation. Never coerce null to zero or label a partial-denominator ratio at least.', fields: {
    usd_per_merged_pr: 'number | null: nonzero merged_prs plus explicit null cost means usage withheld under a machine floor, not no PR data. Zero PRs have no denominator; numeric zero cost is usable',
    usd_per_pr_change_pct: 'number | null: needs complete PR coverage, both usage weeks free of machine and unresolved-project-usage floors, non-null current cost and a positive previous cost; otherwise not compared',
    usd_per_pr_per_day: 'array of number | null: every entry null when current usage has a machine floor' } },
  delivery: { about: 'Last-run delivery counts use independent Git coverage. usd_per_feature is number | null: null when current usage is a floor or fewer than five features exist. usd_per_feature_change_pct is null when either usage week is a floor, PR coverage is incomplete or no usable baseline exists. Costs use partial PR denominators when usage is complete but PR coverage is incomplete; label partial feature count, never at least. Delivery cards/posts keep the delivery topic with n/a and partial usage; not compared when at least five features exist and usageCostWithheld is true. Absent delivery or insufficient features keep the allowance fallback.', fields: {
    weeks: 'rows retain observed counts; usd and usd_per_feature are null with a known machine blocker at that rolling endpoint or insufficient priced days/features',
    days: '14 observed day rows; usd and usd_per_feature conservatively null for the entire series if either current or previous usage week is incomplete',
    months: 'observed monthly rows; usd and usd_per_feature conservatively null for the entire series if either source week is incomplete, even for periods extending outside those two weeks. days_with_cost is an observation count, not period proof. No historical machine proof is inferred or persisted' } },
  'git.coverage': { about: 'Last-run JSON field (worthit get git.coverage), not a SQL table. Within the git 14-day window each metric replaces stored daily counts only with full coverage; otherwise history.json and SQLite day keep per-metric MAX. False prs marks this week merged PRs, features and kind counts as floors (at least); merged_prs_change_pct, usd_per_pr_change_pct, delivery.features_change_pct, delivery.usd_per_feature_change_pct and delivery.kinds[].change_pct are number | null and are null without PR coverage. PR-derived personal bests are suppressed. When usage is complete, cost ratios retain observed values but use partial PR/feature counts, are not lower bounds, and are not compared; a machine floor withholds per-PR costs as null, while a usage-only floor retains numeric at-least per-PR costs but withholds their comparisons. False commits independently marks this week commits as at least. No commits change field exists. Outside that window counts keep MAX. Absent gh/tea/glab CLIs and explicit empty login inventories are skipped as a source with an audit note, omitted from sources, and do not reduce coverage. glab classifies each host: No token found with no login line is skipped, including gitlab.com beside a successful self-hosted login; aggregate exit 1 alone does not fail discovery. Host errors with tokens, malformed inventories, process execution failures and partial logged-in answers remain failures. glab auth status can contact gitlab.com even without a token.', fields: {
    prs: 'boolean: usagemeter and every selected forge source answered; a nonzero sync or pending meter work is uncovered but existing data is still read',
    commits: 'boolean: meter repository discovery and every local git log answered, independent of forges; newest existing checkout per repo. No checkout left is a note, not a failed source; commit coverage is false if its exact session overlaps inclusive now - 14 days through now OR a mapped meter file has mtime_ms >= now - 14 days; main Claude context may hold cwd alone. Both checks are additive. An unavailable recency query keeps MAX conservatively while readable checkouts still contribute live logs',
    sources: 'array of {source, answered, metrics, reason?}: source is usagemeter, git log, gh:<account>, glab:<host>, tea, or gitea legacy identities; gh discovery / glab discovery / tea discovery names failed discovery. answered is boolean; metrics is an array of prs and/or commits. New runs give every unanswered source a reason and one stderr line naming only that class. Reasons are rate_limited, auth, timeout, page_limit (search or pagination cap), read_failed (other command errors, unusable output, or a meter sync with work still pending even when saved data was readable), withheld (declared-root saved-only collection), and ambiguous_identity (legacy Gitea overlap). Both multi-account and older gh login output are supported. See audit notes for no-checkout retention.' } },
  'hosts.json': { about: 'worthit hosts lists SSH machines as selected, not selected or retired (JSON when piped). worthit hosts retire <machine> [--since YYYY-MM-DD] freezes run-keep/<alias>.json at run-keep/retired/<alias>.json; refuses absent/unreadable scans and suggests leaving the alias out instead. Unretire restores the snapshot and saved selection. No scan or network request.', fields: {
    selected: 'array of active SSH aliases; retired aliases are excluded even from --hosts all or an explicit alias',
    retired: 'array of {machine, retired_at, last_scan_at, since?: YYYY-MM-DD}; legacy absent key means []; retired_at defaults to now, or --since at UTC midnight, never before last_scan_at or in the future. since records the user statement. Invalid retired_at or corrupt state fails every non-demo command cleanly with exit 2: worthit: cannot read <path>: <reason>. Fix or remove it. No run writes the frozen snapshot' } },
  machines_retired: { about: 'Last-run and weekly JSON field, not a SQL table. Snapshot units inside the run window stand in for retired machines. A duplicate live host (including local) is merged with the snapshot by the whole-day/provider USD, tokens, fresh-tie rule, never summed. The partial oldest day is protected by history MAX. Pre-retirement weeks stay floors; machine notes name the alias and first possible measured week end. Missing frozen snapshots fail the run with advice to restore it or use hosts unretire; unretire with no snapshot removes retirement and reselects the alias.', fields: {
    machine: 'retired SSH alias', retired_at: 'ISO retirement time; each measured week must start on or after every retired_at', last_scan_at: 'ISO time of the frozen saved scan', days_kept: 'distinct local days whose frozen units were selected inside this run window; decreases as the window moves' } },
  retirement_conflicts: { about: 'Last-run JSON field: retired snapshots whose host answers live under another alias or locally. Machine notes say <machine> is retired but answers as <same_as>.', fields: {
    machine: 'retired SSH alias', same_as: 'answering SSH alias or this machine' } },
  'plans.change_vs_last_week_pct': { about: 'Last-run per-plan percentage change versus the measured value recorded seven days earlier, not versus recomputed ledger history.', fields: {
    value: 'whole-number percent | null, rounded symmetrically (halves away from zero), with negative zero normalized to 0 and 0% displayed neutrally without an arrow. Both this run and the plan_value row at exactly seven local calendar days earlier must be measured with known complete pricing, with the same provider and plan and a positive stored USD denominator. Calendar subtraction preserves the local date across DST; it is not 168 elapsed hours. No nearby-date or floor fallback. Null when no eligible row exists or retirement/retained units block either endpoint. Same-day runs replace the daily observation; no exact run timestamp or rolling period is implied.' } },
  'plans.weeks': { about: 'Last-run per-plan rolling allowance history. Week 0 carries its actual proof. A ledger week gets floor when any ledger row has unpriced usage, roots apply, or retirement or retained units block it; otherwise proof is absent. Ledger weeks carry no machine check and are never used for changes or labelled measured. Ordinary comparison eligibility remains unchanged. Only Claude currently has a measurable meter.', fields: {
    weeks_ago: '0 current, 1 previous, up to 11', to: 'YYYY-MM-DD week end', usd: 'API value per full weekly limit', proof: 'week 0: measured | floor; ledger week: floor for unpriced usage, roots, retirement or retained units, otherwise absent; ≥ on a history chart marks a known floor', retirement_note: 'optional field on the current plan (also weekly plans): <machine>: retired since <date>, as stated by you; printed next to a measured plan relying on --since' } },
  machines_retained: { about: 'Last-run JSON field (also available with worthit get machines_retained), not a SQL table. Older machine/local-day/provider units kept by current API-list USD, then total tokens; fresh wins a full tie. Any retained unit intersecting this week makes every plan a floor with change_vs_last_week_pct null.', fields: {
    machine: 'SSH alias, or "this machine" for local logs', days_kept: 'number of distinct local days with a saved unit selected', units: 'one {day: YYYY-MM-DD, provider: claude | codex | antigravity | omp | dsh} for every unit selected from the saved scan' } },
  day_provider: { about: 'One row per local day and tool. Stored usage never decreases on rescan: api_usd, output_tokens and requests each keep MAX on every day because tools prune logs. Later price cuts or dedupe fixes cannot lower days already stored. Git rows have separate coverage.', columns: {
    day: 'YYYY-MM-DD', provider: 'claude | codex | google (Antigravity) | omp | dsh', api_usd: 'usage priced at API list rates, in dollars', output_tokens: 'output tokens, thinking included', requests: 'model requests', has_unpriced: pricingFlag } },
  day_model: { about: 'One row per UTC day, model and tool. Stored usage never decreases on rescan: output_tokens and api_usd each keep MAX on every day because tools prune logs. Later price cuts or dedupe fixes cannot lower days already stored. --by model and any --model filter use this UTC basis, including --by total/tool; never compare UTC and local views per day.', columns: { day: 'YYYY-MM-DD (UTC)', model: 'model id as logged', provider: 'tool that used it (same values as day_provider.provider; google covers Antigravity)', output_tokens: 'output tokens', api_usd: 'priced dollars', has_unpriced: pricingFlag } },
  day: { about: 'Git activity per local day. Each metric replaces inside git\'s 14-day window only when all its sources answered; otherwise keeps per-metric MAX, including outside that window.', columns: { day: 'YYYY-MM-DD', prs: 'merged pull requests authored by the user', commits: 'commits in local repos' } },
  plan_value: { about: 'What one full weekly limit of each plan was worth, as observed on each run day. Only rows with proof = \'measured\' and has_unpriced = 0 enter monthly weekly_limit_usd averages.', columns: {
    day: 'local day of the run; the last run on that day replaces its provider row', provider: 'claude | codex | google', plan: 'plan name', usd_per_full_week: 'API-list dollars per full weekly limit', times_plan_price: 'that value divided by the weekly plan price',
    stretches: 'meter stretches pooled into the number', proof: 'measured | floor', has_unpriced: pricingFlag, source_roots: 'nullable JSON-text exact source_roots array for this observation; old null means unknown, never inferred empty. B does not activate C legacy unknown-baseline comparison guard' } },
  month: { about: 'View: day_provider summed per month and tool. In JSON months[], weekly_limit_usd and weekly_limit_readings average only plan_value rows with proof = \'measured\' and has_unpriced = 0 (null / 0 otherwise).', columns: { month: 'YYYY-MM', provider: 'tool', api_usd: 'dollars', output_tokens: 'tokens', requests: 'requests', days: 'days with data in that month', has_unpriced: 'MAX of daily flags; 1 means at least' } },
  pr_kind: { about: 'Merged pull requests you authored, from every forge (GitHub, GitLab hosts, Gitea), kept for 12 weeks.', columns: { key: 'host/owner/repo#number (GitLab: host/group/project!number)', merged_ms: 'merge time, Unix milliseconds', kind: 'from the title prefix: feat | fix | docs | test | chore | ci | refactor | perf | build | style | revert | other (no prefix)' } },
  meta: { about: 'Bookkeeping for incremental fetches.', columns: { k: 'name', v: 'value' } },
};

export const QUERY_COMMANDS = ['get', 'days', 'sql', 'schema'];
// Match standalone CLI flags only; SQL text containing "--demo" remains one statement.
const withoutDemo = argv => argv.filter(arg => arg !== '--demo' && !arg.startsWith('--demo='));
export function normalizeDemoArgs(argv) {
  if (argv.some(arg => arg.startsWith('--demo='))) fail('--demo takes no value: use `--demo`.');
  return { demo: argv.includes('--demo'), args: withoutDemo(argv) };
}
// CLI entry: prints the answer as JSON; false when argv is not a query command
export async function query(argv) {
  if (argv.includes('--skill')) { console.log(fs.readFileSync(path.join(ROOT, 'skills', 'worthit', 'SKILL.md'), 'utf8')); return true; }
  if (!QUERY_COMMANDS.includes(withoutDemo(argv)[0])) return false;
  try { out(run(argv, note => console.error(note))); } catch (e) { console.error('worthit: ' + e.message); process.exit(2); }
  return true;
}
// The same commands as a function: returns the value, with an optional day-basis note for the caller.
export function run(argv, note = () => {}) {
  const { demo, args } = normalizeDemoArgs(argv);
  argv = args;
  const cmd = argv[0], arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  if (demo && ['days', 'sql'].includes(cmd)) fail(`--demo is not supported for ${cmd}: the bundled sample has no query tables. Use \`worthit get <section> --demo\`.`);
  if (cmd === 'schema') return SCHEMA;
  if (cmd === 'get') {
    let data;
    if (demo) data = demoData();
    else {
      if (!fs.existsSync(LAST)) fail('no saved run yet. Run `worthit --json` once.');
      data = JSON.parse(fs.readFileSync(LAST, 'utf8'));
    }
    const p = argv[1] && !argv[1].startsWith('--') ? argv[1] : '';
    if (!p) return { generated_at: data.generated_at, sections: Object.keys(data), hint: 'worthit get <section>, e.g. worthit get plans, worthit get model_mix.series, worthit get plans.0.usd_per_full_week' };
    let v = data; for (const k of p.split('.')) { if (v == null || !(k in Object(v))) fail(`no "${p}" in the ${demo ? 'sample' : 'last'} run. Sections: ${Object.keys(data).join(', ')}`); v = v[k]; }
    return p.includes('.') ? v : { generated_at: data.generated_at, [p]: v };
  }
  if (cmd === 'days') {
    const group = arg('--group', 'day'), by = arg('--by', 'total'), since = arg('--since', '0000'), until = arg('--until', '9999'), tool = arg('--tool'), model = arg('--model');
    if (!['day', 'week', 'month'].includes(group) || !['total', 'tool', 'model'].includes(by)) fail('use --group day|week|month and --by total|tool|model');
    const g = group === 'day' ? 'day' : group === 'month' ? 'substr(day, 1, 7)' : "strftime('%G-W%V', day)", db = open();
    const normTool = tool === 'antigravity' ? 'google' : tool;
    const providerExpr = "CASE WHEN provider = 'antigravity' THEN 'google' ELSE provider END";
    const table = by === 'model' || model ? 'day_model' : 'day_provider';
    const dayBasis = table === 'day_model' ? 'utc' : 'local';
    const modelExpr = "COALESCE(NULLIF(NULLIF(model, '?'), ''), 'unknown')";
    const keyCol = by === 'model' ? `, ${modelExpr} AS model` : by === 'tool' ? `, ${providerExpr} AS tool` : '';
    const where = ['day >= ?', 'day <= ?'], args = [since, until];
    if (normTool) {
      if (normTool === 'google') where.push("provider IN ('google', 'antigravity')");
      else { where.push('provider = ?'); args.push(normTool); }
    }
    if (model) {
      where.push(`(model LIKE ? OR ${modelExpr} LIKE ?)`);
      const pattern = '%' + model + '%';
      args.push(pattern, pattern);
    }
    const flag = db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === 'has_unpriced') ? 'has_unpriced' : 'NULL';
    const source = table === 'day_model'
      ? `(SELECT day, model, ${providerExpr} AS provider, MAX(api_usd) AS api_usd, MAX(output_tokens) AS output_tokens,
          CASE WHEN COUNT(${flag})=COUNT(*) THEN MAX(${flag}) END AS has_unpriced FROM day_model GROUP BY 1,2,3)`
      : table;
    const rows = db.prepare(`SELECT ${g} AS period${keyCol}, ROUND(SUM(api_usd), 2) AS api_usd, SUM(output_tokens) AS output_tokens${table === 'day_provider' ? ', SUM(requests) AS requests' : ''}, COUNT(DISTINCT day) AS days
      , MAX(${flag}) AS has_unpriced, '${dayBasis}' AS day_basis FROM ${source} WHERE ${where.join(' AND ')} GROUP BY 1${keyCol ? ', 2' : ''} ORDER BY 1, api_usd DESC`).all(...args);
    if (by === 'total' && !tool && !model) { const gd = {}; for (const r of db.prepare(`SELECT ${g} AS period, SUM(prs) AS prs, SUM(commits) AS commits FROM day WHERE day >= ? AND day <= ? GROUP BY 1`).all(since, until)) gd[r.period] = r;
      for (const r of rows) { r.merged_prs = (gd[r.period] || {}).prs ?? null; r.commits = (gd[r.period] || {}).commits ?? null; } }
    if (rows.some(r => r.has_unpriced === 1)) note('worthit days: totals flagged 1 are at least the priced dollars shown');
    db.close(); note(`worthit days: ${dayBasis === 'utc' ? 'UTC' : 'local'} days (${table})`); return rows;
  }
  if (cmd === 'sql') {
    const q = (argv[1] || '').trim(); if (!/^(select|with)\b/i.test(q) || /;\s*\S/.test(q)) fail('only one read-only SELECT (or WITH … SELECT) statement is accepted. See `worthit schema`.');
    const db = open(); let rows; try { rows = db.prepare(q).all(); } catch (e) { db.close(); fail('SQL error: ' + e.message); }
    db.close(); return rows.length > 500 ? { rows: rows.slice(0, 500), truncated: true, total_rows: rows.length } : rows;
  }
  throw new Error('unknown command: ' + cmd);
}

// AI lookups use only usage tables in an in-memory database. They cannot query
// pr_kind, meta, weekly JSON, attached files or another saved identity surface.
const AGENT_TABLES = ['day_provider', 'day_model', 'day', 'plan_value', 'month'];
export function runForAgent(argv, data, note = () => {}) {
  const { demo, args } = normalizeDemoArgs(argv);
  argv = args;
  const cmd = argv[0];
  if (demo && ['days', 'sql'].includes(cmd)) return run([...argv, '--demo'], note);
  if (demo) data = demoData();
  if (cmd === 'get') {
    const section = (argv[1] || '').split('.')[0];
    if (section === 'projects' || section === 'project_activity') throw new Error('repository details are local only');
    const safe = JSON.parse(dataForAgent(data));
    if (!section) return { generated_at: safe.generated_at, sections: Object.keys(safe) };
    let v = safe;
    for (const key of argv[1].split('.')) {
      if (v == null || !Object.hasOwn(Object(v), key)) throw new Error('section unavailable to the agent');
      v = v[key];
    }
    return v;
  }
  if (cmd === 'schema') return Object.fromEntries(AGENT_TABLES.map(k => [k, SCHEMA[k]]));
  if (cmd === 'days') return run(argv, note);
  if (cmd !== 'sql') throw new Error('only get, days, sql and schema can be looked up');
  const q = (argv[1] || '').trim();
  if (!/^(select|with)\b/i.test(q) || /;\s*\S/.test(q)) throw new Error('only one usage SELECT is accepted');
  const source = open(), db = new DatabaseSync(':memory:');
  try {
    for (const table of AGENT_TABLES) {
      const cols = Object.keys(SCHEMA[table].columns);
      db.exec(`CREATE TABLE "${table}" (${cols.map(c => `"${c}"`).join(',')})`);
      if (!source.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table)) continue;
      const insert = db.prepare(`INSERT INTO "${table}" (${cols.map(c => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
      const present = new Set(source.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name));
      for (const row of source.prepare(`SELECT ${cols.map(c => present.has(c) ? `"${c}"` : `NULL AS "${c}"`).join(',')} FROM "${table}"`).all()) insert.run(...cols.map(c => row[c]));
    }
    const rows = db.prepare(q).all();
    return redactProjectValues(rows.slice(0, 500), data);
  } catch { throw new Error('AI SQL is limited to usage tables; use days or get for usage'); }
  finally { source.close(); db.close(); }
}
