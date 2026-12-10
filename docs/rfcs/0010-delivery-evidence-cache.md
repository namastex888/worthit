# RFC 0010: Keep delivery evidence for merged PRs between runs

| Field | Value |
|---|---|
| Status | In delivery |
| Created | 2026-12-09 |
| Issue | #167 (refs #160) |
| Amends | RFC 0004, section 4 ("What leaves the machine"): the 1,200-request budget and the no-cache rule |
| Depends on | RFC 0004 delivery 2 (#127) |

## Summary

A merged PR's first-pass evidence does not change after the merge, yet every run fetches it again.
This RFC keeps the proved evidence in a `pr_evidence` table in `worthit.db`. Each run then spends its
unchanged 1,200 requests only on PRs it has not proved yet, newest first. A large window resolves over
a few runs, and a steady-state run asks only about new merges.

## Motivation

- `collectDeliveryEvidence` keeps evidence in memory only (`src/delivery-forges.mjs:1`). Its request
  map lives for one run (`:30`), and the budget is 1,200 requests (`:28`). In-window PRs are read
  newest first, then older PRs (`:26-27`).
- A single-commit PR merged with a merge commit costs about 8 requests: the item, the merge commit
  (`:133`), two commit-list pages with an empty last one (`:110`, `:54`), one compare (`:147`), the
  head commit (`:169`) and two changed-file pages (`:89`). 1,200 / 8 = 150 PRs per run.
- Past about 150 PRs the oldest read `unknown` with `request_budget` on every run. #167's second
  comment shows proved PRs losing their branch, head SHA and usage link the next day. Links need
  `completeness.metadata` and `.commits` (`src/delivery-models.mjs:131`); without them the lead is
  lost and `metadata_incomplete` makes the row a floor (`:142`). A higher budget would cost every run
  up to an hour against a GitHub quota of 5,000 requests per hour that other tools share.

## Design

### 1. The cache

**Where.** The cache is a new table, `pr_evidence`, in `WORTHIT_HOME/worthit.db`. It is not a
sidecar file:

- `pr_kind` already lives in `worthit.db`, with the same PR identity and a 12-week horizon
  (`src/collect.mjs:329`, `:404`). Evidence rows age out on that horizon too.
- SQLite gives one transaction per run, and the store already carries `store_schema_version`
  (`src/collect.mjs:851`). A JSON file would need its own atomic writer and its own versioning.
- A new table, not new columns on `pr_kind`, keeps older builds writing: they never name it (RFC 0007
  section 3 shows what added columns do to their positional inserts).
- RFC 0004 said "no new table in `worthit.db`" about delivery 1's `folder_project` (RFC 0004,
  "Public contract touched"; README:316-317). This RFC departs from that on purpose, for forge
  evidence only. Forge evidence is fetched on the machine that runs worthit. It is not scan data,
  so `scan-cache.db` is the wrong home.

**What one row holds.** One merged GitHub PR or GitLab MR, built from the parsed record and never from
a raw response, whose patch text is never stored (`src/delivery-forges.mjs:72`).

| Column | Meaning |
|---|---|
| `forge`, `host`, `repo`, `number` | Primary key: `github`/`gitlab`, host, canonical repository, PR/MR number |
| `ver` | Evidence-rule version (starts at 1), like `folder_project.ver` (`src/query.mjs:84`) |
| `head_sha`, `merge_commit_sha` | The head the evidence was proved on, and the merge result it was checked against. Delivery 1 keeps `merge_commit_sha` on the record; today it stays in `item` (`:133`, `:139`) |
| `merged_ms`, `opened_ms` | Merge and opening instants, from the item |
| `branch`, `same_repository` | Head branch and same-repository flag (`src/delivery-forges.mjs:122`, `:126-127`) |
| `base_ancestors` | The proven base SHAs (JSON). The pre-merge target is not kept: only the walk reads it (`:146-155`) |
| `supersedes` | The derived reference, as JSON `{key}`, `{reason}` or null (`:128`). Not the title |
| `commits` | JSON list of the PR's commit SHAs |
| `lineage` | JSON `[{sha, parents, committed_at, base_integration, material}]`. `material` is the result of the nonmaterial-path test (`src/delivery-models.mjs:12-15`): true, false or null when the paths were incomplete. Not the file names |
| `completeness`, `reasons` | Exactly as the walk ended (JSON) |
| `fetched_at` | ISO time of the network read that produced the row |

**Why the lookup key has no head SHA.** #167 asks for a key with forge, repository, number and head
SHA. The head SHA is learned only from the item request (`src/delivery-forges.mjs:118`, `:123`), so a
lookup that needs it always costs a request. The head SHA is therefore an identity column that every
write and every revalidation checks, not part of the lookup.

**Which records are written.** A record is written only when all of these hold:

1. the item says it is merged (`merged_at` present, `:121`);
2. `completeness.metadata` is true;
3. every reason is in a fixed list of outcomes that the PR's own history decides:
   `rewritten_or_unproven_merge`, `unproven_parent_roles`, `non_base_merge`, `github_commits_cap`,
   `github_files_cap`, `lineage_budget`, `ancestry_budget`, `page_budget`.

