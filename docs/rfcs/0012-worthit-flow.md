# RFC 0012: worthit flow

| Field | Value |
|---|---|
| Status | Draft |
| Created | 2026-12-11 |
| Issue | #287 (refs #161, #237, #239) |
| Depends on | RFC 0004 deliveries 1-2 (delivery rows, the branch link), RFC 0010 (`pr_evidence`) |
| Relates to | RFC 0011 (this command ships under the merged name after the move, section 9) |

## Summary

`worthit flow` is a one-screen daily view for a person who runs coding agents every day. It prints
five numbers against their own 7-day baselines, where the lead time of the last day's merged PRs went,
and at most three changes to try today. Each change is a command or a config diff from a fixed
catalog. It runs as a lease and is judged later by the same number on the same scope.

It works from local logs and `gh` alone, stays read-only towards the person's files and repositories,
and uploads nothing. It reads three new kinds of forge data (closed-unmerged PRs, reviews, CI runs),
each named in section 7. It adds three tables to `worthit.db` (sections 4.3, 5 and 7).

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

### 1. Population, window and baseline

**Window.** "Today" is the 24 hours that end when the run starts. The baseline is the 7 × 24 hours
before that. Both come from the same run and the same sources. RFC 0004's discovery already covers 14
days (`src/collect.mjs:333`), so the 8 days flow needs are in hand.

**Population.** A PR is in the flow population when it merged in the window and is a delivery with
implementation usage linked to it (a review-only link is not enough), and no unresolved flag holds it
(section 5).
A supersede chain counts once, as in RFC 0004. The screen prints the population next to the raw count
("9 PRs with linked work of 11 merged"), so a PR left out is visible, not silent.

**Measured, floor or withheld.** Each number below is one of three things:

- **measured:** every input is complete;
- **floor**: printed as "at least". This is allowed only where the missing input can only push the
  true value up;
- **withheld**: printed as `—` with one reason.

Under a machine floor (`machines_missing` or `machines_left_out` non-empty), every per-PR number is
withheld, because a missing machine can change the population itself. RFC 0004 already withholds
per-PR cost in this case.

**When a lead time is a floor.** A PR's intent is the first linked usage hour. Some RFC 0004 link
reasons on a delivery mean earlier work may be missing: `scan_window`, `project_usage_incomplete`,
`unlinked_usage` and `ambiguous_branch`. Each can only move the true start earlier, so that PR's lead
time is a floor. A floor on any population PR then has these effects:

- intent to merge p50 is a floor (the median of lower bounds is a lower bound);
- CI share and the stage percentages are withheld, because a lead that is too short makes them upper
  bounds;
- fix rounds and dollars per merged PR do not depend on the lead, and keep their own rules.

**Comparison with the baseline.** A change is printed only when today and the baseline are both
measured and, for per-PR numbers, both populations hold at least 5 PRs. Otherwise the change column says
why ("floor", "4 PRs", "baseline 3 PRs"). A floor is never compared, as AGENTS.md requires.

### 2. The five numbers

