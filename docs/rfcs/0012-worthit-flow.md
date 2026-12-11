# RFC 0012: worthit flow

| Field | Value |
|---|---|
| Status | Draft |
| Created | 2026-12-11 |
| Issue | #287 (refs #161, #237, #239) |
| Depends on | RFC 0004 deliveries 1-2 (delivery rows, the branch link and its guards), RFC 0010 (`pr_evidence`) |
| Relates to | RFC 0011 (this command ships under the merged name after the move, section 9) |

## Summary

`worthit flow` is a one-screen daily view for a person who runs coding agents every day. It prints
five numbers against their own 7-day baselines, where the lead time of the last day's merged PRs went,
and at most three changes to try today. Each change is a command or a config diff from a fixed
catalog. It runs as a lease and is judged later by the same number on the same scope.

It works from local logs and `gh` (or `glab`) alone. It never downloads, installs, runs or syncs a
meter. It stays read-only towards the person's files and repositories, and uploads nothing. It reads
four new kinds of forge data (closed-unmerged PRs, reviews, CI runs and a PR's final diff), each named
in section 7. Besides the files a normal run already writes, which section 7 lists, it adds three
tables to `worthit.db` (sections 4.3, 5 and 7).

A number flow cannot prove is withheld, never estimated. Where a source does not exist yet, the
number is withheld or ships as a named proxy, and "Open questions" after the deliveries names the
source it waits for.

## Motivation

- worthit answers what a plan is worth and what was delivered. Totals of tokens or dollars rise on
  good and bad days alike, and nothing acts on them.
- The question a person running agents asks each morning is different: where did the time between
  starting a change and merging it go yesterday, and what should change today?
- Delivery rows (RFC 0004) already hold most of the inputs: merged PRs, branch-linked cost,
  first-pass signals and a per-PR evidence cache (RFC 0010). What they lack is time: when work
  started, how long CI and review held a PR, and how many fix rounds it took (#161, #237). They also
  lack the spend on PRs that never merged (#239).

**Off the top screen by rule:** totals, PRs opened, commits, lines of code and agent-busy hours. A new
number can join the top screen only by replacing one of the five, in an amendment to this RFC.

## Design

### 1. Population, window and proof

**Window.** "Today" is the 24 hours that end when the run starts. The baseline is the 7 × 24 hours
before that. Both come from the same run and the same sources. RFC 0004's discovery asks for 14 days
(`src/collect.mjs:333`), so the 8 days flow needs are asked for. Asking proves the range, not that
every PR in it was read. The rules below decide that, for each window on its own.

**Cohort.** A window's cohort is the PRs that merged in the window, are a delivery with implementation
usage linked to them by section 6 (a review-only link is not enough), and are not held by a flag
(section 5). A supersede chain counts once, as in RFC 0004. The screen prints the cohort next to the
raw count ("9 PRs with linked work of 11 merged"), so a PR left out is visible, not silent.

**Measured, floor or withheld.** Each number is one of three things, in each window. Today and the
baseline each carry their own value, proof and reason, in the JSON and on the screen.

- **measured:** the window's cohort is fixed and every input is complete;
- **floor:** printed as "at least". The cohort is fixed, and every missing input can only push the
  true value up;
- **withheld:** printed as `—` with one reason.

**When a cohort is fixed.** Missing evidence can add a PR to a cohort or take one out, and then no
per-PR number is even a floor. One observed delivery at $100 is not "at least $100" when a second
delivery at $20 appears once coverage returns: the true value is $60. A window's cohort is fixed only
when all three of these hold for that window:

1. **Machines and scans.** Every machine answered in this run and none is left out
   (`machines_missing` and `machines_left_out` are empty). No retained unit or retirement overlaps
   the window, and no scan error is reported. Declared source roots are a presence check, not an
   overlap check: any declared-root coverage in the run fails this condition for both windows, as
   the weekly value's guard does (`rootsPresent`, `src/collect.mjs:695-707`). A root whose window
   bounds are missing therefore cannot certify either window. These rules are carried forward
   unchanged.
2. **Forge.** Discovery answered for every account and forge (`coverage.prs`, judged on `gh` and
   `glab` only, section 7). Every merged or closed item discovered in the 14 days has complete
   metadata and complete commits. A closed item counts here because its branch decides whether a
   merged PR's link is unique (section 6).
3. **Joins.** No merged PR outside the cohort could be in it. For each such PR:
   - its opening is inside the retained scan (no `scan_window`);
   - no implementation row was left unassigned with that PR among its candidates
     (`ambiguous_branch`, `metadata_unavailable`, `incomplete_link_evidence`);
   - no implementation row in its repository before its merge hour lacks a branch or matched no item
     (`missing_branch`, `no_matching_branch`).

When a condition fails, every per-PR number of that window is withheld. The reason names the first
condition that failed: `machine B missing`, `machine B left out`, `declared source roots`,
`forge discovery incomplete`,
`closed PRs not read`, `unassigned usage in 2 repositories`.

**Floors on a fixed cohort.** With the cohort fixed, only these gaps are one-directional:

- **Lead time.** A member's earlier work may be missing when its opening predates the scan
  (`scan_window`), or when an unassigned row whose candidates are all members falls before its intent.
  That member's lead is a floor, so intent to merge p50 is a floor: the median of lower bounds of a
  fixed set is a lower bound. CI share and the stage percentages are then withheld, because a lead
  that is too short makes them upper bounds.
- **Cost.** Usage that is unpriced, or an unassigned row whose candidates are all members, makes
  dollars per merged PR a floor, since its denominator is fixed. RFC 0004's per-PR cost floor rule
  applies on top.
- **Fix rounds.** Forge reviews that were not read can only add rounds, when every member's lineage is
  proved (section 3).

Any other gap withholds.

**Spend.** Large-prompt spend (number 5) is not per PR and has no cohort. Its dollars are measured
under condition 1 and a floor when it fails: a missing machine can only add spend. Its share has its
own proof and is null unless both the large-prompt dollars and all spend are measured.

**Comparison with the baseline.** A change prints only when today and the baseline are both measured
and, for per-PR numbers, both cohorts hold at least 5 PRs. Otherwise the change column says why
("floor", "4 PRs", "baseline: unassigned usage"). A floor is never compared, as AGENTS.md
requires.

### 2. The five numbers

| # | Number | Definition | Source | Missing source and what prints until it exists |
|---|---|---|---|---|
| 1 | Intent to merge, p50 | Median over the cohort of `merged_at − intent`, in hours. **Intent** is the start of the first UTC hour with implementation usage linked to the PR (section 6). It is a proxy, as #161 names it, and the only intent this RFC uses | `session_activity` hours (section 6), `pr_evidence.merged_ms` | None. Measured, floor or withheld by section 1 |
| 2 | Dollars per merged PR | (linked cost of the cohort + linked cost of PRs held by a flag + linked cost of PRs closed unmerged in the window) ÷ cohort size. Each PR's cost counts once, by PR key | RFC 0004 linked cost; closed-unmerged PRs (N1, delivery 1) | None. Measured, floor or withheld by section 1 |
| 3 | CI share of lead time | Σ CI stage time ÷ Σ lead time over the cohort (section 3). Queue time and reruns count | CI attempts (N3, delivery 4) | Until delivery 4: `— CI runs not read yet`. After it, withheld when a member's CI was not read or only partly read. A member with a CI attempt that has no queue time of its own, such as a check run, makes the share a **floor** |
| 4 | Fix rounds per PR | Mean over the cohort of rounds per PR (section 3) | Local review sessions on `review/pr-<n>-<sha8>` branches (`src/delivery-models.mjs:116`) | Forge reviews (N2, delivery 3). Until then the per-PR value is null (#237), and the aggregate is a **floor** that counts local review events only. A member without a proved lineage withholds the number (section 3) |
| 5 | Large-prompt spend | API dollars, and the share of all spend, on requests whose prompt was at least the threshold (200,000 tokens by default). This is an **input-size proxy**. It says a request was large. It does not say that a session ran past a peak without a restart (open question O1) | The scanner chooses long-context prices from the Claude Code prompt, and from the Codex last-call input or, when that is absent, the usage delta. It keeps no band (`core/extract_usage.py:684,782-799`). Delivery 2 classifies Claude Code and Codex only, as below; unclassified usage stays on the floor path | Delivery 2 adds `context_band` to the scan bucket key. Until then: `— prompt size not read yet`. After it, the dollars are a **floor** when a machine is missing, a request is unpriced, a request is not classified by delivery 2 (the line names the tool), or the window holds buckets saved before delivery 2, whose band is unknown. The share is null under any floor |

**Prompt size by provider.** Delivery 2 classifies Claude Code and Codex only, by the prompt each
request reports:

- **Claude Code:** `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`, cache writes
  included.
- **Codex:** the request's `last_token_usage.input_tokens`, which already holds cached input. When an
  event has no `last_token_usage`, the scanner prices its long-context tier from the usage delta
  (`core/extract_usage.py:782-799`), not from a reported prompt. Delivery 2 gives that request no
  band.
- Usage with no band, from any other tool or from such a Codex event, is unclassified. It stays on
  the existing floor path: the dollars are a floor and the line names the tool.

**Change units.** Intent to merge and dollars per PR change in percent. CI share and the large-prompt
share change in points. Fix rounds change in rounds. A lower value is better for all five.

**The threshold.** `context_band` has fixed edges at 100k, 200k and 400k prompt tokens. The threshold
is one of these edges. It is set in `WORTHIT_HOME/settings.json` as `flow.large_prompt_tokens`, and the
same edge applies to today and the baseline.

### 3. Where the lead time went

Each instant of a cohort PR's lead time `[intent, merged_at)` belongs to exactly one stage. The first
matching rule in this order wins, so the stages always add up to the lead time.

| Order | Stage | An instant is here when | Boundary source |
|---|---|---|---|
| 1 | Merge wait | It is at or after the **ready point**: the latest of the last material commit, the last review event and the end of every CI interval counted in stage 2, clipped to the merge. That includes an earlier head's attempt still queued or running, so counted CI always takes priority over merge wait | Commit times: `pr_evidence.lineage`. Review events: below. CI: delivery 4. Merge: `pr_evidence.merged_ms` |
| 2 | CI | A CI attempt on one of the PR's commits was queued or running, from its queued time to its end. Reruns count. Overlapping attempts count once (their union), clipped to the lead | GitHub Actions: an attempt runs from its jobs' earliest queued time to their latest completion. GitLab pipelines: created to finished. Check runs carry a start and a completion only. Delivery 4 names each field from the forge's API documentation. An attempt with no queue time of its own counts from its start, and that PR's CI time is a floor |
| 3 | Review | A reviewed head H was waiting for its review: from H's commit time to the review event on H | `pr_evidence.lineage` committed times; review events |
| 4 | Fix rounds | It falls between a review event that was followed by a material commit and the last material commit before the next review event | Review events; `pr_evidence.lineage` with the material flag |
| 5 | Active work | A UTC hour with usage linked to the PR | `session_activity` (section 6) |
| 6 | Queue or quota | Nothing above: no linked usage, no CI, no review pending. The work waited for a seat, a quota or a person | The remainder. With a meter's existing store found on disk (section 7), the account's capped intervals become **quota** and the rest **queue**. Without one the stage is one line, "queue or quota" |

**Review events and rounds.**

- **Forge event:** a submitted review (GitHub), or an approval or review note (GitLab), at its submit
  time, on the head SHA it names.
- **Local event:** the end of the last UTC hour with usage on a `review/pr-<n>-<sha8>` branch, on the
  head that RFC 0004's unique SHA-prefix rule proves. It is precise to the hour.
- **Combining them:** forge and local events go into one list by time. A **round** is a review event
  on head H followed by at least one material commit before the next review event or the merge.
  Material is RFC 0004's nonmaterial-path rule. Two events on the same head with no material commit
  between them give one round at most, so a review seen both locally and on the forge never counts
  twice.
- **Fallback:** some PRs have no proved lineage. Either `pr_evidence.reasons` holds a lineage reason
  (`rewritten_or_unproven_merge`, `unproven_parent_roles`, a cap or budget reason), a commit's
  materiality is unknown, or a review's head is not one of the PR's commits. Such a PR's rounds are
  null. Fix rounds per PR is then withheld for the window (`<n> PRs without proved lineage`), and the
  stage line withholds review and fix rounds. Rewritten history is open question O3.

**CI read, not read, none.** A repository has no CI, measured as 0, only when the runs read and the
check-runs read for the final head both completed and returned nothing. A read that failed or did
not fit the budget means "CI not read" for that PR, never 0.

**Precision.** Usage boundaries are whole UTC hours, and forge times are to the second. Stage times
print to 0.1 h. A stage that rests on a usage boundary can be off by up to an hour. The JSON says so in
`stages.precision`.

**Commit times.** Commit times are committer dates, as in RFC 0004, never push times. A commit dated
before `intent` is clipped to `intent`.

**When a source is missing.** Before delivery 3 there are no forge reviews, and before delivery 4 no
CI runs. A missing source's stage is empty, and its time falls through to the next rule that matches.
The stage line says what was not read: `CI not read · reviews: local only`. A stage is never printed
as 0% when its source was not read.

### 4. Levers

#### 4.1 The catalog

A lever is one entry from a fixed catalog. Each entry names the one number it targets and the scope it
is judged on. The catalog never produces prose advice or a free-form suggestion.

Every lever is shown as a command, or as a unified diff applied by a printed command. It targets
only public tools and files that exist on disk: a repository's instructions file (`AGENTS.md` or
`CLAUDE.md`), a harness's own user-level instructions file or config file, or a CI workflow file. If
nothing on disk can take the change, the lever is not offered.

| Type | Target | Scope | Fires when (defaults) | Shown as |
|---|---|---|---|---|
| `horizon_cap` | Large-prompt spend | Harness on a machine | The large-prompt share today is above its baseline, both measured, and the harness documents a context-limit key in its own config file. The delivery lists each key with a link to the harness's documentation | Diff to that config file, setting the key to the threshold |
| `seat_restart` | Large-prompt spend | Harness on a machine | As above, for a harness with no such key | Diff adding one fixed line to the harness's user-level instructions file: "Past <threshold> prompt tokens, finish the step, write a state file and start a new session from it." |
| `model_routing` | Dollars per merged PR | Repository and PR kind (`pr_kind`) | In the last 7 days, two models each led at least 5 PRs of one kind in the repository. One costs at most half per PR as the other, with fix rounds no higher | Diff adding one line to the repository's instructions file: "<kind> PRs: start the agent with model <model>." |
| `ci_cache_split` | CI share | Repository | CI share today is above its baseline, and one job holds at least 50% of CI time. A cache step is offered when the job has none for a lockfile it reads. Otherwise a split is offered, only when the job runs a test runner with a documented shard flag | Diff to the workflow file |
| `reviewer_swap` | Fix rounds | Repository | Two (implementing model, reviewing model) pairs in the same repository each have at least 5 PRs, and one pair's rounds per PR are at least 1.5 times the other's. The reviewing model comes from local review sessions | Diff changing one line in the repository's instructions file: "Review PRs led by <model> with <model>." |
| `monitor_pattern` | Dollars per merged PR | Harness on a machine | At least 20% of today's linked requests in scope had fewer than 50 output tokens. This is polling-shaped spend, counted from a new bucket counter in delivery 5 | Diff adding one fixed line to the harness's user-level instructions file: "Do not poll with sleep loops; wait for a background task's notification or a monitor." |

These thresholds are plain defaults. A delivery may change one only by amending this table.

**Dollars.** The lever text, meaning the change and its revert, carries no dollar amount. The record's
`baseline` and `after` hold the target number, which is in dollars for a lever that targets dollars
per merged PR. They stay local and never reach an agent (section 8.3).

#### 4.2 The lease

1. **At most three a day.** At most three levers are issued per local calendar day. Only one lease
   runs at a time per (target, scope).
   - A lever is offered only when its target is measured today and on the baseline.
   - **Ranking.** Each candidate's distance from its baseline is divided by its KEEP threshold below
     (10% relative, 3 points, 0.2 rounds), so unlike units compare. The largest goes first, and ties
     go by catalog order.
2. **Issued.** A lever gets an id (`L1`, `L2` and so on), `issued_at` and `expires_at` = `issued_at`
   + 72 h. A diff lever is not offered when its target file already holds its block of lines.
3. **Applied.** How worthit learns that a lever was applied depends on its form:
   - A **diff** lever counts as applied at the first run that finds the lever's whole block of added
     lines in the target file, contiguous and in order, with each line it replaces gone. A partial
     match is not applied. This is a local read, and worthit changes nothing.
   - A **command** lever counts as applied when the person runs `worthit flow apply <id>`. It is
     recorded "as stated by you", like `worthit hosts retire`.
   - If the block is no longer whole before the verdict, the lease ends as `withdrawn`.
4. **Dropped.** A lever not applied within 24 h of `issued_at` is `dropped`.
5. **Judged.** At the first run after `expires_at`, the target number is measured on the same scope.
   Measurement ends at `expires_at`. It covers PRs merged (for large-prompt spend, requests made) from
   `applied_at` to `expires_at`, and is compared with the baseline stored when the lever was issued.

   | Verdict | When |
   |---|---|
   | INCONCLUSIVE | Fewer than 5 PRs in scope after the apply (for large-prompt spend: fewer than 5 sessions), or either value is a floor or withheld, including when missing proof leaves the after value unmeasured. The change stays as applied and no revert is printed. The same type and scope can be issued again from the next day, as a new lease |
   | KEEP | The number improved by at least 10% relative (3 points for shares, 0.2 for fix rounds) |
   | REVERT | Anything else. The screen prints the revert command for the person to run, and the lease stays **revert open** until a run finds the lever's lines gone. An open revert stays on the screen. worthit never removes the change itself |

6. **Applying a diff.** `worthit flow show <id>` prints the diff. It is built at that moment from the
   lever's stored lines and the current file (section 4.3). The screen prints the line that applies
   it: `worthit flow show L7 | git -C <repo> apply` for a repository file, and
   `worthit flow show L7 | patch -d ~ -p1` for a file under the home directory. `--revert` prints the
   reverse the same way. If the file no longer takes the diff, `flow show` says so and prints the lines
   to add or remove. worthit never runs either command.

**Nothing to change is a valid day.** When no trigger fires, every number is at or better than its
baseline, or three leases already run, the lever block prints one line that says which:
`nothing to change today: every number is at or better than its 7-day baseline`.

#### 4.3 The record and retirement

- **Record.** The running record counts kept, reverted, inconclusive, dropped and withdrawn levers,
  overall and per type.
- **Retirement.** A lever type is retired when it has at least 4 KEEP or REVERT verdicts in the last
  30 days and fewer than 50% of them are KEEP.
  - A retired type is not offered again. The record line names it.
  - `worthit flow unretire <type>` brings it back, and only verdicts after that date count.

The record lives in a new table, `flow_lever`, in `WORTHIT_HOME/worthit.db`:

| Column | Meaning |
|---|---|
| `id` | Primary key, `L<n>` |
| `ver` | Lever-rule version (starts at 1) |
| `type`, `target` | Catalog type; one of the five number keys (section 8.3) |
| `scope_kind`, `scope` | `repository`, `repository_kind`, `harness_machine`; the canonical repository id, kind, harness and machine label |
| `form` | `diff` or `command` |
| `lines` | The lever's own lines only: the filled catalog text it adds, or the command. No context lines and no other file content |
| `replaced` | Null by default: flow keeps no source text at rest. A lever whose diff replaces lines (`horizon_cap`, `reviewer_swap`, a `ci_cache_split` split) is offered only after the explicit choice `flow.keep_replaced: true` in `settings.json`; without it, it is not offered. With it, this holds the lines the change replaces (a config key's old value, a changed line, a job a split replaces), the only text read from the person's file. It is kept only while it is needed to revert: it is cleared when the lease ends (dropped, withdrawn, KEEP or INCONCLUSIVE) or its revert is found applied |
| `file` | The target path of a diff lever, null for a command |
| `baseline` | The target number's baseline value and PR count when the lever was issued (JSON). It can hold dollars |
| `issued_at`, `apply_by`, `expires_at`, `applied_at`, `ended_at` | ISO times |
| `state` | `offered`, `applied`, `dropped`, `withdrawn`, `judged` |
| `verdict`, `after` | `KEEP`, `REVERT`, `INCONCLUSIVE` or null; the measured value and PR count after. It can hold dollars |
| `revert_open` | True from a REVERT verdict until a run finds the lever's lines gone |
| `stated_by_you` | True for a command lever marked with `worthit flow apply` |

`worthit flow unretire` writes one key in the existing `meta` table (`k TEXT PRIMARY KEY, v TEXT`):
`flow_unretired:<type>` = ISO date.

**Rules for the record:**

- It is a record, not a cache. Rows are kept until the person deletes them. Three rows a day stay
  small.
- Deleting the table loses the record and the retirements, and nothing else.
- `--demo` reads a demo record in memory and writes nothing.
- `--no-files` writes no row, and its levers print as "not recorded: --no-files".
- With `store_schema_version` above 1, flow neither reads nor writes `flow_lever`. The lever block then
  prints "lever record not read: the store is from a newer worthit".
- `flow_lever` stays out of `AGENT_TABLES` (`src/query.mjs:227`), as do `flow_flag` and `pr_flow`
  below.

### 5. Flags

A flag is a fact with references. It is never a score per model or per person. **Flags are off until
delivery 6** ships the final-diff read below. Before it, no PR is held and the population line has no
"held" count.

**What holds a PR.** A merged PR is held only when both of these are proved.

1. **The skip survives into the merge.** An added line in a test path of the PR's final diff (base to
   merge) matches the fixed skip or hardcode list. A line added in one commit and removed in a later
   one is not in the final diff and holds nothing.
   - Test paths match `(^|/)(tests?|__tests__|spec)/`, `[._-](test|spec)\.[a-z]+$`, `_test\.go$` or
     `(^|/)test_[^/]*\.py$`.
   - Skip markers: `.skip(`, `xit(`, `xdescribe(`, `it.todo(`, `@pytest.mark.skip`, `pytest.skip(`,
     `@unittest.skip`, `t.Skip(`, `#[ignore]`, `@Disabled`, `@Ignore`.
   - Hardcodes: `assert True`, `assert 1 == 1`, `expect(true).toBe(true)`, `assert.ok(true)`.
   - **Source:** N5, a bounded read of the PR's file list with patches (section 7). The evidence
     walk's per-commit patches (`src/delivery-forges.mjs:86-103`) cannot show that a line survived,
     so they are not used.
   - GitLab merge requests are not checked. Their walk reads tree inventories, which hold no patch
     text (`src/delivery-forges.mjs:76-78`), and a GitLab diff read is open question O4. A PR cached in
     `pr_evidence` before delivery 6 is not checked.
2. **A positive pass claim about the final head.** A session linked to the PR (section 6) has an
   assistant message line that matches the fixed claim list: `tests? (all )?pass`,
   `all tests pass(ed)?`, `make check passes` or `check: ok`.
   - The line is not negated, conditional or quoted. It holds none of `not`, `n't`, `fail`, `if `,
     `once ` or `?`, and it is not inside a quote or a code block.
   - It is tied to the final head by positive evidence in the line itself: the final SHA's first 7
     or more characters, matching no other commit of the PR, or a CI job reference that identifies
     the final head's attempt in `pr_flow.ci` unambiguously (delivery 4): its `run` id, or a job name
     that ran on the final SHA only. A job name that also ran on an earlier SHA is no tie. An hour is
     never evidence: a claim at 10:01 can match a commit made at 10:59, and a later claim can be about
     an earlier run.
   - It is tied to the change: the line names a test path or test file name in the final diff (N5).
   - When CI was read (delivery 4), the final head's test job name and conclusion are shown with it.
   - The claim read is local message text, on the machine that runs worthit only. SSH machines send no
     text. A flag says "claims read on this machine only", and the absence of a flag proves nothing.

**Unchecked counts as merged.** The PR is unchecked, and counts as merged, when any of these holds:

- the evidence is missing;
- it is truncated: GitHub cuts a large file's patch, and stops a PR's file list at 3,000 files;
- it is stale: the PR was cached before delivery 6;
- it is uncorrelated: no claim carries both ties above, whatever its hour. This holds after delivery
  6 too: a missing tie leaves the PR unchecked, never held.

**What a flag holds back.** A held PR is out of the cohort until it is cleared. Its linked cost counts
once in dollars per merged PR (section 2), by PR key, never also as closed-unmerged.

**What a flag shows.** Three references:

- the PR: key, path and the matched marker from the fixed list;
- the job: the final head's test job and its conclusion, or "CI not read";
- the claim: the matched phrase from the fixed claim list, the session's first 8 characters and the
  hour.

**Clearing.** `worthit flow clear <id> --reason intended|fixed|false_positive` records the clear "as
stated by you", with its time. The PR then counts from its merge time, and the flag stays visible in
`worthit flow flags` with its clear.

**Where flags live.** In a new table, `flow_flag`, in `WORTHIT_HOME/worthit.db`:

| Column | Meaning |
|---|---|
| `id` | `F<n>` |
| `pr` | The PR key |
| `kind` | `skip` or `hardcode` |
| `refs` | JSON `{pr: {path, marker}, job: {name, conclusion} \| null, claim: {session8, hour, phrase}}`. Markers and phrases come from the fixed lists, never from the source or the log |
| `quote` | JSON `{pr_line, log_line}` or null. Null unless `flow.keep_quotes` is on (below) |
| `found_at`, `cleared_at`, `clear_reason` | ISO times and the stated reason |

Flags follow the same rules as `flow_lever`:

- rows are kept on the 12-week horizon of `pr_evidence`;
- `--demo` and `--no-files` write none;
- a store newer than the supported version reads none;
- the table stays out of `AGENT_TABLES`.

**Text at rest.** These are the limits:

- **By default flow keeps no log or source text.** It stores markers and phrases from the fixed lists,
  paths and ids. A lever's `replaced` lines are opt-in too (`flow.keep_replaced`, section 4.3).
- **Quotes are opt-in.** `flow.keep_quotes: true` in `settings.json` keeps, per flag, the matched
  source line and the matched log line. Each is cleaned before it is written:
  - control characters and terminal escape sequences are removed;
  - the line is cut to 200 characters;
  - a line that holds anything secret-shaped is replaced whole by `[suppressed]`. Secret-shaped means
    a token, key or password pattern, a URL with credentials, or an email address;
  - quotes follow the 12-week horizon and go when the table is deleted.
- **Raw lines go nowhere else.** The claim read runs in the report process after the scan, on this
  machine. A message line never enters the scanner or its caches, the audit log (which records only
  "read <file> (claim check)"), the weekly report, a card or any agent path.

### 6. The join rule

**The join.** Cost reaches a PR only through (machine, session) → commits → PR.

- **Machine and session.** The scan buckets already carry the session and come from one machine's scan
  (`core/extract_usage.py:1278`). `project_activity` drops both (`core/weekly.py:452`). Delivery 1 adds
  a new core array, `session_activity`, with
  `{machine, session, hour, provider, model, project, branch, cost_complete, output, requests, usd}`.
  `machine` is the scan's label (`this machine` or the SSH alias), as in `machines_missing`. This is a
  public contract change and goes into `worthit schema` and SKILL.md. `project_activity` is unchanged.
- **Session to commits to PR.** No log records which commits a session made. The bridge is the
  branch, with RFC 0004's link guards (RFC 0004 section 3, `src/delivery-models.mjs:115-131`),
  unchanged. Merged and closed items form one candidate set. A usage row selects its candidate by one
  of two rules, then passes the shared guards:
  - **Review row** (branch `review/pr-<n>-<sha8>`): the items in the same repository with number n
    whose complete commits hold exactly one commit starting with that 8-character prefix. Anything but
    exactly one such item is `review_unverified`. The head branch is not used.
  - **Implementation row** (any other branch): the items whose canonical repository and head branch
    match its (project, branch) exactly, among all items discovered in the 14 days, merged and closed
    together. A branch name used by two items is `ambiguous_branch`, even when their dates differ.
  - **Shared guards, after selection:** the one candidate has same-repository metadata, complete
    metadata and complete commits (`pr_evidence.commits`), and the row's hour is at or before its
    cutoff hour: the merge hour, or for a closed item the close hour.

  This is a proxy for the session-to-commit step, and the JSON names it: `join: "branch"`.
- **Ambiguous rows stay unassigned.** A row that fails a guard is never split, never given to the
  nearest item and never counted for any PR. Section 1 decides what it does to each window: it either
  leaves the cohort open or makes a member's lead or cost a floor.
- **What each provider records.** Claude Code records a branch per request, so a session that touched
  two branches gives each request to its own branch. Codex records the branch once, in its session
  metadata (`core/extract_usage.py:736-743`), so all of a Codex session's requests carry that branch,
  and a later switch cannot be seen. Antigravity, and the tools RFC 0004 section 3 lists without a
  branch, stay unlinked. Buckets saved before branches were read stay unlinked. Open question O2 names
  the source a recorded link would need.
- **Never across machines.** A PR's cost is the sum of what each machine logged, and each dollar stays
  with the machine that logged it. A missing machine's share is never estimated from another machine,
  and never spread across the machines that answered. A missing machine withholds the per-PR numbers
  (section 1).
- **Closed-unmerged PRs.** These join by the same guards, with the close hour as the cutoff.
  - A closed PR that is a member of a supersede chain already counts in its delivery's cost (RFC 0004).
    It is matched by key and left out of the closed-unmerged sum, so it never counts twice.
  - A PR closed then reopened and merged counts once, as merged.

**A teammate without local logs.** A PR merged in a repository the person works in, by an author
whose machines worthit does not read, has merged and opened times but no linked usage.

- When such PRs are known (delivery 8), they print on one line with their count and opened-to-merge
  p50, labelled "from opening". Dollars are blank, never `$0`.
- They are never pooled into intent to merge, whose start is linked usage.
- They never enter dollars per merged PR.

**Per-PR summary export, later.** A later delivery may add an export of per-PR summaries with no
transcripts. A teammate could share it, and their cost would then join by PR key and stay on their
machine label, never divided. It is named here and not designed.

### 7. Public first, optional local pieces, network

**Public first.** `npx worthit flow` works from local logs and `gh` (or `glab`) alone. It reuses some
stages of a normal run, with their writes except the ledger append, and skips the rest:

| Stage | In flow | What it writes |
|---|---|---|
| Scan (`core/extract_usage.py`, this machine and SSH), with the retained-scan, retirement and source-root rules | Reused. It does not wait for a meter sync: it reads a meter's existing store as it is | The run directory's scans and the saved per-machine scans. **Kept:** the scanner's file cache `scan-cache.db` (`core/extract_usage.py:314-339,373-378`; `WORTHIT_NO_CACHE` turns it off), the per-tool file counts `run-counts.json` (`src/collect.mjs:112,231`), and, when a machine's scan is not read, its root coverage under `run-keep/roots` (`src/collect.mjs:132-143`, `src/source-roots.mjs:314-321`), which the next run's proof reads |
| Pricing (`core/weekly.py`) | Reused, without the ledger append | `weeks/<week>/report.json`. **Bypassed:** the append to `weeks/ledger.jsonl` (`core/weekly.py:459-482`). A ledger row is never rewritten, and flow does not sync the meter whose readings a row records |
| Forge discovery through `gh` and `glab`, and the evidence walk (RFC 0010) | Reused, unchanged | `meta` discovery watermarks, `pr_kind`, `pr_evidence` |
| Meter acquisition and sync (`meterBin`, `src/collect.mjs:260-275,330-360`) | **Skipped** | Nothing. No download, no install, no sync and no install hint. The meter source is recorded as not used, not as failed, so `coverage.prs` is judged on `gh` and `glab` alone. A PR only the meter store knows is not in flow's cohort |
| Local repository discovery from the meter store, and commit counts | Skipped | Nothing. flow needs no commit counts |
| Saving day data (the history file, the day tables, `last.json`) | Skipped | Nothing |
| The audit log | Reused | The run's audit file, with each new forge request as `net` |

flow's own writes are `flow.json` in `WORTHIT_HOME` (the last flow object, which `get flow` reads), the
tables `pr_flow`, `flow_lever` and `flow_flag`, and the `meta` key `flow_unretired:<type>`. `--no-files`
writes none of them.
It never changes a repository, a config file or an instructions file. It prints the command that
does, and the person runs it.

**Usage only a meter records.** Some tools reach the scan only through a meter's store (RFC 0004
section 3 lists them). They carry no branch, so they never join a PR or open a cohort. flow does not
sync the store, so their recent usage can be behind. When the window holds such usage, all spend is a
floor and the large-prompt share is null.

**Optional local pieces.** Three optional pieces sharpen numbers when worthit finds them on disk at a
fixed path, which the delivery that reads each piece documents. No setting turns one on.

| Piece | What it sharpens |
|---|---|
| A meter | Splits queue or quota into quota (the linked account's capped intervals) and queue |
| A workspace orchestrator | Replaces the branch proxy with its recorded session-to-task-to-PR link for the sessions it covers (`join: "recorded"`), and gives exact session restart times for `seat_restart` |
| A live monitor | Gives sub-hour working and waiting times, so active work and queue are no longer whole hours |

- **Detection only.** flow reads a piece's existing local files, read-only. It never runs, downloads,
  installs, updates or syncs a piece.
- **A missing piece is invisible.** It never shows as an empty box, a zero or an install hint. The
  JSON lists only the pieces it found, in `sharpened_by`.
- **The baseline uses the same sources.** A number whose sharpening source does not cover the whole
  baseline window prints no change that day.

**Network.** flow uses the forge calls worthit already makes, plus these, each new:

| # | Request | Why | Limit and cache |
|---|---|---|---|
| N1 (delivery 1) | Search: `gh api search/issues q="is:pr is:closed is:unmerged author:<login> closed:<range>"` over the same 14 days as merged discovery; GitLab `merge_requests?state=closed&author_username=<login>`. Then, per closed item, the existing item and commit read families: `pulls/<n>` (head branch, head SHA, `closed_at`) and the paged `pulls/<n>/commits`; GitLab `merge_requests/<iid>` and `merge_requests/<iid>/commits` | Closed-unmerged cost, and the closed branches that link uniqueness needs | Search: the GitHub search limit (30 a minute, shared with today's discovery), not the 1,200. Item and commit reads: inside the 1,200, newest first. The close time comes from the item's own `closed_at` and is stored with its source. An item whose reads did not complete is incomplete, and section 1 condition 2 then withholds its window. Not cached: a closed PR can reopen |
| N2 (delivery 3) | `repos/<repo>/pulls/<n>/reviews`; GitLab `merge_requests/<iid>/approvals` and `notes` | Review events for fix rounds and the review stage | 1,200 budget |
| N3 (delivery 4) | `repos/<repo>/actions/runs?branch=<head>&per_page=100`, `actions/runs/<id>/attempts/<n>` for reruns, `actions/runs/<id>/attempts/<n>/jobs`; `repos/<repo>/commits/<sha>/check-runs` for the final head; GitLab `merge_requests/<iid>/pipelines` and `pipelines/<id>` | CI stage and CI share; the job reference of a flag | 1,200 budget |
| N4 (delivery 8) | `gh api search/issues q="is:pr is:merged repo:<repo> merged:<range>"` for repositories with linked usage in the window | The teammate line | GitHub search limit |
| N5 (delivery 6) | `repos/<repo>/pulls/<n>/files`, paged, for a merged GitHub PR not yet checked | Flags: the final diff | 1,200 budget. GitHub stops at 3,000 files and cuts large patches. Either leaves the PR unchecked |

- Every request is audited `net`, and README "What leaves your machine" names N1-N5 in the delivery
  that adds each one.
- A reviewer is stored only as `author`, `other` or `bot`, never as a login.

**Budget arithmetic.** RFC 0010 puts a single-commit merged PR at about 8 requests, so 150 PRs a run.
N2 and N3 add about 4 per PR: one reviews page, one runs page, one or two job lists and the occasional
rerun attempt. N5 adds about 1. That makes about 13, so about 90 uncached PRs per run. N1 adds about 2
per closed item from the same budget.

flow reads come after the evidence walk, newest first, and share what is left of the 1,200. A PR whose
flow read did not fit leaves its CI and reviews unread and its flag unchecked. Its numbers then follow
the floor and withheld rules above.

**The `pr_flow` cache.** A merged PR's flow reads are kept in a new table, `pr_flow`, keyed like
`pr_evidence`:

- columns: `forge, host, repo, number, ver, merged_ms, reviews JSON [{at, state, head_sha, by}],
  reviews_complete, ci JSON [{sha, run, attempt, queued_ms, started_ms, completed_ms, conclusion}],
  ci_source, ci_complete, flag_check (held|clear|unchecked|null), fetched_at`;
- each part is kept once its own reads complete. A part whose reads did not complete is read again on
  the next run, so delivery 3 can cache reviews before delivery 4 reads CI;
- the write rule, the 12-week horizon and `WORTHIT_NO_CACHE` follow RFC 0010 section 2. A row whose
  `merged_ms` differs from `pr_evidence.merged_ms` for the same key is invalid and read again;
- a steady-state run then costs about 13 requests per new merge;
- a CI rerun after the merge is not seen. Delivery 4 states this limit in the README.

### 8. The screen

#### 8.1 One page

`worthit flow` prints one page of at most 80 columns and 24 rows, with no scrolling. Blocks that can
grow are capped, and anything more goes on a "+N" line that names the command listing it in full:

| Block | Rows at most |
|---|---|
| Machines | Part of the title line: the first missing or left-out machine, then "+N" |
| Levers | 1 heading + 2 per lever, so 7 for three levers. No overflow: at most three are issued |
| Judged | 2: the first open revert with its command, else the first verdict, then "+N judged: `worthit flow levers`" on the same rows |
| Lever record | 1 |
| Flags | 1: the first flag with the claim caveat, then "+N: `worthit flow flags`" on the same row |
| Teammates | 1, from delivery 8 |
| Optional pieces | 1 when any piece is found, else none |

The fixed part (title, column heading, five numbers, population and two stage rows) is 10 rows. The
largest page is 10 + 7 + 2 + 1 + 1 + 1 + 1 = 23 rows.

**Cutting.** Display text past 80 columns is cut with `…`. A command is never cut. When a lever's
apply line would not fit, the row prints `worthit flow show L8` alone, and that command prints the
diff and the exact apply line.

This mock is the largest page. `demo/app` is a synthetic repository. It assumes
`flow.keep_replaced: true` (section 4.3). Without it, L5 and L9 are not offered.

```text
worthit flow · 24 h to Fri Dec 11 14:05 · 3 of 3 machines
                            today       7-day       change
intent → merge, p50         3.4 h       4.1 h       -17%
$ per merged PR             $11.20      $9.80       +14%
CI share of lead time       22%         31%         -9 pts
fix rounds per PR           0.8         1.3         -0.5
large-prompt spend          $4.10  9%   $31.70 14%  -5 pts
11 merged · 9 with linked work · 1 held by a flag · 2 closed unmerged
where 41.3 h went   queue 4%  quota 2%  active 38%  review 12%
                    CI 22%  fix rounds 9%  merge wait 13%
change today (3 of 3)
 L7  large prompt · machine A, claude code · restart at 200k  apply by Sat 14:05
     worthit flow show L7 | patch -d ~ -p1         (+1 line, instructions file)
 L8  CI share · demo/app · cache for job "test"               apply by Sat 14:05
     worthit flow show L8 | git -C ~/src/app apply (+6 lines, workflow file)
 L9  fix rounds · demo/app · reviewer swap                    apply by Sat 14:05
     worthit flow show L9 | git -C ~/src/app apply (1 line changed, AGENTS.md)
judged  L5 horizon cap REVERT, revert open · +1 judged: worthit flow levers
        worthit flow show L5 --revert | patch -d ~ -p1
levers  9 kept · 4 reverted · 2 inconclusive · 3 dropped · retired: monitor
held    demo/app#41 · .skip( · claim "tests pass" (this machine only)
teammates  3 PRs from opening, p50 5.2 h · dollars blank
sharpened by a meter (quota)
```

With machine B missing, the top lines read as below. A machine the person left out reads
`(B: left out)` in the title and `withheld: machine B left out` on each line.

```text
worthit flow · 24 h to Fri Dec 11 14:05 · 2 of 3 machines (B: last scan 09:12)
                            today       7-day       change
intent → merge, p50         —           —           withheld: machine B missing
$ per merged PR             —           —           withheld: machine B missing
CI share of lead time       —           —           withheld: machine B missing
fix rounds per PR           —           —           withheld: machine B missing
large-prompt spend          ≥ $4.10     ≥ $31.70    not compared: floor
where the time went         —  withheld: machine B missing
```

Each window has its own proof. With today measured and an unassigned row before a baseline merge (section 1, condition 3):

```text
intent → merge, p50         3.4 h       —           baseline: unassigned usage
```

#### 8.2 What each line prints when a number cannot be computed

The value columns show each window's own state. The change column gives the first reason.

| Line | Value column (each window) | Change column |
|---|---|---|
| Any per-PR number, machine floor | `—` | `withheld: machine B missing` or `withheld: machine B left out` (first machine named, then "+N") |
| Any per-PR number, cohort open | `—` | `withheld: forge discovery incomplete`, `withheld: closed PRs not read`, `withheld: unassigned usage in <n> repositories`; prefixed `baseline:` or `today:` when only one window is open |
| Any per-PR number, no cohort PR today | `—` | `no merged PR with linked work today` |
| Intent to merge | `≥ x h` under a lead floor | `4 PRs` when either side has fewer than 5; `not compared: floor (<link reason>)` |
| Dollars per merged PR | `≥ $x` under a cost floor | `not compared: floor (<first reason>)` |
| CI share | `—`; `≥ x%` when a member's CI attempt has no queue time | `CI runs not read yet` (before delivery 4); `<n> PRs without CI data`; `withheld: lead time is a floor`; `not compared: floor (CI queue time not read)` |
| Fix rounds | `≥ x` while forge reviews are unread; `—` without proved lineage | `not compared: floor (reviews: local only)`; `withheld: <n> PRs without proved lineage` |
| Large-prompt spend | `—` before delivery 2; `≥ $x` with no share under a floor | `prompt size not read yet`; `not compared: floor (<tool> has no prompt size)`; `not compared: floor (saved before prompt size was read)` |
| Stage line | Every stage with a source; unread sources named on the line; `— withheld: lead time is a floor` | `CI not read · reviews: local only` |
| Levers | `nothing to change today: <reason>` | — |
| Flags | Absent when there is no flag, and before delivery 6 | — |
| Teammates | Absent before delivery 8, and when there is no such PR | — |
| Optional pieces | Absent when no piece was found | — |

#### 8.3 JSON, schema and the agent view

`worthit flow --json` mirrors the screen. The object:

```text
flow {
  window {from, to, baseline_from}
  machines_read, machines_missing, machines_left_out
  population {today, baseline}
      each: {merged_prs, linked_prs, held_by_flag, closed_unmerged, cohort: fixed|open, reason}
  teammate_prs
  numbers {
    intent_to_merge_p50_h, usd_per_merged_pr, ci_share_pct, fix_rounds_per_pr, large_prompt
  }   each: {today, baseline, change, change_unit, change_reason}
      today and baseline each: {value, proof: measured|floor|null, reason, prs}
      large_prompt.today and .baseline each:
          {usd {value, proof, reason}, share_pct {value, proof, reason}}
      large_prompt adds {threshold_tokens, signal: prompt_size}
  stages {lead_h, queue_or_quota_h, queue_h, quota_h, active_h, review_h, ci_h, fix_rounds_h,
          merge_wait_h, precision, not_read[], join: branch|recorded}
  levers[] {id, type, target, scope_kind, scope, form, apply, file, issued_at, apply_by,
            expires_at, applied_at, state, stated_by_you}
  judged[] {id, type, target, verdict, baseline, after, prs, revert, revert_open}
  lever_record {kept, reverted, inconclusive, dropped, withdrawn, since, by_type{}, retired[]}
  flags[] {id, pr, kind, refs{pr, job, claim}, quote, found_at}
  nothing_to_change   null or the reason
  sharpened_by[]      only the pieces found
}
```

**What the same PR delivers to `worthit schema` and SKILL.md:**

- the `flow` object above;
- the `session_activity` array;
- the `context_band` bucket field;
- the three tables `pr_flow`, `flow_lever` and `flow_flag`;
- the commands `flow`, `flow show`, `flow apply`, `flow clear`, `flow flags`, `flow levers` and
  `flow unretire`.

Each delivery adds its own fields to both files in the same PR.

**What an agent can get.** Flow data reaches an agent only through `worthit get flow`.

- **Built, not filtered.** `get flow` builds its answer on each call from `flow.json`, the last flow
  run's object (section 7), through the allowlist below. Nothing sanitized is stored.
- **No other path.** flow never writes `last.json`, which every other `get` section reads. The generic
  agent path (`dataForAgent`, `src/project-privacy.mjs:38-41`) also drops `flow` and `session_activity`
  whole, as it drops `projects` today.
- **The allowlist, scalars only:**
  - intent to merge, CI share and fix rounds: per window `value`, `proof`, a reason code from a fixed
    list, and `change`;
  - dollars per merged PR and large-prompt spend: per window `proof` and the reason code only;
  - the stages: hours and shares, `precision` and the `not_read` codes;
  - `flag_count`;
  - `levers_in_scope`: the number of open leases whose scope is the repository of the agent's working
    directory or this machine's harness, by `type` and `state`.
- **Never to an agent:** the scoreboard (the lever record, the verdicts and the judged list) or a
  quote; a dollar value; a PR, branch, repository, path or machine label; a command, diff or line. Lease baselines and after
  values can hold dollars, and they stay local.

`session_activity` stays local, like `project_activity` (`src/query.mjs:236`).

### 9. Relation to RFC 0011

RFC 0011 moves worthit into one usagemeter. flow ships under the merged name.

- **What changes.**
  - The command is `npx usagemeter@latest flow` and `usagemeter-report flow`, with `worthit flow`
    as the alias (RFC 0011 section 3).
  - The tables live in the report store that RFC 0011 section 5 resolves (`USAGEMETER_HOME`, then
    `WORTHIT_HOME`). The `worthit.db` filename is kept.
  - The fields ship in the successor skill and in `usagemeter-report schema`, and stay equal in the
    compatibility skill and `worthit schema` (RFC 0011 section 6).
- **What does not change.**
  - The definitions, table and field names, and the measured and floor rules.
  - The native meter executable does not gain `flow`, and its store stays read-only to the report.
    flow still never runs or syncs it (section 7).
  - The move adds no network request.
- **Deliveries before the move.** Deliveries that merge before the move ship as `worthit flow`. They
  move with the code in RFC 0011 delivery 3 and need no change of their own.

## Deliveries

Each delivery is one issue and one PR. It updates README, `worthit schema` and SKILL.md for what it
adds, and includes a rendered image of the screen made with `--demo`. Fixture data is synthetic.

| # | Delivery | Fixture |
|---|---|---|
| 1 | `worthit flow` with intent to merge and dollars per merged PR; closed-unmerged discovery and reads (N1); the cohort rules and per-window proof (section 1); the population line; stages merge wait, active work and queue or quota, plus review and fix rounds from local review sessions; `session_activity`; `--json`, `get flow`; every "not read yet" line; the flow run without the meter stage (section 7) | A store with 12 synthetic merged PRs over 8 days on two machines. p50 and dollars match hand values. With machine B's scan missing, every per-PR line is withheld and names it; with B left out, the reason says so. With every machine answering but a partial forge answer (or a scan that starts after one PR opened) that hides a $20 delivery beside a $100 one, the window is withheld, not "≥ $100". Today measured with the baseline withheld by an unassigned row before a baseline merge prints both proofs. A branch reused by a merged and a closed PR leaves its rows unassigned. A Claude Code session on two branches gives each request to its branch; a Codex session's requests all carry its session branch. Two closed PRs with linked usage, one a supersede root, count once. A closed-then-reopened-and-merged PR counts once, as merged. The search runs against the search limit, not the 1,200. With no meter on disk: no meter call, no download, no install hint, and `coverage.prs` is true when `gh` answers. A flow run appends no `weeks/ledger.jsonl` row. Declared-root coverage in the run, with or without window bounds, withholds both windows. 4 PRs today give "4 PRs" and no change. The 80 × 24 render of the worst case fits |
| 2 | Large-prompt spend: `context_band` in the scan bucket key, `flow.large_prompt_tokens` | Claude Code and Codex logs with requests at 150k, 210k and 450k prompt tokens. Only the last two count at 200k, and a fresh session's first request at 210k counts too: the line is the input-size proxy. A Claude Code request whose prompt passes 200k only with its cache writes counts. A tool delivery 2 does not classify, and a Codex request without `last_token_usage`, get no band and make the line a floor that names the tool. A window with buckets saved before delivery 2 gives floor dollars and a null share. Bucket totals are unchanged by the new key |
| 3 | Forge reviews (N2), the `pr_flow` table (reviews part), the full review and fix-rounds stages; fix rounds measured | Reviews on H1 and H2 with material commits after H1 only: 1 round. The same review seen locally and on the forge: 1 round. A PR with no reviews read: null per PR, and the aggregate is a floor. A PR with `rewritten_or_unproven_merge` withholds fix rounds. A bot review is stored as `bot`, with no login in the table |
| 4 | CI attempts (N3): the CI stage, CI share, the job reference | An Actions run queued 20 minutes and running 1 minute gives 21 minutes of CI. A rerun attempt counts, and overlapping attempts count once. A repository whose runs and check-runs reads complete empty gives 0, measured; a failed read gives "CI not read". A repository with only check runs, which have no queue time, gives a floor. An earlier head's attempt still running after the final head's last attempt ends moves the ready point to its end: its minutes count as CI, not merge wait. Stages add up to the lead time to the second in every fixture PR |
| 5 | Levers: the catalog, `flow_lever`, lease, detection, `flow show`, `apply`, verdicts, record, retirement; the polling bucket counter | With a fixed clock: a diff lever detected at its next run; a file that already holds the lines gets no lever; a partial block is not applied; one dropped at 24 h; KEEP on 6 PRs at -12%; REVERT prints the reversed diff and stays revert open until the lines are gone; INCONCLUSIVE on 4 PRs, on a floor and on an after value with missing proof; ranking across percent, points and rounds follows the KEEP thresholds; a fourth lever on one day is not issued; a type with 1 KEEP of 4 is retired, then unretired with its `meta` key. A dollar-targeting lever's `baseline` holds dollars and `get flow` shows none of it; a revert with a path is absent from `get flow`. `--demo` and `--no-files` write no row. A newer store reads none. With `flow.keep_replaced` off, `horizon_cap` and `reviewer_swap` are not offered and no row holds `replaced` text; with it on, `replaced` is cleared when the lease ends |
| 6 | Flags: the final-diff read (N5), the claim read, `flow_flag`, `flow flags`, `flow clear`, `flow.keep_quotes` | A PR whose final diff adds `it.skip(` in `tests/app.test.js`, with a linked session line "all tests pass on <final sha8>: tests/app.test.js", is flagged and held, and its cost counts once. A skip added and removed before the merge is not flagged. "tests do not pass yet", a quoted claim and a claim before the final head are not flagged. "all tests pass" in the final head's commit hour with no SHA, job or path, a later claim naming an earlier head, and a claim naming the `test` job and the test path with no run id when `test` also ran on an earlier SHA, leave the PR unchecked and counted. A file list cut at 3,000 files leaves the PR unchecked and counted. With `keep_quotes` off no line is stored; with it on, a synthetic secret-shaped line is stored as `[suppressed]` and an escape sequence is removed. A clear with `--reason intended` restores the PR to merged, and `get flow` returns the count only |
| 7 | Optional local pieces, one PR each: a meter (quota), a workspace orchestrator (recorded join), a live monitor (sub-hour stages) | Each piece's fixture home on and off. With it off, the screen has no line, box or hint for it, and the numbers equal those of deliveries 1-6. With it on, only the named boundary moves, and no piece is run or written |
| 8 | Later: the teammate line (N4), and the per-PR summary export, named here and designed in its own RFC or issue | A teammate PR prints merged and lead time from opening, with blank dollars, and is absent from intent to merge |

**Not in scope:** sharing the summary export, a history table of daily flow numbers (each run computes
both windows again), and any per-model or per-person score.

## Open questions

Each row is a number or feature this Draft withholds until a source exists. Until then the screen
prints what the middle column says, and nothing is estimated.

| # | Withheld | What prints until then | Source it needs |
|---|---|---|---|
| O1 | Past-peak spend: dollars on requests made after a session crossed the threshold without a restart or compaction | Large-prompt spend, labelled as the input-size proxy (section 2) | A per-session continuity boundary for each request: session start, compaction and resume, read from the logs or from a workspace orchestrator's records. The scanner keeps none today. The rule (a crossing is the first request at or above the threshold; a restart or compaction below it resets) is set by the amendment that adds the source |
| O2 | A recorded session-to-commit join for Codex and for tools without a branch | The branch proxy with RFC 0004's guards; a later Codex branch switch is not seen | A per-request branch or commit in the logs, or a recorded link from an optional piece (section 7) |
| O3 | Fix rounds and the review split on rewritten or unproved lineage | `withheld: <n> PRs without proved lineage` | The heads a PR had before a rewrite, from the forge's PR timeline (force-push events), with a request budget |
| O4 | Flags on GitLab merge requests | No GitLab flag; the PR counts | A bounded GitLab final-diff read (`merge_requests/<iid>/diffs`), named and budgeted in an amendment |
| O5 | CI queue time for any attempt that has no queue timestamp of its own, such as a check run | CI share as a floor | A queued timestamp for each such attempt |

## Questions for the owner

1. **Should intent ever start at the closing issue?** Intent is the first linked usage hour, so the
   time an issue waited before any agent started is not in the lead time.
   - Recommended: keep one intent. Add a separate "before work started" line later, built from the PR
     body's `Closes #N` and one issue request each.
2. **Is the input-size proxy the fifth number for now, and at what threshold?** The session-history
   number needs a source no public log gives today (O1).
   - Recommended: ship it labelled "large-prompt spend", 200,000 prompt tokens by default, settable to
     the 100k, 200k or 400k edges. Replace it with past-peak spend when O1 has a source.
3. **Should flag quotes be kept at rest?**
   - Recommended: no by default. Keep markers and phrases from the fixed lists only. `flow.keep_quotes`
     opts in to cleaned lines of at most 200 characters, with secret-shaped lines suppressed, on the
     12-week horizon, never over SSH and never to an agent.
4. **Should the teammate line (N4) be built?** It adds a repository-scoped search.
   - Recommended: keep it as delivery 8, after the rest proves out.
5. **Do the levers that compare models, or add a sentence, stay in the catalog?**
   - `model_routing` and `reviewer_swap` fire on per-model cost and rounds. RFC 0004 says its rows are
     not a model ranking, and this RFC excludes per-model scores.
   - `seat_restart` and `monitor_pattern` add a fixed sentence to an instructions file, which a reader
     could take as prose advice.
   - Recommended: keep all four.
     - The two comparisons print only a diff, never the figures. They need 5 PRs on each side and are
       judged like any lever, so retirement removes them if they do not help.
     - The two sentences are fixed catalog text in an agent's own config file, not generated advice.