Squash and rebase merges (`rewritten_or_unproven_merge`, `:134`, `:140`) are kept: their branch,
head SHA and commit list link usage, and the merge commit cannot change. These are never written:

- transient reasons: `request_budget`, `request_failed`, `invalid_response`, `invalid_page`,
  `missing_*`, `incomplete_*`, `commit_identity`, `duplicate_file_page`, `api_cap`;
- `chain_budget`, which each run adds after its own walk (`:214`);
- closed, unmerged supersede predecessors, which are read again on every run.

The limit reasons depend on today's limits (30 pages, 250 nodes, GitHub's list caps). Changing a limit, the
nonmaterial-path list or the record shape raises `ver`.

**Restoring a row.** Two readers consume what the table drops, so delivery 1 changes both. Otherwise a
hit would be wrong or useless:

- The chain builder derives the supersede edge from `r.title` (`src/delivery-models.mjs:68`). It prefers
  a stored `supersedes` and falls back to the title, as unit records carry only a title. Without it, a cached superseder would lose its edge and could read
  `first_try`.
- `openedSignal` needs `files` and `files_complete` per commit (`:23`, `:29-30`). It accepts the stored
  `material` instead. Without it, every hit would read `incomplete_commit`.

A parity fixture checks the result. For each cacheable record, the delivery built from the restored row
equals the delivery built from the network record.

### 2. Invalidation

A row is **used without a request** only when all of these hold:

- its `ver` is the current one;
- it passes the shape checks: `completeness.metadata` is true, `head_sha` and `merge_commit_sha`
  match the SHA pattern, the times are finite, the JSON parses, `completeness.parents` implies a
  non-empty lineage that ends at a base ancestor, and the reasons are on the list;
- its `merged_ms` equals the merge time that discovery found for that key. A key discovery did not
  list has none, so it is always revalidated: a supersede predecessor outside `ordered`, which holds
  only the PRs discovery found merged in the last 14 days (`src/collect.mjs:333`, `:600`, `:607`).

Discovery's merge time is independent: GitHub search's `merged_at` (`src/collect.mjs:451`), the GitLab
MR list (`:568`) or the meter store (`:363`), joined into `project_prs` (`:607`). If it differs, the
row is **revalidated** with one item request. The rest of the row is reused only when the number,
`head_sha`, `merge_commit_sha` and `merged_at` all match; otherwise the PR is read in full.

| Case | What happens |
|---|---|
| Force-push before merge | Nothing to invalidate: no unmerged PR is ever written, and a written head is final. A merged PR's head cannot move. |
| Repository rename | Discovery reports the new name, so the new key misses and is read in full. Old rows age out. If a new repository later takes the old name, its PR numbers carry other merge times. They are revalidated, and they fail on `head_sha`/`merge_commit_sha`. So does an old cached predecessor that a new superseder names. |
| Forge host change | The host is in the key: a miss. A different instance at the same host fails the merge-time check, then revalidation. |
| Store upgrade (worthit) | A row with another `ver` is ignored, then replaced when its PR is read again. Older builds ignore the table. |
| Store newer than supported | With `store_schema_version` above 1, the cache is neither read nor written. This is stricter than today's guard, which skips only table creation (`src/collect.mjs:403`, `:857`). |
| A bad row | Treated as a miss, never as evidence. |

**The floor rule.** A hit restores `completeness` and `reasons` exactly as stored and never raises
them. The table holds no first-pass state, no lead, no cost and no floor flag. Each run computes those
again from the evidence and its own machines and usage (`src/delivery-models.mjs:17`, `:139-146`). So
a missing or rejected row takes the network path, or `request_budget`, and lands on the floor path
that exists today. A cached row can make a PR known only by restoring a record that a network walk
had already proved complete.

### 3. Budget order

1. The existing walk (`src/delivery-forges.mjs:192`) runs unchanged, newest in-window first, then
   older PRs, with its 40-hop stop (`:196`). Where it would read a key (`:198-201`), it applies
   section 2 first: a hit costs nothing, a revalidation one item request.
2. Every request, a revalidation included, counts against the same 1,200. A cached predecessor
   outside `ordered` costs one request per run.
3. At the end, one transaction writes the new rows that qualify and deletes rows older than the
   12-week horizon.

`worthit.db` is closed at `src/collect.mjs:570`, before the evidence call at `:609`, so the delivery
opens it again. A failed cache read or write is an audit note and the run goes on without the cache,
unlike the daily store, whose failed write throws (`:933`).

Older PRs then fill in over runs. With 8 requests per PR and 400 single-commit PRs:

| Run | Requests |
|---|---|
| 1 | Newest 150, 1,200 requests |
| 2 | Next 150, 1,200 requests; the first 150 cost 0 |
| 3 | Last 100, about 800 requests |
| 4 | 0 for these PRs |

A steady-state run then costs about 8 requests per new merge. #167's fixture ("the second run
resolves the rest") would need at most 4.8 requests per PR, so the fixture below uses three runs. Only
a window with more than about 150 new merges between two runs still leaves PRs at `request_budget`.