| # | Number | Definition | Source today | Missing source and what prints until it exists |
|---|---|---|---|---|
| 1 | Intent to merge, p50 | Median over the population of `merged_at − intent`, in hours. **Intent** is the start of the first UTC hour with implementation usage linked to the PR (section 6). It is a proxy, as #161 names it, and the only intent this RFC uses | `project_activity` hours and branch, `pr_evidence.merged_ms` | None. Measured when every machine answers and no population PR carries a lead floor reason (section 1); a **floor** when one does; withheld under a machine floor |
| 2 | Dollars per merged PR | (linked cost of population PRs + linked cost of PRs closed unmerged in the window) ÷ population size | RFC 0004 linked cost | Closed-unmerged PRs are not discovered today (`src/collect.mjs:451` asks `is:merged` only). Until delivery 3 the line is a **floor**, "≥ $11.20 (closed PRs not read)". Withheld under a machine floor; otherwise RFC 0004's cost floor rule applies unchanged |
| 3 | CI share of lead time | Σ CI stage time ÷ Σ lead time over the population (section 3). Reruns count | None | CI runs are not read today. Until delivery 5: `— CI runs not read yet`. After it, withheld when any population PR lacks CI data. A repository whose CI runs outside GitHub Actions or GitLab pipelines gives a floor for that PR's CI time, so the share is a **floor** |
| 4 | Fix rounds per PR | Mean over the population of rounds per PR. A round is a review event on head H followed by at least one material commit before the next review event or the merge. Material is RFC 0004's nonmaterial-path rule | Local review sessions on `review/pr-<n>-<sha8>` branches (`src/delivery-models.mjs:116`) give review events with a proven head | Forge reviews are not read today. Until delivery 4, the per-PR value is null (#237), and the aggregate is a **floor** that counts local review events only. Unread reviews can only add rounds |
| 5 | Past-peak spend | API dollars, and the share of all spend, on requests whose prompt (fresh + cached input) was at least the threshold, 200,000 tokens by default. A request past the threshold belongs to a session that has not restarted or compacted below it | None | The scanner keeps prompt size per session total only (`core/extract_usage.py:579`). Delivery 2 adds `context_band` to the scan bucket key. Until then: `— prompt size not read yet`. After it: a **floor** when a machine is missing, a request is unpriced, or a tool in use does not record per-request prompt size (the line names the tool). The share is withheld under a floor; the dollars print as "at least" |

**Change units.** Intent to merge and dollars per PR change in percent. CI share and the past-peak
share change in points. Fix rounds change in rounds. A lower value is better for all five.

**The threshold.** `context_band` has fixed edges: 100k, 200k and 400k prompt tokens. The threshold
is one of these edges. It is set in `WORTHIT_HOME/settings.json` as `flow.past_peak_tokens`, and the
same edge applies to today and the baseline.

### 3. Where the lead time went

Each instant of a population PR's lead time `[intent, merged_at)` belongs to exactly one stage. The
first matching rule in this order wins, so the stages always add up to the lead time.

| Order | Stage | An instant is here when | Boundary source |
|---|---|---|---|
| 1 | Merge wait | It is at or after the **ready point**: the latest of the last material commit, the last review event and the end of the last CI run on the final head | Commit times: `pr_evidence.lineage`. Review events: local review sessions, forge reviews (delivery 4). CI: delivery 5. Merge: `pr_evidence.merged_ms` |
| 2 | CI | A CI run on one of the PR's commits was running (from its start to its end), reruns included | GitHub Actions workflow runs and their attempts; GitLab pipelines (delivery 5) |
| 3 | Review | A reviewed head H was waiting for its review: from H's commit time to the review event on H | `pr_evidence.lineage` committed times; review events as in row 1 |
| 4 | Fix rounds | It falls between a review event that was followed by a material commit and the last material commit before the next review event | Review events; `pr_evidence.lineage` with the material flag |
| 5 | Active work | A UTC hour with usage linked to the PR | `session_activity` (section 6) |
| 6 | Queue or quota | Nothing above: no linked usage, no CI, no review pending. The work waited for a seat, a quota or a person | The remainder. With a meter found on disk (section 7), the account's capped intervals become **quota** and the rest **queue**. Without one the stage is one line, "queue or quota" |

**Precision.** Usage boundaries are whole UTC hours; forge times are to the second. Stage times print
to 0.1 h. A stage that rests on a usage boundary can be off by up to an hour. The JSON says so in
`stages.precision`.

**Commit times.** Commit times are committer dates, as in RFC 0004, never push times. A commit dated
before `intent` is clipped to `intent`.

