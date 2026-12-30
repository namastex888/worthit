<h1 align="center">Is your AI coding plan worth it?</h1>

<p align="center">
  <b>worthit</b> prices every request in your local Claude Code, Codex and Antigravity logs at API rates<br>
  (alex usage is counted too, without a list price),
  and shows what one weekly limit of each plan was really worth. One command. Nothing to sign up for.
</p>

<div align="center">

[**npm**](https://www.npmjs.com/package/worthit) · [**Get more out of your plan**](#get-more-out-of-what-you-pay-for) · [**Share a stat**](#share-a-stat) · [**For agents**](#for-agents)

</div>

**What it answers:** what a weekly limit is worth in dollars · which plan gives more for its price · tokens and cost per model, per tool, per day · cost per merged PR · what a shipped feature costs, week by week · allowance you paid for and did not use · how much of your work runs on open models · whether a provider moved your limit.

## For humans

```sh
npx worthit@latest
```

![worthit running: a few questions, a live scan, then the dashboard](https://raw.githubusercontent.com/namastex888/worthit/dev/docs/demo.gif)

It reads the logs your AI coding tools already keep, prices every request at API list rates and shows what one full weekly limit of each plan was worth. No account, no upload. The recording is `npx worthit --demo`: the whole run on sample data. Needs Node 22.5+ and Python 3.

## Get more out of what you pay for

The numbers are only useful if they change what you do next week. Each part of the screen answers one question:

| You see | What it tells you | What to do |
|---|---|---|
| **Unused allowance** with dollars still open | You paid for capacity that resets soon | Spend it before the reset: queue the refactor, the test backfill, the long review |
| **A plan at 100% days before its reset** | You are rationing your best model | Move bulk work (search, summaries, boilerplate) to a cheaper or open model and keep the limit for the hard parts |
| **Model mix** with dollars per million tokens | Which models do your volume and what each costs | If an expensive model writes most of your tokens, try the cheap one on the easy half and compare next week |
| **Cost per feature** going up while features stay flat | More usage is not turning into more delivery | Check the Delivery block: which kind of PR grew (fixes, tests, docs) and on which day the cost jumped |
| **Cost per merged PR** going up | You are spending more for each change that ships | Look at the day it jumped: a stuck agent, a retry loop, or one very large PR |
| **The hour grid** | When your agents work and when they sit idle | Idle nights are free capacity: start long jobs before you leave |
| **Plan ranking** | What each plan gives back for its price | Keep the one that pays, question the one that does not |
| **Weekly history** | Whether a limit moved, and when | Tell a provider change from your own busy week before you blame either |

You do not have to read tables. Type a question in the bar at the bottom ("which day cost the most?", "what should I move to an open model?") and it answers with a chart. It remembers the conversation while the screen is open.

**Measured** means the plan's own meter was read and every machine answered. **At least** means some use may be
missing: a machine did not answer, a price is not known, or logs are gone. An "at least" number is never compared
week to week. **Older count** marks days saved before a counting fix. When a machine is missing, the cost per merged PR
and per feature is left out (`n/a` on screen, `null` in JSON): built from partial usage, it would look too cheap. [How to read each mark](https://github.com/namastex888/worthit/blob/dev/docs/reference.md#reading-the-numbers).

## Share a stat

```sh
npx worthit share
```

![a share card: one weekly limit in dollars, and the other plans below it](https://raw.githubusercontent.com/namastex888/worthit/dev/docs/share-card.png)

It draws a card like this from your last run, writes the post, copies the image and opens X with the text filled in. You paste the image and press Post; worthit never posts for you. You can also just type "share my open model stats" in the question bar.

Topics: `allowance` (did your weekly limits move), `delivery` (what a shipped feature costs, week by week), `open` (open vs closed models), `models`, `value`, `ranking`, `waste`, or anything in quotes: `npx worthit share "what each merged PR cost me"`.

## For agents

Install the skill (the full guide) into whatever agent you use. `npx worthit` also asks "Install the worthit skill?" on its first run and does this for you:

```sh
npx skills add namastex888/worthit
```

Every command here prints JSON when piped, with three exceptions: a bare `worthit` or `worthit --demo` draws the
dashboard, `--skill` prints Markdown, and `install-skill` shows the installer's own output.

```sh
worthit --json                   # scan now, print the week's data (no UI, no model)
worthit weekly                   # fresh allowance checkpoint for a scheduler: JSON, PNG and safety exit code
worthit hosts                    # selected, not selected and retired SSH machines
worthit hosts retire build-box [--since 2026-11-07] # keep saved days, stop asking it
worthit hosts unretire build-box  # restore its saved scan and selection
worthit get                      # sections of the last run, no scan
worthit get plans                # one section; dots walk in: plans.0.usd_per_full_week
worthit days --group month --by tool             # daily history, grouped: day|week|month by total|tool|model
worthit days --since 2026-11-01 --by model
worthit days restore                           # undo a recount of saved days (worthit days recount allows it again)
worthit sql "SELECT day, SUM(api_usd) FROM day_provider GROUP BY day"   # one read-only SELECT on the local store
worthit projects                 # saved per-project/model usage and project PR costs, no scan
worthit schema                   # tables and columns, with meanings
worthit share open               # post text, card image and X link from the last run: {topic, text, image, url, warnings}
worthit --skill                  # print the full guide
worthit install-skill            # install the skill into your coding agents
worthit --demo                   # the whole run on sample data
```

`get`, `days`, `sql`, `schema` and `projects` read what is saved: no scan, no network. `--json` and `weekly` scan now.
[What each command reads and writes](https://github.com/namastex888/worthit/blob/dev/docs/reference.md#what-each-command-reads-and-writes).

Flags for a scan (`worthit` or `worthit --json`):

| Flag | What it does |
|---|---|
| `--git yes\|no` | count commits and merged PRs (each logged-in `gh` account, Gitea when `tea` is logged in, and every logged-in `glab` host; absent or logged-out CLIs are skipped as a source), and read what each PR was from its title prefix |
| `--ai claude\|codex\|omp\|dsh\|no` | which agent writes the summary; `no` = tables only |
| `--ask "question"` | answer one question about the data, then exit; it needs an AI agent |
| `--hosts all\|none\|a,b` | also read your saved ssh machines, in parallel |
| `--days 21` | how far back to scan |
| `--fresh` | rewrite the summary even if nothing changed |
| `--no-files` | do not write the `.md`, `.png` and audit log |

## Several machines

worthit can also read your other machines over SSH, from the names in `~/.ssh/config`. Nothing is installed
there; a scan keeps its cache in `~/.worthit/` on that machine. `worthit hosts` shows the state of each one. For a machine that is gone for good, `worthit hosts retire build-box`
keeps its saved use and stops asking it; `worthit hosts unretire build-box` takes that back.
[When a week counts as measured again](https://github.com/namastex888/worthit/blob/dev/docs/reference.md#a-machine-that-will-never-answer-again).

## What leaves your machine

worthit has no server and no account. What can leave the machine:

- **Merged PRs and commits** (`--git no` turns this off): read-only requests to GitHub, GitLab and Gitea through your
  own `gh`, `glab` and `tea` logins.
- **The usage meter** (`--git no` too): if Automagik's open-source `usagemeter` is missing, it is downloaded from
  GitHub releases and its SHA256 is checked. It runs locally and publishes nothing.
- **The summary and your questions** (`--ai no` turns this off): the prompt and the week's numbers go to the AI agent
  you picked, through your own Claude, Codex, omp or dsh login. The names of repositories,
  branches and commits it knows from your data are taken out; anything else you type is sent as you typed it.
- **Your other machines** (`--hosts none` turns this off): the scanner is sent over SSH and the usage comes back.
- **The skill**, if you say yes to installing it: `npx skills add` downloads it.
- **A shared stat**: `worthit share` in a terminal opens X with the text filled in. You post it, or not. A topic in
  your own words also asks your AI agent (`--ai no` turns that off).

Every scan writes an audit log with its network activity. `share`, `hosts retire` / `unretire` and `install-skill` write
one of their own, `./<date>-worthit-<command>-audit.log`. `--no-files` writes none.

[Every request, address and limit](https://github.com/namastex888/worthit/blob/dev/docs/reference.md#network-requests-and-local-reads).

The audit log records session-log reads (Claude Code, Codex, Antigravity and alex) and cache hits, collector commands, network activity, agent calls, sent data and output writes. It does not list executable lookup (`which`), hardware probes, the `zstd` decompressor used for `.zst` logs, the account ids read from Claude and Codex login files (`.claude.json`, `auth.json`; hashed), the model names read from Gemini/Antigravity settings (`.gemini/antigravity-cli/settings.json`, `.gemini/antigravity/settings.json`, `.gemini/settings.json`), `claude-limits.jsonl` in the meter state directories, `~/.ssh/config`, all reads and writes inside worthit's own store folder (`WORTHIT_HOME`, default `~/.worthit`: its database and its sidecar files, caches, saved scans, settings and temporary files), or temporary files and working directories worthit creates under the system temporary folder, including rendering scratch and AI-agent working directories. Some store writes are listed, not all.

A dashboard run writes `./<date>-worthit.md`, `./<date>-worthit.png` and `./<date>-worthit-audit.log`; `--json` writes
only the audit log. Your history stays in `~/.worthit/` (or `WORTHIT_HOME`).
[Every file it keeps](https://github.com/namastex888/worthit/blob/dev/docs/reference.md#files).

MIT. Every merge into `dev` cuts a version; the owner decides which ones go to npm.