### 4. Audit and data

The audit line at `src/delivery-forges.mjs:216` becomes:

```text
delivery metadata: 312 records from cache (3 revalidated), 41 from network, 0 not read (request_budget); used 340 of 1200 requests (180 in-window PRs)
```

A revalidation that matches counts in `from_cache` and `revalidated`; one that fails is read in full
and counts in `from_network`.

The store write gets an audit `write` line with the counts written and removed, as `worthit.db` does
(`src/collect.mjs:930`).

The delivery PR also changes these:

- `worthit schema` gains the `pr_evidence` table (`src/query.mjs` SCHEMA, next to `pr_kind`, `:138`).
  `worthit sql` reads any table (`:207`), so the table must be documented. It stays out of
  `AGENT_TABLES` (`:217`).
- The budget text is updated with the cache rule in all five places that carry it: `src/query.mjs:82`
  (and `:74`'s "no new SQL table", which then means no project-history table),
  `skills/worthit/SKILL.md:611-614`, README:378-381, RFC 0004 section 4, and the comment at
  `src/delivery-forges.mjs:1`. The README store table (README:409) and README:316-317 name the table
  and `WORTHIT_NO_CACHE`. SKILL.md names `pr_evidence` in that budget paragraph.
- If the owner answers `data` (question 1), the global `projects.delivery.coverage` gains
  `evidence: {from_cache, from_network, revalidated, not_read, requests_used, request_limit}`. It goes
  into `worthit schema` and SKILL.md in the same PR.

### 5. Privacy

- The table holds only what the run already fetches today, reduced to what the signal and the links
  use. It has no code, no patch text, no file names (a per-commit material flag instead), no title (the
  derived supersede reference instead) and no token.
- Branch, head SHA, merge time, completeness and reasons are already saved per member in
  `last.json` (`src/delivery-models.mjs:159-160`). New at rest, for 12 weeks instead of
  `last.json`'s 7 days: the merge commit, commit, parent and base SHAs, committer and opening times,
  the same-repository flag, the supersede reference, the per-commit material flag and `fetched_at`.
- It lives in `WORTHIT_HOME/worthit.db` (default `~/.worthit/`) on the machine that runs worthit. It
  is never sent over SSH, never put in a card, and never reaches the agent:
  - agent SQL copies only `AGENT_TABLES` into memory (`src/query.mjs:215-217`);
  - the agent cannot `get projects` (`:226`).
- `--git no` and `--demo` never read or write it. `WORTHIT_NO_CACHE` turns it off. This is new: today only
  the Python scanner reads that variable (`core/extract_usage.py:307`).
- Deleting the table or any row is always safe: the next run reads those PRs again.

## Deliveries

| # | Delivery | Fixtures |
|---|---|---|
| 1 | `pr_evidence`, the write rule, the hit and revalidation rule, budget order, the audit line, the text updates in section 4 and the `worthit schema` table | (a) #167's case, made to fit the arithmetic: 400 synthetic merged PRs with distinct commits and a stubbed forge. Run 1 proves the newest 150. Run 2 proves the next 150 with 0 requests for the first 150. Run 3 proves the last 100. Run 4 makes 0 requests for them, and no run passes 1,200. (b) A recreated repository name: merge time differs, head differs, read in full; a new superseder's cached old predecessor fails revalidation too. (c) A `ver` mismatch is read in full. (d) Transient reasons and a closed predecessor are not written. (e) A corrupt row (complete flags, empty lineage) under budget 0 gives `unknown` and a floor. (f) `store_schema_version` 2 reads and writes nothing. (g) Parity, a superseder included: it stays `not_first_try` on run 2. (h) Patch text, file names and the title never appear in the table. (i) With `WORTHIT_NO_CACHE=1` or `--git no`, `pr_evidence` is neither read nor written; agent SQL cannot read it. |
| 2 | Only if question 1 is `data`: `coverage.evidence`, `worthit schema`, SKILL.md | Counts match the audit line for runs 1 and 2 of fixture (a) |

**Not in scope:** fair budget shares across repositories (#231); early commit lists for PRs with usage
(#230); backing off PRs that fail the same transient way on every run (a follow-up).

## Questions for the owner

1. **Should the counts be in the data too?** Owner answer (2026-12-09): **data**. Delivery 2 (#263) adds the field.
   - `audit`: the audit line only.
   - `data` (recommended): also `projects.delivery.coverage.evidence`, so a coding agent calling
     `worthit get` through SKILL.md can say "N PRs not read yet: they resolve on later runs". This adds delivery 2 and a public field.
2. **A title edited after merge.** Owner answer (2026-12-09): **accept**. Delivery 1 documents the limit in the README. A merged PR is not read again, so a `Supersedes #N` title added
   after the PR was cached is never seen. That PR stays `first_try` when it should be `not_first_try`.
   `pr_kind` already keeps the first title's kind, and RFC 0004 cannot see unobserved superseders
   either.
   - `accept` (recommended): keep that limit and state it in the README.
   - `revalidate`: one item request per cached in-window PR on every run (about 180 requests a run in
     the example above). It checks the title and costs part of the gain.