**When a source is missing.** Before delivery 4 there are no forge reviews, and before delivery 5 no CI
runs. A missing source's stage is empty, and its time falls through to the next rule that matches.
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
| `horizon_cap` | Past-peak spend | Harness on a machine | Past-peak share today is above its baseline, and the harness documents a context-limit key in its own config file. The delivery lists each key with a link to the harness's documentation | Diff to that config file, setting the key to the threshold |
| `seat_restart` | Past-peak spend | Harness on a machine | As above, for a harness with no such key | Diff adding one fixed line to the harness's user-level instructions file: "Past <threshold> prompt tokens, finish the step, write a state file and start a new session from it." |
| `model_routing` | Dollars per merged PR | Repository and PR kind (`pr_kind`) | In the last 7 days, two models each led at least 5 PRs of one kind in the repository. One costs at most half per PR as the other, with fix rounds no higher | Diff adding one line to the repository's instructions file: "<kind> PRs: start the agent with model <model>." |
| `ci_cache_split` | CI share | Repository | CI share today is above its baseline, and one job holds at least 50% of CI time. A cache step is offered when the job has none for a lockfile it reads; otherwise a split, only when the job runs a test runner with a documented shard flag | Diff to the workflow file |
| `reviewer_swap` | Fix rounds | Repository | An (implementing model, reviewing model) pair has at least 5 PRs. Its rounds per PR are at least 1.5 times another pair's in the same repository. The reviewing model comes from local review sessions | Diff changing one line in the repository's instructions file: "Review PRs led by <model> with <model>." |
| `monitor_pattern` | Dollars per merged PR | Harness on a machine | At least 20% of today's linked requests in scope had fewer than 50 output tokens. This is polling-shaped spend, counted from a new bucket counter in delivery 6 | Diff adding one fixed line to the harness's user-level instructions file: "Do not poll with sleep loops; wait for a background task's notification or a monitor." |

These thresholds are plain defaults. A delivery may change one only by amending this table.

**No dollar figure reaches an agent.** Lever text and every lever field carry no dollar amount. The
agent view (section 8.3) carries no dollar field at all.

#### 4.2 The lease

1. **At most three a day.** At most three levers are issued per local calendar day. Only one lease
   runs at a time per (target, scope). Levers are ranked by how far the target number is from its
   baseline, and ties go by catalog order.
2. **Issued.** A lever gets an id (`L1`, `L2` and so on), `issued_at` and `expires_at` = `issued_at` + 72 h.
3. **Applied.** How worthit learns that a lever was applied depends on its form:
   - A **diff** lever counts as applied at the first run that finds every added line in the target
     file. This is a local read, and worthit changes nothing.
   - A **command** lever counts as applied when the person runs `worthit flow apply <id>`. It is
     recorded "as stated by you", like `worthit hosts retire`.
   - If the added lines disappear before the verdict, the lease ends as `withdrawn`.
4. **Dropped.** A lever not applied within 24 h of `issued_at` is `dropped`.
5. **Judged.** At the first run after `expires_at`, the target number is measured on the same scope.
   It covers PRs merged (or, for past-peak, requests made) from `applied_at` to `expires_at`, and is
   compared with the baseline stored when the lever was issued.

   | Verdict | When |
   |---|---|
   | INCONCLUSIVE | Fewer than 5 PRs in scope after the apply (for past-peak: fewer than 5 sessions), or either value is a floor or withheld. The change stays as applied and no revert is printed. The same type and scope can be issued again from the next day, as a new lease |
   | KEEP | The number improved by at least 10% relative (3 points for shares, 0.2 for fix rounds) |
   | REVERT | Anything else. A lever that does not move its number is removed, so changes do not pile up. The screen prints the revert command, the same diff reversed (`worthit flow show L5 --revert \| git -C <repo> apply`, or `\| patch -d ~ -p1` for a home-level file) |

6. **Applying a diff.** `worthit flow show <id>` prints the diff. The screen prints the line that
   applies it: `worthit flow show L7 | git -C <repo> apply` for a repository file, and
   `worthit flow show L7 | patch -d ~ -p1` for a file under the home directory. worthit never runs it.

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
| `change`, `revert` | The exact diff or command printed, and its reverse |
| `file` | The target file for a diff lever, null for a command |
| `baseline` | The target number's baseline value and PR count when the lever was issued (JSON) |
| `issued_at`, `apply_by`, `expires_at`, `applied_at`, `ended_at` | ISO times |
| `state` | `offered`, `applied`, `dropped`, `withdrawn`, `judged` |
| `verdict`, `after` | `KEEP`, `REVERT`, `INCONCLUSIVE` or null; the measured value and PR count after |
| `stated_by_you` | True for a command lever marked with `worthit flow apply` |

`worthit flow unretire` writes a row in the existing `meta` table (`flow_unretired:<type>` = ISO date).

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

A flag is a fact, quoted. It is never a score per model or per person.

**What raises a flag.** A merged PR is flagged when both of these hold:

1. **Diff fact.** An added line in a test path matches the fixed skip or hardcode list.
   - Test paths match `(^|/)(tests?|__tests__|spec)/`, `[._-](test|spec)\.[a-z]+$`, `_test\.go$` or
     `(^|/)test_[^/]*\.py$`.
   - Skip markers: `.skip(`, `xit(`, `xdescribe(`, `it.todo(`, `@pytest.mark.skip`, `pytest.skip(`,
     `@unittest.skip`, `t.Skip(`, `#[ignore]`, `@Disabled`, `@Ignore`.
   - Hardcodes: `assert True`, `assert 1 == 1`, `expect(true).toBe(true)`, `assert.ok(true)`.
   - GitHub only. The commit request that the evidence walk already makes returns each file's
     `patch`, and today the walk keeps only the paths (`src/delivery-forges.mjs:86-99`). Delivery 7
     matches the added lines there before they are dropped, so no request is added. The matched line
     is kept and the patch is discarded as before.
   - GitLab merge requests are not flagged. Their walk reads tree inventories, which hold no patch
     text (`src/delivery-forges.mjs:76-78`). Reading GitLab diffs would be a new request, left for a
     later amendment.
   - A PR served from `pr_evidence` is not checked again: a merged PR does not change, and a PR cached
     before delivery 7 is never flagged.
2. **Log claim.** A session linked to the PR (section 6) has an assistant message line that matches
   the fixed claim list, for example `tests? (all )?pass`, `all tests pass(ed)?`, `make check passes`
   or `check: ok`. This is a new kind of local read: message text, not only usage metadata.
   - It reads logs on the machine that runs worthit only. SSH machines send no text.
   - A flag line says "claims read on this machine only".
   - The absence of a flag proves nothing.

**What a flag shows.** A flag prints three quotes and nothing else:

- the PR: key, path and the matched line;
- the job: the final head's test job and its conclusion, or "CI not read";
- the log line: up to 200 characters, with the session's first 8 characters and the hour.

**What a flag holds back.** A flagged PR is held: it does not count as merged in any flow number until
it is cleared. Its linked cost still counts in dollars per merged PR, like closed-unmerged work.

**Clearing.** `worthit flow clear <id> --reason intended|fixed|false_positive` records the clear "as
stated by you", with its time. The PR then counts from its merge time, and the flag stays visible in
`worthit flow flags` with its clear.

**Where flags live.** In a new table, `flow_flag`, in `WORTHIT_HOME/worthit.db`:

| Column | Meaning |
|---|---|
| `id` | `F<n>` |
| `pr` | The PR key |
| `kind` | `skip` or `hardcode` |
| `quotes` | JSON `{pr: {path, line}, job: {name, conclusion} \| null, log: {session8, hour, line}}`, each line at most 200 characters |
| `found_at`, `cleared_at`, `clear_reason` | ISO times and the stated reason |

Flags follow the same rules as `flow_lever`:

- rows are kept on the 12-week horizon of `pr_evidence`;
- `--demo` and `--no-files` write none;
- a store newer than the supported version reads none;
- the table stays out of `AGENT_TABLES`.

The quotes are the only message text and code that worthit keeps at rest. They never cross SSH, never
go into a card and never reach an agent.

### 6. The join rule

**The join.** Cost reaches a PR only through (machine, session) → commits → PR.

- **Machine and session.** The scan buckets already carry the session and come from one machine's scan
  (`core/extract_usage.py:1278`). `project_activity` drops both (`core/weekly.py:452`). Delivery 1 adds
  a new core array, `session_activity`, with
  `{machine, session, hour, provider, model, project, branch, cost_complete, output, requests, usd}`.
  `machine` is the scan's label (`this machine` or the SSH alias), as in `machines_missing`. This is a
  public contract change and goes into `worthit schema` and SKILL.md. `project_activity` is unchanged.
- **Session to commits to PR.** No log records which commits a session made. The bridge is the
  branch, as in RFC 0004:
  - a request joins a PR when its (project, branch) is the PR's head branch, and its hour is at or
    before the merge hour;
  - the PR's commits are `pr_evidence.commits`, the commits of that branch;
  - a review session joins through `review/pr-<n>-<sha8>`, whose SHA must be in those commits.
  
  This is a proxy for the session-to-commit step, and the JSON names it: `join: "branch"`. A source that
  records the commit itself, such as a workspace orchestrator found on disk (section 7), replaces the
  proxy for the sessions it covers. The JSON then says `join: "recorded"`.
- **Per request, never split.** A session that touched two branches gives each request to its own
  branch. No cost is ever divided by a ratio.
- **Never across machines.** A PR's cost is the sum of what each machine logged. A missing machine's
  share is never estimated from another machine, and never spread across the machines that answered.
  A missing machine makes the per-PR numbers withheld (section 1).
- **Closed-unmerged PRs.** These are joined by the same rule, with the close hour as the cutoff.
  - A closed PR that is a member of a supersede chain already counts in its delivery's cost (RFC 0004).
    It is matched by key and left out of the closed-unmerged sum, so it never counts twice.
  - A PR closed then reopened and merged counts once, as merged.

**A teammate without local logs.** A PR merged in a repository the person works in, by an author
whose machines worthit does not read, has merged and opened times but no linked usage.

- When such PRs are known (delivery 9), they print on one line with their count and opened-to-merge
  p50, labelled "from opening". Dollars are blank, never `$0`.
- They are never pooled into intent to merge, whose start is linked usage.
- They never enter dollars per merged PR.

**Per-PR summary export, later.** A later delivery may add an export of per-PR summaries with no
transcripts. A teammate could share it, and their cost would then join by PR key and stay on their
machine label, never divided. It is named here and not designed.

### 7. Public first, optional local pieces, network

**Public first.** `npx worthit flow` works from local logs and `gh` (or `glab`) alone.

**Optional local pieces.** Three optional pieces sharpen numbers when worthit finds them on disk at a
fixed path, which the delivery that reads each piece documents. No setting turns one on.

| Piece | What it sharpens |
|---|---|
| A meter | Splits queue or quota into quota (the linked account's capped intervals) and queue |
| A workspace orchestrator | Replaces the branch proxy with its recorded session-to-task-to-PR link, and gives exact session restart times for `seat_restart` |
| A live monitor | Gives sub-hour working and waiting times, so active work and queue are no longer whole hours |

- **A missing piece is invisible.** It never shows as an empty box, a zero or an install hint. The
  JSON lists only the pieces it found, in `sharpened_by`.
- **The baseline uses the same sources.** A number whose sharpening source does not cover the whole
  baseline window prints no change that day.

**Read-only.** flow writes only its own tables in `worthit.db`. It never changes a repository, a config
file or an instructions file. It prints the command that does, and the person runs it.

**Network.** flow uses the forge calls worthit already makes, plus these, each new:

| # | Request | Why | Limit and cache |
|---|---|---|---|
| N1 | `gh api search/issues q="is:pr is:closed is:unmerged author:<login> closed:<range>"`; GitLab `merge_requests?state=closed&author_username=<login>` | Closed-unmerged PRs for dollars per merged PR | GitHub search limit (30 a minute, shared with today's discovery), not the 1,200. Then one item request each, for the head branch, inside the 1,200. Not cached: a closed PR can reopen, so these cost requests on every run |
| N2 | `repos/<repo>/pulls/<n>/reviews`; GitLab `merge_requests/<iid>/approvals` and `notes` | Review events for fix rounds and the review stage | 1,200 budget |
| N3 | `repos/<repo>/actions/runs?branch=<head>&per_page=100`, `actions/runs/<id>/attempts/<n>` for reruns, `actions/runs/<id>/jobs` for the final head; `repos/<repo>/commits/<sha>/check-runs` for the final head when there are no Actions runs; GitLab `merge_requests/<iid>/pipelines` and `pipelines/<id>` | CI stage and CI share; the job quote of a flag | 1,200 budget |
| N4 (delivery 9) | `gh api search/issues q="is:pr is:merged repo:<repo> merged:<range>"` for repositories with linked usage in the window | The teammate line | GitHub search limit |

- Every request is audited `net`, and README "What leaves your machine" names N1-N4 in the delivery
  that adds each one.
- A reviewer is stored only as `author`, `other` or `bot`, never as a login.

**Budget arithmetic.** RFC 0010 puts a single-commit merged PR at about 8 requests, so 150 PRs a run.
N2 and N3 add about 4 per PR: one reviews page, one runs page, one or two job lists and the occasional
rerun attempt. That makes about 12, so about 100 uncached PRs per run.

flow reads come after the evidence walk, newest first, and share what is left of the 1,200. A PR whose
flow read did not fit leaves its CI and reviews unread, so its numbers follow the floor and withheld
rules above.

**The `pr_flow` cache.** A merged PR whose N2 and N3 reads completed is kept in a new table,
`pr_flow`, keyed like `pr_evidence`:

- columns: `forge, host, repo, number, ver, reviews JSON [{at, state, head_sha, by}],
  ci JSON [{sha, name, attempt, started_ms, completed_ms, conclusion}], ci_source, fetched_at`;
- the write rule, invalidation by merge time, the 12-week horizon and `WORTHIT_NO_CACHE` follow
  RFC 0010 section 2;
- a steady-state run then costs about 12 requests per new merge;
- a CI rerun after the merge is not seen. Delivery 5 states this limit in the README.

### 8. The screen

#### 8.1 One page

`worthit flow` prints one page of at most 80 columns and 24 rows, with no scrolling. Blocks that can
grow are capped, and anything more goes on a "+N" line that names the command listing it in full:

| Block | Rows at most |
|---|---|
| Machines | Part of the title line: the first missing machine, then "+N" |
| Levers | 1 heading + 2 per lever, so 7 for three levers |
| Judged | 2: the first REVERT with its revert command, else the first verdict, then "+N judged: `worthit flow levers`" |
| Lever record | 1 |
| Flags | 1: the first flag, then "+N: `worthit flow flags`" |
| Optional pieces | 1 when any piece is found, else none |

The fixed part (title, column heading, five numbers, population and two stage rows) is 10 rows. The
largest page is 10 + 7 + 2 + 1 + 1 + 1 = 22 rows. This mock is that page:

```text
worthit flow · 24 h to Fri Dec 11 14:05 · 3 of 3 machines
                            today       7-day       change
intent → merge, p50         3.4 h       4.1 h       -17%
$ per merged PR             $11.20      $9.80       +14%
CI share of lead time       22%         31%         -9 pts
fix rounds per PR           0.8         1.3         -0.5
past-peak spend             $4.10  9%   $31.70 14%  -5 pts
11 merged · 9 with linked work · 1 held by a flag · 2 closed unmerged
where 41.3 h went   queue 4%  quota 2%  active 38%  review 12%
                    CI 22%  fix rounds 9%  merge wait 13%
change today (3 of 3)
 L7  past-peak · machine A, claude code · restart at 200k   apply by Sat 14:05
     worthit flow show L7 | patch -d ~ -p1         (+1 line, instructions file)
 L8  CI share · acme/app · cache for job "test"             apply by Sat 14:05
     worthit flow show L8 | git -C ~/src/app apply (+6 lines, workflow file)
 L9  fix rounds · acme/app · reviewer swap                  apply by Sat 14:05
     worthit flow show L9 | git -C ~/src/app apply (1 line changed, AGENTS.md)
judged  L4 CI cache KEEP: CI share 31% → 19% (7 PRs) · L5 horizon cap REVERT:
        worthit flow show L5 --revert | patch -d ~ -p1
levers  9 kept · 4 reverted · 2 inconclusive · 3 dropped · retired: monitor
held    acme/app#41: .skip( added in 2 tests · session: "all tests pass"
sharpened by a meter (quota)
```

With machine B missing and before delivery 3, the top lines read:

```text
worthit flow · 24 h to Fri Dec 11 14:05 · 2 of 3 machines (B: last scan 09:12)
intent → merge, p50         —           —           withheld: machine B missing
$ per merged PR             —           —           withheld: machine B missing
CI share of lead time       —           —           withheld: machine B missing
fix rounds per PR           —           —           withheld: machine B missing
past-peak spend             ≥ $4.10     ≥ $31.70    not compared: floor
where the time went         —  withheld: machine B missing
```

With every machine answering and before delivery 3, dollars per merged PR is a floor:

```text
$ per merged PR             ≥ $11.20    ≥ $9.80     not compared: floor
```

#### 8.2 What each line prints when a number cannot be computed

| Line | Value column | Change column |
|---|---|---|
| Any per-PR number, machine floor | `—` | `withheld: <machine> missing` (first machine named, then "+N") |
| Any per-PR number, no population PR today | `—` | `no merged PR with linked work today` |
| Intent to merge | `—` when today's population is empty; `≥ x h` under a lead floor | `4 PRs` when either side has fewer than 5; `not compared: floor (<link reason>)` |
| Dollars per merged PR | `≥ $x` under a usage floor (RFC 0004 reasons) | `not compared: floor (<first reason>)` |
| CI share | `—` | `CI runs not read yet` (before delivery 5); `<n> PRs without CI data (<reason>)`; `withheld: lead time is a floor` |
| Fix rounds | `≥ x` while forge reviews are unread | `not compared: floor (reviews: local only)` |
| Past-peak spend | `—` before delivery 2; `≥ $x` under a floor | `prompt size not read yet`; `not compared: floor (<tool> has no prompt size)` |
| Stage line | Every stage with a source; unread sources named on the line; `— withheld: lead time is a floor` | `CI not read · reviews: local only` |
| Levers | `nothing to change today: <reason>` | — |
| Flags | The line is absent when there is no flag | — |
| Optional pieces | The line is absent when no piece was found | — |

#### 8.3 JSON, schema and the agent view

`worthit flow --json` mirrors the screen. The object:

```text
flow {
  window {from, to, baseline_from}
  machines_read, machines_missing, machines_left_out
  population {merged_prs, linked_prs, held_by_flag, closed_unmerged, teammate_prs}
  numbers {
    intent_to_merge_p50_h, usd_per_merged_pr, ci_share_pct, fix_rounds_per_pr, past_peak
  }   each: {today, baseline, change, change_unit, proof: measured|floor|null,
             prs, baseline_prs, reason}; past_peak adds {usd, share_pct, threshold_tokens}
  stages {lead_h, queue_or_quota_h, queue_h, quota_h, active_h, review_h, ci_h, fix_rounds_h,
          merge_wait_h, precision, not_read[], join: branch|recorded}
  levers[] {id, type, target, scope_kind, scope, form, apply, revert, file, issued_at, apply_by,
            expires_at, applied_at, state, stated_by_you}
  judged[] {id, type, target, verdict, baseline, after, prs, revert}
  lever_record {kept, reverted, inconclusive, dropped, withdrawn, since, by_type{}, retired[]}
  flags[] {id, pr, kind, quotes{pr, job, log}, found_at}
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

**What an agent can get.** `worthit get flow` gives an agent less than the person sees:

- the numbers without any dollar field, and with no PR, branch or repository identity, as RFC 0004
  requires;
- the stages;
- the lever record;
- the flag count;
- only the levers whose scope is the repository of the agent's working directory, or this machine's
  harness, with `scope` replaced by `this_repository` or `this_machine`;
- other levers are counted, not shown.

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
  - The move adds no network request.
- **Deliveries before the move.** Deliveries that merge before the move ship as `worthit flow`. They
  move with the code in RFC 0011 delivery 3 and need no change of their own.

## Deliveries

Each delivery is one issue and one PR. It updates README, `worthit schema` and SKILL.md for what it
adds, and includes a rendered image of the screen made with `--demo`. Fixture data is synthetic.

| # | Delivery | Fixture |
|---|---|---|
| 1 | `worthit flow` with intent to merge and dollars per merged PR (a floor: closed PRs not read); the population line; stages merge wait, active work and queue or quota, plus review and fix rounds from local review sessions; `session_activity`; `--json`, `get flow`; every "not read yet" line | A store with 12 synthetic merged PRs over 8 days on two machines. p50 and dollars match hand values. With machine B's scan missing, every per-PR line is withheld and names it. A session on two branches splits by request. 4 PRs today give "4 PRs" and no change. The 80 × 24 render of the worst case fits |
| 2 | Past-peak spend: `context_band` in the scan bucket key, `flow.past_peak_tokens` | Claude Code and Codex logs with requests at 150k, 210k and 450k prompt tokens. Only the last two count at 200k. A tool with no per-request prompt size makes the line a floor that names it. Bucket totals are unchanged by the new key |
| 3 | Closed-unmerged cost (N1): dollars per merged PR becomes measured | A stubbed forge with 2 closed PRs with linked usage, one of them a supersede root: it counts once. A closed-then-reopened-and-merged PR counts once, as merged. The search runs against the search limit, not the 1,200 |
| 4 | Forge reviews (N2), the `pr_flow` table, the full review and fix-rounds stages; fix rounds measured | Reviews on H1 and H2 with material commits after H1 only: 1 round. A PR with no reviews read: null per PR, and the aggregate is a floor. A bot review is stored as `bot`, with no login in the table |
| 5 | CI runs (N3): the CI stage, CI share, the job quote | Actions runs with one rerun attempt count both intervals. A repository with no CI gives 0 measured. A repository with only check runs on the final head gives a floor. Stages add up to the lead time to the second in every fixture PR |
| 6 | Levers: the catalog, `flow_lever`, lease, detection, `flow show`, `apply`, verdicts, record, retirement; the polling bucket counter | With a fixed clock: a diff lever detected at its next run; one dropped at 24 h; KEEP on 6 PRs at -12%; REVERT prints the reversed diff; INCONCLUSIVE on 4 PRs and on a floor; a fourth lever on one day is not issued; a type with 1 KEEP of 4 is retired, then unretired. No lever field holds a dollar amount. `--demo` and `--no-files` write no row. A newer store reads none |
| 7 | Flags: detection during the evidence walk, the claim read, `flow_flag`, `flow flags`, `flow clear` | A PR adding `it.skip(` with a linked session line "all tests pass" is flagged and held. The same PR without the claim is not flagged. A clear with `--reason intended` restores it to merged. Quotes are at most 200 characters, and `get flow` returns the count only |
| 8 | Optional local pieces, one PR each: a meter (quota), a workspace orchestrator (recorded join), a live monitor (sub-hour stages) | Each piece's fixture home on and off. With it off, the screen has no line, box or hint for it, and the numbers equal delivery 1-7's. With it on, only the named boundary moves |
| 9 | Later: the teammate line (N4), and the per-PR summary export, named here and designed in its own RFC or issue | A teammate PR prints merged and lead time from opening, with blank dollars, and is absent from intent to merge |

**Not in scope:** sharing the summary export, a history table of daily flow numbers (each run computes
both windows again), and any per-model or per-person score.

## Questions for the owner

1. **Should intent ever start at the closing issue?** Intent is the first linked usage hour, so the
   time an issue waited before any agent started is not in the lead time.
   - Recommended: keep one intent. Add a separate "before work started" line later, built from the PR
     body's `Closes #N` and one issue request each.
2. **What should the past-peak threshold be?**
   - Recommended: 200,000 prompt tokens by default, settable to the 100k, 200k or 400k edges.
3. **Should flag quotes be kept at rest?**
   - Recommended: yes, at most 200 characters, on the 12-week horizon, never over SSH. The patch is
     not kept, so a quote cannot be rebuilt later.
4. **Should the teammate line (N4) be built?** It adds a repository-scoped search.
   - Recommended: keep it as delivery 9, after the rest proves out.
5. **Do the levers that compare models, or add a sentence, stay in the catalog?**
   - `model_routing` and `reviewer_swap` fire on per-model cost and rounds. RFC 0004 says its rows are
     not a model ranking, and this RFC excludes per-model scores.
   - `seat_restart` and `monitor_pattern` add a fixed sentence to an instructions file, which a reader
     could take as prose advice.
   - Recommended: keep all four.
     - The two comparisons print only a diff, never the figures. They need 5 PRs on each side and are
       judged like any lever, so retirement removes them if they do not help.
     - The two sentences are fixed catalog text in an agent's own config file, not generated advice.
