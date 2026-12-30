#!/usr/bin/env node
// worthit — what your AI coding subscription is really worth. One command, everything local.
//   npx worthit                 three questions, live scan, dashboard, then a question bar (ctrl+c exits)
//   npx worthit --json          no UI: prints the week's data as JSON (for agents and scripts); writes only ./<date>-worthit-audit.log here
//   worthit hosts roots help   private registration only; declared-root machines use saved data only
//   worthit hosts · worthit hosts retire <machine> [--since YYYY-MM-DD] · worthit hosts unretire <machine>
//   worthit projects              saved project/model usage and project PR costs; no scan or network
//   worthit get [section] · worthit days [--since D --until D --group day|week|month --by total|tool|model] · worthit days restore|recount · worthit sql "SELECT …" · worthit schema · worthit --skill
//   worthit share [allowance|delivery|open|models|value|ranking|waste|"anything"]   an X-ready post and card image from your last run
//   worthit weekly [--hosts all|none|a,b] [--allow-partial] [--no-files]   fresh headless allowance checkpoint (exit 0 safe, 3 unsafe, 1 no result)
//   worthit --demo (the whole run on sample data) · worthit install-skill (adds the agent skill to your coding agents)
//   --git yes|no   --ai claude|codex|omp|dsh|no   --days 21   --hosts all|none|a,b (saved ssh machines to include)   --ask "question"   --no-files
// Writes ./<date>-worthit.md, ./<date>-worthit.png (when Chrome is installed) and ./<date>-worthit-audit.log.
process.removeAllListeners('warning'); process.on('warning', () => {});
import '../src/quiet.mjs';
import React, { useState, useEffect, useRef } from 'react';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { render, Box, Text, Static, useApp, useInput, useStdin } from 'ink';
import { PassThrough } from 'node:stream';
import { z } from 'zod';
import { defineCatalog, createSpecStreamCompiler } from '@json-render/core';
import { schema } from '@json-render/ink/schema';
import { createRenderer } from '@json-render/ink';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { blocks, C, W, bar, fg, bold, d, m, w, pad, lpad, len, strip, grad, fmtTok, usd, machineNotes, usageCostWithheld, wasteUnread, wrap, UNREAD } from '../src/draw.mjs';
import { AUDIT, scan, analyse, git, buildData, readHistory, audit, writeAudit, addAudit, has, tilde, ROOT, HOME, sshHosts, savedHosts, saveHosts } from '../src/collect.mjs';
import { settings, saveSettings } from '../src/settings.mjs';
import { activeHosts, readHosts, hostsCommand } from '../src/hosts.mjs';
import { rootsCommand, sourceRootPolicy } from '../src/source-roots.mjs';
import { query, runForAgent, QUERY_COMMANDS, normalizeDemoArgs } from '../src/query.mjs';
import { projectsResult, projectsText } from '../src/projects.mjs';
import { floorLabel } from '../src/evidence.mjs';
import { savedDayNotes } from '../src/saved-days.mjs';
import { dataForAgent, redactProjects } from '../src/project-privacy.mjs';
import { deliveryText, cardSpec, customSpec, renderCardImage, barCells, barScale, validPng, decodes } from '../src/card.mjs';
import { copyImageToClipboard } from '../src/clipboard.mjs';
import { screenshotArgs } from '../src/screenshot.mjs';
import { allowanceText, openWeekly, weeklyBaseline, prepareWeekly, saveWeekly, usageIncomplete } from '../src/weekly.mjs';
import { startPet, petLines, petSummary, PET_W } from '../src/pet.mjs';
import { demoHosts, demoScan, demoGit, demoPricing, demoData, demoSpec, demoAnswer, demoPet } from '../src/demo.mjs';

// A saved delivery result can exceed a pipe buffer. Flush queued JSON before exiting.
async function finish() { await new Promise(resolve => process.stdout.write('', resolve)); process.exit(0); }

const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const h = React.createElement, rawArgv = process.argv.slice(2);
let demoArgs;
try { demoArgs = normalizeDemoArgs(rawArgv); }
catch (e) { console.error('worthit: ' + e.message); process.exit(2); }
const argv = QUERY_COMMANDS.includes(demoArgs.args[0]) || demoArgs.args[0] === 'projects'
  ? [...demoArgs.args, ...(demoArgs.demo ? ['--demo'] : [])] : rawArgv;
const STAMP = (() => { const t = new Date(); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); })();
const flag = k => argv.includes(k), arg = (k, dflt) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : dflt; };
// share, hosts retire/unretire and install-skill keep a log of their own, one per command and day, so they never replace a scan's.
function commandAudit(command) {
  if (flag('--no-files') || flag('--demo')) return { file: null, error: null };
  const file = path.resolve(`${STAMP}-worthit-${command}-audit.log`);
  try { addAudit(file, VERSION); return { file, error: null }; }
  catch (e) { return { file: null, error: `could not write audit log ${file}: ${e.message}` }; }
}
const sayAudit = (command, { file, error }) => { if (file || error) console.error(`worthit ${command}: ${error || 'audit log: ' + file}`); };
// Fail closed before any command touches the store; demo remains completely isolated.
let hostState = { selected: [], retired: [] };
if (!flag('--demo')) {
  try { hostState = readHosts(HOME); } catch (e) { console.error('worthit: ' + e.message); process.exit(2); }
}
if (flag('--version') || flag('-v')) { console.log(VERSION); await finish(); }
if (argv[0] && !argv[0].startsWith('-') && !['get', 'days', 'sql', 'schema', 'install-skill', 'share', 'weekly', 'hosts', 'projects'].includes(argv[0])) { console.error(`worthit: unknown command "${argv[0]}". Try: worthit --help`); process.exit(2); }
// The sample has no machines to manage and nothing to install: say so before the store or the network is touched (#124).
const demoed = flag('--demo') && argv.find(a => a !== '--demo');
if (['hosts', 'install-skill'].includes(demoed)) { console.error(`worthit: --demo is not supported for ${demoed}: it would work on this computer, not on the sample.`); process.exit(2); }
if (argv[0] === 'hosts') {
  const roots = argv[1] === 'roots'; let changed = false;
  try { const result = roots ? rootsCommand(HOME, sshHosts(), argv.slice(2)) : hostsCommand(HOME, sshHosts(), argv.slice(1).filter(a => a !== '--no-files'), (file, what) => { changed = true; audit('write', `${tilde(file)}  (${what})`); });
    if (process.stdout.isTTY) console.log(roots ? result.help || (Array.isArray(result) ? result : [result]).map(r => `${r.id}: ${r.selected ? 'selected' : 'left out'} · ${r.lifecycle} · ${r.status} · reader ${r.reader_id || 'unknown'}${r.lifecycle === 'retired' && !r.last_scan_at ? ' · retired with no saved scan, as stated by you' : ''}`).join('\n') || 'No declared roots.' : Array.isArray(result) ? result.map(r => `${r.machine}: ${r.status}`).join('\n') || 'No saved SSH machines. Choose machines on your next run.' : `${result.machine}: ${result.status}`);
    else console.log(JSON.stringify(result, null, 1));
    if (changed) sayAudit('hosts', commandAudit('hosts'));
  } catch (e) { console.error('worthit hosts: ' + (roots && !e.exitCode ? 'private source-root operation failed' : e.message)); process.exit(e.exitCode || 2); }
  await finish();
}
if (argv[0] === 'projects') {
  try {
    const D = flag('--demo') ? demoData() : JSON.parse(fs.readFileSync(path.join(HOME, 'last.json'), 'utf8'));
    console.log(process.stdout.isTTY && !flag('--json') ? projectsText(D) : JSON.stringify(projectsResult(D), null, 1));
  } catch (e) { console.error('worthit projects: ' + (e.code === 'ENOENT' ? 'no saved run yet. Run `worthit --json` first.' : e.message)); process.exit(2); }
  await finish();
}
if (await query(argv)) await finish();        // get / days / sql / schema / --skill: answered from the local store, no scan
// from here on a scan would start: never from inside another worthit run (lookups above stay allowed)
if (process.env.WORTHIT_RUNNING) { console.error('worthit: started from inside another worthit run; stopping.'); process.exit(2); }
process.env.WORTHIT_RUNNING = '1';        // inherited by every program this run starts
if (flag('--help') || flag('-h')) { console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 13).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); await finish(); }
const WEEKLY = argv[0] === 'weekly';
const JSON_MODE = WEEKLY || flag('--json'), ASK = arg('--ask'), F_GIT = arg('--git'), F_AI = arg('--ai'), DAYS = +arg('--days', 21), F_HOSTS = arg('--hosts', WEEKLY ? 'all' : undefined), DEMO = flag('--demo'), NO_FILES = flag('--no-files') || DEMO, FRESH = flag('--fresh');
const VALID_AI = ['claude', 'codex', 'omp', 'dsh', 'no'], VALID_GIT = ['yes', 'no'];
if (argv.some(a => a.startsWith('--ai='))) { console.error('worthit: --ai requires a space-separated value: claude, codex, omp, dsh, or no.'); process.exit(2); }
if (argv.some(a => a.startsWith('--git='))) { console.error('worthit: --git requires a space-separated value: yes or no.'); process.exit(2); }
if (argv.includes('--ai') && !VALID_AI.includes(F_AI)) { console.error(`worthit: invalid --ai value "${F_AI ?? ''}". Use: ${VALID_AI.join(', ')}.`); process.exit(2); }
if (argv.includes('--git') && !VALID_GIT.includes(F_GIT)) { console.error(`worthit: invalid --git value "${F_GIT ?? ''}". Use: ${VALID_GIT.join(', ')}.`); process.exit(2); }
// the agent skill (skills/worthit/SKILL.md in this package and in the repo): installed into the person's coding agents with the skills CLI
const SKILL_CMD = ['npx', '-y', 'skills', 'add', 'namastex888/worthit', '-s', 'worthit', '-g', '-y'];
const SKILL_NOTE = '   (installs the worthit skill into your coding agents; npx and the skills CLI download from the network)';
if (argv[0] === 'install-skill') {
  audit('run', SKILL_CMD.join(' ') + SKILL_NOTE); commandAudit('install-skill');
  const r = spawnSync(SKILL_CMD[0], SKILL_CMD.slice(1), { stdio: 'inherit' });
  audit('note', r.error ? `npx could not start: ${r.error.message}` : `npx ended with ${r.signal || 'exit ' + r.status}; the files it wrote are listed in its own output above`);
  sayAudit('install-skill', commandAudit('install-skill'));
  if (r.status === 0) saveSettings(HOME, { skill: 'installed', skill_at: new Date().toISOString() });
  process.exit(r.status ?? 1);
}
const TTY = !!process.stdin.isTTY && !JSON_MODE;
const AGENTS = [{ id: 'claude', cli: 'claude', label: 'Claude Sonnet 5.5', model: 'claude-sonnet-5-5' }, { id: 'codex', cli: 'codex', label: 'GPT-6.1 Sol', model: 'gpt-6.1-sol' },
  { id: 'omp', cli: 'omp', label: 'omp', model: 'omp · your default model', via: 'omp -p, your default model' }, { id: 'dsh', cli: 'dsh', label: 'dsh', model: 'dsh headless', via: 'dsh headless, your DeepSeek profile' }].filter(a => has(a.cli));
if (F_AI && F_AI !== 'no' && !AGENTS.some(a => a.id === F_AI)) { console.error(`worthit: requested AI agent "${F_AI}" is not installed on PATH.`); process.exit(2); }
let DATA = null;
const RETIRED = hostState.retired;
const DETECTED = DEMO ? demoHosts : sshHosts().filter(h => !RETIRED.some(r => r.machine === h.alias)), SAVED = DEMO ? ['build-box'] : savedHosts();      // other machines: --hosts all | none | a,b; without the flag, the remembered choice (or the question)
let HOSTS = F_HOSTS == null ? (SAVED || []) : F_HOSTS === 'all' ? DETECTED.map(x => x.alias) : F_HOSTS === 'none' ? [] : F_HOSTS.split(',').filter(Boolean);
if (!DEMO) HOSTS = activeHosts(HOME, HOSTS);
// Saved report: when nothing the report is built from has changed, the model is not asked again.
const REPORT_FILE = path.join(HOME, 'report-cache.json');
// "Same data" means: same day, same ranking, level, streak and events, and no headline number moved by more than 2%.
// (An exact match would never hit while agents are working: every new request changes the totals a little.)
const reportKey = agent => { const D = DATA, t = D.totals || {}, g = D.git || {}, nums = { output_tokens: t.output_tokens, api_value_usd: t.api_value_usd, merged_prs: g.merged_prs, commits: g.commits, usd_per_merged_pr: g.usd_per_merged_pr };
  for (const p of D.plans) nums['plan_' + p.key] = p.usd_per_full_week;
  for (const x of D.waste) nums['unused_' + x.account] = x.unused_usd;
  const exact = crypto.createHash('sha256').update(JSON.stringify([D.week.to, D.machines, D.machines_missing, D.machines_left_out, D.machines_retained, D.machines_retired, D.scan_errors, D.unpriced_models_output_tokens, D.plans.map(p => [p.key, p.proof, p.has_unpriced]), wasteUnread(D), D.waste.map(x => !!x.open), g.coverage?.prs, g.coverage?.commits, (D.events || []).map(e => e.date + e.title), D.game && [D.game.level, D.game.streak_days], agent.id, agent.model, SYSTEM])).digest('hex');
  return { exact, nums }; };
const sameReport = (a, b) => !!a && !!a.nums && a.exact === b.exact && Object.keys({ ...a.nums, ...b.nums }).every(k => { const x = +a.nums[k] || 0, y = +b.nums[k] || 0; return Math.abs(x - y) <= Math.max(1, 0.02 * Math.abs(x)); });
const readReport = () => { try { return JSON.parse(fs.readFileSync(REPORT_FILE, 'utf8')); } catch { return null; } };
const saveReport = (key, agent, spec, n) => { try { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(REPORT_FILE, JSON.stringify({ key, at: new Date().toISOString(), agent: agent.model, n, spec })); audit('write', tilde(REPORT_FILE) + '  (this report, reused while the data stays the same)'); } catch { /* not fatal */ } };
const forModel = () => dataForAgent(DATA);   // the hourly grid is drawn by the harness

// ---------------------------------------------------------------- headless: --json
const SHARE = argv[0] === 'share' || flag('--share');
// Check before scan or Git activity can write. buildData rereads the latest history at merge time.
if (!DEMO && (WEEKLY || !SHARE)) {
  try { readHistory(); } catch (error) { console.error('worthit: ' + error.message); process.exit(1); }
}
if (JSON_MODE && !SHARE && !WEEKLY) {
  if (DEMO) { console.log(JSON.stringify({ worthit: VERSION, ...demoData({ git: F_GIT !== 'no' }), audit_log: null }, null, 1)); await finish(); }
  const cfg = { days: DAYS, hosts: HOSTS, git: F_GIT !== 'no' };
  const auditFile = NO_FILES ? null : path.resolve(`${STAMP}-worthit-audit.log`);
  const tick = (label, p) => { if (process.stderr.isTTY) process.stderr.write(`\r\x1b[K${label} ${p.pct == null ? '' : Math.round(p.pct * 100) + '%'} ${String(p.detail || '').slice(0, 90)}`); };
  try {
    cfg.rootPolicy = sourceRootPolicy(HOME, HOSTS);
    let meterDone; const waitForMeter = cfg.git ? new Promise(r => { meterDone = r; }) : null;
    const [s, g] = await Promise.all([
      scan({ ...cfg, waitForMeter }, p => tick('scanning', p)),
      cfg.git ? git({ ...cfg, onMeterDone: meterDone }, () => {}) : null,
    ]);
    const report = await analyse(s.runDir);
    if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
    const data = buildData(report, g, cfg, s);
    if (auditFile) writeAudit(auditFile, VERSION);
    console.log(JSON.stringify({ worthit: VERSION, ...data, audit_log: auditFile }, null, 1)); await finish();
  } catch (e) {
    console.error('\nworthit: ' + e.message);
    if (auditFile) {
      try { writeAudit(auditFile, VERSION); console.error('worthit: audit log: ' + auditFile); }
      catch (error) { console.error('worthit: could not write audit log ' + auditFile + ': ' + error.message); }
    }
    process.exit(1);
  }
}

// ---------------------------------------------------------------- catalog: the only things the agent can place
const none = z.object({}), text = z.object({ text: z.string() }), def = (props, description, slots = []) => ({ props, slots, description });
const catalog = defineCatalog(schema, { actions: {}, components: {
  Stack: def(none, 'The root. Stacks its children top to bottom.', ['default']),
  Row: def(none, 'Puts exactly two children side by side. Only these pairs fit: LevelCard + PlanRanking, or Heatmap + LimitTrend.', ['default']),
  Verdict: def(text, 'One bold headline sentence with a gold arrow. You write the text, at most 95 characters.'),
  Tiles: def(none, 'KPI tiles (tokens out, API value used, and with git data PRs shipped and cost per PR) with change vs the previous 7 days and sparklines. Drawn from the data. No props.'),
  LevelCard: def(none, 'The player card: level, XP bar, day streak, personal bests, next badge. Drawn from the data. No props.'),
  PlanRanking: def(none, 'Ranks the plans by $ of API usage per full weekly limit, with bars, the multiple of the plan price and the proof level. Drawn from the data. No props.'),
  Receipts: def(none, 'One panel per plan showing how its number was calculated, step by step. Drawn from the data. No props.'),
  Heatmap: def(none, 'Seven days by 24 hours of output tokens: when the user worked. Drawn from the data. No props.'),
  LimitTrend: def(none, 'Weekly limit over the last weeks as columns, and for each plan whether the limit moved (the provider\'s doing). Drawn from the data. No props.'),
  AllowanceHistory: def(none, 'Full-width chart of every plan week by week (up to 12 weeks): what one full weekly limit was worth, with gaps where no meter reading exists. Use it for any question about allowance or limit history, trends over weeks, or "week by week". Drawn from the data. No props.'),
  Events: def(none, 'Table of this week\'s provider events: resets, limit changes, model launches. Drawn from the data. No props.'),
  Months: def(none, 'Month by month table per plan: days tracked, API value actually used, how many times the monthly plan price that is, the measured weekly limit, merged PRs and commits. Drawn from the data. No props.'),
  ModelMix: def(none, 'Two line charts: each model\'s share of output tokens week by week (with the change vs last week), and open-weight vs closed models with tokens, API value and dollars per million output. Drawn from the data. No props.'),
  Delivery: def(none, 'Full-width block on what was delivered: the merged PRs ranked by kind (features, fixes, docs, tests... read from each PR title prefix), cost per feature, the share that was fixes, and features and cost per feature week by week (12 weeks), day by day (14 days) and month by month. Use it for any question about productivity, delivery, features shipped, rework, or what a delivery costs. Drawn from the data. No props.'),
  WasteTable: def(none, 'Per account: limit, share used, dollars left unused, and whether that was the cap or the user spending less. Drawn from the data. No props.'),
  Summary: def(text, 'Executive summary panel. You write the text: three short sentences.'),
  Chart: def(z.object({ title: z.string(), subtitle: z.string().optional(), unit: z.string().optional(), note: z.string().optional(),
    items: z.array(z.object({ label: z.string(), value: z.number(), color: z.string().optional(), note: z.string().optional() })) }),
    'A horizontal bar chart for anything the ready blocks do not show. unit "$" for dollars, or a suffix such as "×" or "%". A label that starts with a plan name takes that plan\'s color. At most 12 items.'),
  Facts: def(z.object({ items: z.array(z.object({ label: z.string(), value: z.string(), note: z.string().optional() })) }), 'A row of up to four small tiles: label, big value, short note.'),
  Note: def(text, 'One or two plain sentences of context or caveat.'),
} });
const GIT_RULE = 'Git counts use independent git.coverage.prs and git.coverage.commits: absent or false means at least, never a week-over-week comparison or personal best. PR-based cost ratios use partial denominators, not lower bounds; label them partial and do not compare. Usage has independent machine coverage: null usage changes mean not compared. Null git.usd_per_merged_pr with merged_prs > 0 means costs are withheld because usage is a floor. Never turn null costs into zero.';
const PLAN_RULE = 'When `proof` is `floor`, describe the value as “at least” and omit the week-over-week change. If `has_unpriced` is true, explain that some model prices are missing.';
const WASTE_RULE = 'A plan with no row in `waste` has no measured share used: never say it hit the cap. With such a plan, or a row with `open: true` (a week still running), never say that every limit was spent.';
const COMMON = [
  'Output ONLY JSONL patches, one JSON object per line. No code fences, no prose, no blank lines.',
  'The first patch sets /root to a Stack. Then add elements in top-to-bottom order, a parent (with its full children list) before its children.',
  'Blocks with no props draw themselves from the data. Never restate their numbers in other blocks.',
  'Any number you write must be copied exactly from the data. To compare plans use usd_per_full_week and times_plan_price; never divide priced_usd yourself.',
  GIT_RULE, WASTE_RULE,
  'Do not use $state references. Keep ids short.'];
const SYSTEM = catalog.prompt({ system: 'You compose the "Your week" terminal dashboard for worthit, a tool that tells a developer what their AI coding subscriptions were really worth this week and how productive they were. You place ready-made blocks and write two pieces of text.',
  customRules: [...COMMON,
    'Use exactly this order: Verdict, Tiles, Row(LevelCard, PlanRanking), Receipts, Delivery, Row(Heatmap, LimitTrend), WasteTable, Months, ModelMix, Events, Summary.',
    'Verdict: which plan gave the most this week and by how much. If "plans" is empty, make it about the week\'s output instead. ' + PLAN_RULE,
    'Summary: three short sentences, direct and a little playful. Say whether the last 7 days were more or less productive than the 7 before, what carried them, and the one thing to do next (use allowance that is about to reset, protect the streak, reach the next level). If the data has no "git" key, do not mention PRs or cost per PR.'] });
const askSystem = () => catalog.prompt({ system: 'You answer questions about a developer\'s AI subscription usage for worthit. You always answer visually, by placing blocks.',
  customRules: [...COMMON,
    'Reading the data: usd_per_full_week is what one full weekly limit of a plan was worth at API list prices. proof "measured" is read from the meter; "floor" means at least that much (say "at least", and do not compare a floor week to week). usd_per_full_week_all_machines, when present, is an upper figure that also counts machines with no meter log. machines_missing lists machines that gave no answer in this run (saved_scan_at set = their last saved scan stands in) and machines_left_out lists saved machines with usage that were not included: when either is not empty, say so in one short sentence, because the week may be undercounted. machines_retained names machines whose older local-day/provider scans were kept and days_kept counts their distinct days; say so when present. A waste row named like "ChatGPT Pro 200 (×4)" is several accounts on one plan, summed. model_mix.open and .closed split output tokens by open-weight and closed models; unknown (model not recorded) is neither, so open + closed + unknown = 100%.',
    'Delivery lives in `delivery`: each merged PR is typed by its title prefix (feat = a feature, fix = a fix). delivery.kinds ranks this week by kind with last week beside it; delivery.usd_per_feature is the week\'s API-priced usage divided by features merged; delivery.days, .weeks and .months give features, fixes, cost and cost per feature over time. Null costs can mean partial usage or insufficient features; daily/monthly costs are conservatively withheld if either source week is incomplete, without certifying historical period coverage. A PR titled feat: is not always one whole feature, so compare the person with their own earlier weeks, not with other people. Show it with Delivery.',
    'Weekly allowance history lives in plans[].weeks: seven-day blocks counted back from today, each with its end date and dollars per full weekly limit, up to 12 weeks; a missing week means no meter reading existed then (the data is not lost). Show it with AllowanceHistory. The store table plan_value only has one row per day worthit was run, so never conclude from it that history is missing. Daily usage (tokens, API value) goes back much further: use `days`.',
    'Ledger weeks in plans[].weeks must not be used to work out a change; use change_vs_last_week_pct.',
    'This is one continuous conversation. EARLIER IN THIS SESSION, when present, lists the previous questions and what you answered: use it for follow-ups ("and last month?", "make it shorter", "share that") and never say you have no memory of them.',
    'If the person wants to share, post, tweet or brag about something, or asks whether or how they can: reply with ONLY one line of the form `SHARE: <topic>` and nothing else. topic is one of ' + Object.entries(SHARE_TOPICS).map(([k, t]) => `${k} (${t.hint})`).join(', ') + ', or the person\'s own words when none of those fits. If they did not say what to share, use allowance. worthit then makes the card image and the post text right here and offers to open X; you never say that sharing is not possible.',
    'Start with a Verdict that answers the question directly. Then one or two blocks that prove it: prefer a ready block that already shows it (PlanRanking, Receipts, Delivery, WasteTable, LimitTrend, AllowanceHistory, Heatmap, Tiles, LevelCard, Months, ModelMix, Events); otherwise a Chart or Facts with values copied from the data. A Note is optional.',
    'DATA covers the last 7 days in detail. For other dates or finer history (per day, per week, per month, per model, per tool) you may look it up in the local store first: reply with ONLY one to three lines of the form `QUERY: worthit <command>` and nothing else. You then receive the results and draw the answer, putting looked-up values into a Chart or Facts block.',
    'Lookup commands: `get <section>` (a section of DATA) · `days [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--group day|week|month] [--by total|tool|model] [--tool claude|codex|google|alex|omp|dsh] [--model <part of the id>]` · `sql "SELECT ..."` over day_provider(day, provider, api_usd, output_tokens, requests), day_model(day, model, provider, output_tokens, api_usd), day(day, prs, commits), plan_value(day, provider, plan, usd_per_full_week, times_plan_price, proof).',
    'If neither DATA nor a lookup can answer the question, say in the Verdict what is missing and show the closest block.'] });

const safe = (type, props) => { try { return blocks[type](DATA, props || {}); } catch (e) { return ['  ' + type + ': could not draw (' + String(e.message).slice(0, 60) + ')']; } };
const registry = { Stack: ({ children }) => h(Box, { flexDirection: 'column' }, children), Row: ({ children }) => h(Box, { flexDirection: 'row', gap: 1 }, children) };
// Ink truncates a whole multiline Text, including later rows. Wrap blocks to keep every line.
for (const t of Object.keys(blocks)) registry[t] = ({ element }) => h(Text, { wrap: 'wrap' }, safe(t, element.props).join('\n'));
const InkRenderer = createRenderer(catalog, registry);
class Guard extends React.Component { constructor(p) { super(p); this.state = { e: null }; } static getDerivedStateFromError(e) { return { e }; }
  render() { return this.state.e ? h(Text, { dimColor: true }, '  (waiting for the next patch)') : this.props.children; } }
function ready(spec) {               // a streamed spec can name children that have not arrived yet: draw only what exists
  if (!spec || !spec.root || !spec.elements || !spec.elements[spec.root]) return null;
  const el = {}; for (const [k, v] of Object.entries(spec.elements)) if (v && v.type && registry[v.type]) el[k] = { ...v, props: v.props || {}, children: (v.children || []).filter(c => spec.elements[c] && registry[spec.elements[c].type]) };
  return el[spec.root] ? { ...spec, elements: el } : null;
}
// Match measurement to the 98-column blocks drawn by Static; the terminal handles narrow wrapping.
const View = ({ spec, k }) => { const r = ready(spec); return r ? h(Box, { flexDirection: 'column', width: W, flexShrink: 0 },
  process.stdout.isTTY && process.stdout.columns < W ? h(Text, { color: 'yellow' }, `  Below ${W} columns: dashboard lines wrap.`) : null,
  h(Guard, { key: k }, h(InkRenderer, { spec: r, state: {} }))) : null; };
// the same spec as plain lines, for the image and the .md
function specLines(spec, plain = false) {
  const r = ready(spec); if (!r) return [];
  const one = id => { const e = r.elements[id]; if (e.type === 'Stack') return e.children.flatMap(one);
    if (e.type === 'Row') { const cols = e.children.map(one), hh = Math.max(0, ...cols.map(c => c.length)); return Array.from({ length: hh }, (_, i) => cols.map(c => pad(c[i] || '', Math.max(...c.map(len)))).join(' ')); }
    return safe(e.type, plain ? { ...e.props, plain } : e.props); };
  return one(r.root);
}
function builtin() {                 // the dashboard without any model: data tables only, no written conclusions
  const E = { root: { type: 'Stack', children: ['t', 'r1', 'rc', 'dl', 'r2', 'ws', 'mo', 'mx', 'ev'] },
    t: { type: 'Tiles' }, r1: { type: 'Row', children: ['l', 'p'] }, l: { type: 'LevelCard' }, p: { type: 'PlanRanking' }, rc: { type: 'Receipts' }, dl: { type: 'Delivery' }, r2: { type: 'Row', children: ['hm', 'lt'] }, hm: { type: 'Heatmap' }, lt: { type: 'LimitTrend' }, ws: { type: 'WasteTable' }, ev: { type: 'Events' }, mo: { type: 'Months' }, mx: { type: 'ModelMix' } };
  for (const e of Object.values(E)) { e.children = e.children || []; e.props = e.props || {}; }
  return { root: 'root', elements: E };
}

// ---------------------------------------------------------------- one model call -> patches, plus a one-line trace of what the agent is doing
const tail = (s, n) => { s = s.replace(/\s+/g, ' ').trim(); const cut = Math.max(s.lastIndexOf('. ', s.length - 3), s.lastIndexOf('? ', s.length - 3)); s = cut > 0 && s.length - cut > 12 ? s.slice(cut + 2) : s; return s.length > n ? '…' + s.slice(-n + 1) : s; };
// `keep` writes the audit log. What will be sent is in it before the agent starts; when it cannot be written, nothing is sent.
function feed({ system, user, agent, keep = () => ({ error: null }) }, onPatch, onStatus, onDone) {
  const compiler = createSpecStreamCompiler(); let buf = '', n = 0, think = ''; const t0 = Date.now();
  const line = l => { l = l.trim(); if (!l.startsWith('{')) return; try { const { result, newPatches } = compiler.push(l + '\n'); if (newPatches.length) { n += newPatches.length;
    const v = JSON.parse(l).value, what = v && v.type ? 'placing ' + v.type + (v.props && v.props.text ? ': ' + String(v.props.text).slice(0, 60) : v.props && v.props.title ? ': ' + v.props.title : '') : null;
    onPatch(structuredClone(result), n); if (what) onStatus('drawing', what); } } catch { /* a bad line is skipped */ } };
  let raw = ''; const text = t => { raw += t; buf += t; let i; while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); } };
  const end = err => { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* the agent left something it still holds */ } if (buf) line(buf); audit('agent', `${agent.cli} finished: ${err ? 'failed: ' + err : n + ' patches'} in ${((Date.now() - t0) / 1000).toFixed(1)}s`); onDone({ n, secs: ((Date.now() - t0) / 1000).toFixed(1), err, raw }); };
  let cwd; try { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'worthit-')); } catch (e) { const err = 'no temporary folder for ' + agent.cli + ': ' + e.message; audit('note', 'not sent: ' + err); setTimeout(() => onDone({ n: 0, secs: '0.0', err, refused: true, raw: '' })); return; }
  const size = `${system.length + user.length} characters sent`;
  audit('agent', agent.id === 'codex' ? `codex exec --json -m ${agent.model} -c model_reasoning_effort="medium" -s read-only   (${size} on stdin, shown below)`
    : agent.id === 'omp' ? `omp -p --mode json --no-session --no-tools --thinking medium (your default model)   (${size}, shown below)`
    : agent.id === 'dsh' ? `dsh headless --approval-policy never -   (${size} on stdin, shown below)`
    : `claude -p --model ${agent.model} --effort medium --tools "" (no tools)   (${size}, shown below)`);
  for (const l of (user).split('\n')) audit('sent', l.length > 4000 ? l.slice(0, 4000) + ` … (${l.length} characters)` : l);
  const { error } = keep();
  if (error) { fs.rmSync(cwd, { recursive: true, force: true }); audit('note', 'not sent: the audit log could not be written, so the lines above did not leave this computer'); setTimeout(() => onDone({ n: 0, secs: '0.0', err: `${error}; so this was not sent to ${agent.cli} (--no-files sends without a log)`, refused: true, raw: '' })); return; }
  let out = '', errs = ''; const lines = fn => c => { out += c; let i; while ((i = out.indexOf('\n')) >= 0) { const l = out.slice(0, i); out = out.slice(i + 1); try { fn(JSON.parse(l)); } catch { /* not json */ } } };
  let p, pending = Promise.resolve();
  if (agent.id === 'codex') {       // codex has no system-prompt flag and sends each message whole: prepend the rules, then draw line by line
    p = spawn('codex', ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-m', agent.model, '-c', 'model_reasoning_effort="medium"'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdin.end(system + '\n\n' + user);
    p.stdout.on('data', lines(o => { const it = o.item || {};
      if (o.type === 'item.completed' && it.type === 'agent_message') for (const l of String(it.text).split('\n')) pending = pending.then(() => new Promise(r => { text(l + '\n'); setTimeout(r, 40); }));
      else if (it.type === 'reasoning' && it.text) onStatus('thinking', tail(String(it.text).replace(/\*\*/g, ''), W - 8));
      else if (it.type === 'command_execution') onStatus('using a tool', tail(String(it.command || ''), W - 8));
      else if (o.type === 'error') errs += String(o.message || ''); }));
  } else if (agent.id === 'omp') {  // omp streams text and thinking deltas as JSON events; no tools, no skills, no project context
    p = spawn('omp', ['-p', '--mode', 'json', '--no-session', '--no-tools', '--no-skills', '--no-rules', '--no-context-files', '--no-extensions', '--no-title', '--thinking', 'medium', '--system-prompt', system], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdin.end(user);
    p.stdout.on('data', lines(o => { const ev = o.assistantMessageEvent || {};
      if (o.type === 'message_update' && ev.type === 'text_delta') text(ev.delta || '');
      else if (o.type === 'message_update' && ev.type === 'thinking_delta') { think += ev.delta || ''; onStatus('thinking', tail(think, W - 8)); }
      else if (o.type === 'message_start' && o.message && o.message.role === 'assistant' && o.message.model) onStatus('asking ' + o.message.model, 'answering');
      else if (o.type === 'error') errs += String(o.message || o.error || ''); }));
  } else if (agent.id === 'dsh') {  // dsh headless prints the final answer whole and has no system-prompt flag: prepend the rules, then draw line by line
    p = spawn('dsh', ['headless', '--approval-policy', 'never', '-'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdin.end(system + '\n\n' + user); let all = '';
    p.stdout.on('data', c => { all += c; });
    p.stdout.on('end', () => { for (const l of all.split('\n')) pending = pending.then(() => new Promise(r => { text(l + '\n'); setTimeout(r, 40); })); });
  } else {
    p = spawn('claude', ['-p', '--model', agent.model, '--effort', 'medium', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
      '--system-prompt', system, '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', 'project'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdin.end(user);
    p.stdout.on('data', lines(o => { const ev = o.type === 'stream_event' ? o.event || {} : {}, dl = ev.type === 'content_block_delta' ? ev.delta : null;
      if (dl && dl.type === 'text_delta') text(dl.text);
      else if (dl && dl.type === 'thinking_delta') { think += dl.thinking || ''; onStatus('thinking', tail(think, W - 8)); }
      else if (ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'tool_use') onStatus('using a tool', ev.content_block.name);
      else if (o.type === 'result' && o.is_error) errs += String(o.result || ''); }));
  }
  onStatus('asking ' + agent.label, 'sending the week\'s data');
  p.stderr.on('data', c => { errs += c; });
  p.on('close', code => pending.then(() => end(code || (!n && errs.trim()) ? (errs.trim().split('\n').filter(l => !/^Warning:/.test(l)).pop() || agent.cli + ' exited ' + code).slice(0, 160) : null)));
  p.on('error', e => end('could not start ' + agent.cli + ': ' + e.message));
}

// ---------------------------------------------------------------- files: one .md, one image, one audit log, in the current folder
function ansiHtml(lines) {
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;'); let st = { c: null, b: false, i: false }, o = '';
  for (const part of lines.join('\n').split(/(\x1b\[[0-9;]*m)/)) { const mm = /^\x1b\[([0-9;]*)m$/.exec(part);
    if (!mm) { if (part) o += `<span style="${st.c ? `color:rgb(${st.c});` : ''}${st.b ? 'font-weight:700;' : ''}${st.i ? 'font-style:italic;' : ''}">${esc(part)}</span>`; continue; }
    const c = mm[1]; if (c.startsWith('38;2;')) st.c = c.split(';').slice(2, 5).join(','); else if (c === '39') st.c = null; else if (c === '1') st.b = true; else if (c === '22') st.b = false; else if (c === '3') st.i = true; else if (c === '23') st.i = false; }
  return `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#0b0b0d"><pre style="margin:28px 32px;font:15px/1.24 Menlo,'DejaVu Sans Mono',monospace;color:#b4b4ae">${o}</pre>`;
}
const LOGO = (() => { const F = { W: ['█   █', '█   █', '█ █ █', '██ ██', '█   █'], O: ['█████', '█   █', '█   █', '█   █', '█████'], R: ['████ ', '█   █', '████ ', '█  █ ', '█   █'], T: ['█████', '  █  ', '  █  ', '  █  ', '  █  '], H: ['█   █', '█   █', '█████', '█   █', '█   █'], I: ['███', ' █ ', ' █ ', ' █ ', '███'] };
  return [0, 1, 2, 3, 4].map(r => ' ' + grad([...'WORTHIT'].map(ch => [...F[ch][r]].map(x => x + x).join('')).join('  '), C.cl, C.pink, C.go)); })();
// The dashboard's log is written before the question bar opens: what a question does is added to it here.
let dashAudit = null;
const keepDash = () => { if (!dashAudit) return { file: null, error: null }; try { addAudit(dashAudit, VERSION); return { file: dashAudit, error: null }; } catch (e) { return { file: null, error: `could not write audit log ${dashAudit}: ${e.message}` }; } };
// One file failed. A folder that takes no file at all has never had a log, and a question is answered there as before. In any
// other folder the log is tried once more, and when it still fails no question is sent (keepDash says why).
let wroteOne = false;
function logAfterFailure() {
  if (dashAudit) return;
  dashAudit = `./${STAMP}-worthit-audit.log`;
  if (keepDash().error && !wroteOne) try { fs.accessSync('.', fs.constants.W_OK); } catch { dashAudit = null; }
}
function writeFiles(spec) {
  if (NO_FILES) return [];
  const out = [], dash = specLines(spec), head = [...LOGO, ' ' + m('what your AI coding subscription is really worth') + d(`  ·  7 days to ${DATA.week.to}  ·  ${DATA.machines} machine${DATA.machines > 1 ? 's' : ''}  ·  v${VERSION}`), ...machineNotes(DATA).map(t => ' ' + fg(C.gold, '! ') + m(t)), ''];
  const el = spec.elements || {}, txt = t => (Object.values(el).find(e => e.type === t) || { props: {} }).props.text || '';
  const md = [`# worthit · ${STAMP}`, '', ...(txt('Verdict') ? [`> ${txt('Verdict')}`, ''] : []), '## Which plan gave more', '', '| Plan | $ per full weekly limit | × plan price | Proof | How it was read |', '|---|---|---|---|---|',
    ...DATA.plans.map(p => `| ${p.plan} | ${usd(p.usd_per_full_week)} | ${p.times_plan_price}× | ${p.proof === 'floor' ? floorLabel(p) : p.proof}${p.proof === 'measured' && p.retirement_note ? '; ' + p.retirement_note : ''} | ${p.meter}; ${usd(p.priced_usd)} priced ÷ ${p.fraction_of_week} weekly limits; ${p.models} |`), ...(DATA.plans.length ? [] : ['| (no finished weekly limit in the scanned days) | | | | |']), '',
    '## Last 7 days', '', `- Output tokens: ${fmtTok(DATA.totals.output_tokens)}${DATA.totals.output_tokens_change_pct == null ? ' (not compared)' : ` (${DATA.totals.output_tokens_change_pct > 0 ? '+' : ''}${DATA.totals.output_tokens_change_pct}% vs the 7 days before)`}`, `- API value used: ${Object.keys(DATA.unpriced_models_output_tokens || {}).length ? 'at least ' : ''}${usd(DATA.totals.api_value_usd)}${DATA.totals.api_value_change_pct == null ? ' (not compared)' : ''}`,
    ...(DATA.git ? [`- Merged PRs: ${DATA.git.coverage?.prs ? '' : 'at least '}${DATA.git.merged_prs} · commits: ${DATA.git.coverage?.commits ? '' : 'at least '}${DATA.git.commits} · repos: ${DATA.git.repos}`, `- Cost per merged PR: ${DATA.git.usd_per_merged_pr == null ? 'n/a' : '$' + DATA.git.usd_per_merged_pr.toFixed(2)}${usageCostWithheld(DATA) ? ' (partial usage; not compared)' : DATA.git.coverage?.prs ? '' : ' (partial PR count; not compared)'}`] : []),
    `- Level ${DATA.game.level} (${DATA.game.title}), ${DATA.game.xp.toLocaleString('en-US')} XP, ${DATA.game.streak_days}-day streak`, '',
    '## Month by month', '', '| Month | Plan | Days tracked | API value used | × monthly plan price | Measured weekly limit |', '|---|---|---|---|---|---|', ...(DATA.months || []).map(x => `| ${x.month} | ${x.plan} | ${x.days_tracked} | ${x.older_count_days ? 'older count ' : x.has_unpriced === 1 ? 'at least ' : ''}${usd(x.api_usd_used)} | ${x.older_count_days ? 'older count ' : x.has_unpriced === 1 ? 'at least ' : ''}${x.used_times_plan_price}× | ${x.weekly_limit_usd != null ? usd(x.weekly_limit_usd) : ''} |`), '', ...savedDayNotes(DATA).map(x => '- ' + x), ...(savedDayNotes(DATA).length ? [''] : []),
    ...(DATA.model_mix ? ['## Model mix', '', `Share of output tokens per 7-day block (${DATA.model_mix.weeks.join(', ')}).`, '', '| Model | Weights | ' + DATA.model_mix.weeks.join(' | ') + ' | vs last week |', '|---|---|' + DATA.model_mix.weeks.map(() => '---|').join('') + '---|',
      ...[...DATA.model_mix.series, DATA.model_mix.open, DATA.model_mix.closed].map(s => `| ${s.model} | ${s.open == null ? '' : s.open ? 'open' : 'closed'} | ${s.share_pct.map(v => v + '%').join(' | ')} | ${s.change_pts == null ? '' : (s.change_pts > 0 ? '+' : '') + s.change_pts + ' pts'} |`), '', DATA.model_mix.open_rule + '.', ''] : []),
    '## Events this week', '', '| Date | Provider | Type | What happened | Source |', '|---|---|---|---|---|', ...(DATA.events || []).map(e => `| ${e.date} | ${e.provider} | ${e.type} | ${e.title} | ${e.source} |`), '',
    '## Subscription waste', '', '| Account | Limit | Used | Unused | Why |', '|---|---|---|---|---|', ...DATA.waste.map(x => `| ${x.account} | ${usd(x.limit_usd)} | ${x.used_pct}% | ${usd(x.unused_usd)} | ${x.why} |`), ...wasteUnread(DATA).map(x => `| ${x.name} | | not measured | | ${UNREAD} |`), '', ...(txt('Summary') ? ['## Summary', '', txt('Summary'), ''] : []),
    '## How it is measured', '', 'Requests with a supported rate are priced at the provider\'s API list rate (input, cached input, cache writes, output with thinking). A plan\'s number is the priced usage inside one stretch of its weekly meter, scaled to 100% of the week. "Floor" means the value is at least the priced usage shown. Machine, source or price coverage can be incomplete. Unused allowance counts as waste only when the week closed without hitting the cap.', '',
    '```', ...specLines(spec, true).map(strip), '```', ''].join('\n');
  const f1 = `${STAMP}-worthit.md`; fs.writeFileSync(f1, md); wroteOne = true; audit('write', './' + f1); out.push(f1);
  const chrome = process.env.WORTHIT_TEST_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(c => fs.existsSync(c));
  if (chrome) { const all = [...head, ...dash], scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'worthit-dashboard-')), hp = path.join(scratch, 'dashboard.html'), png = path.join(scratch, 'dashboard.png'), f2 = `${STAMP}-worthit.png`;
    let written = false, why = '';
    try {
      fs.writeFileSync(hp, ansiHtml(all));
      const started = fs.statSync(hp).mtimeMs;
      audit('run', 'headless Chrome screenshot of the dashboard (local file, no network)');
      const res = spawnSync(chrome, [...screenshotArgs(path.join(scratch, 'profile')), '--force-device-scale-factor=2', `--window-size=${Math.round(W * 9.05 + 64)},${Math.round(all.length * 18.6 + 60)}`, '--screenshot=' + png, 'file://' + hp], { stdio: 'ignore', timeout: 60000 });
      if (res.error) why = res.error.code === 'ENOENT' ? 'Chrome not found (ENOENT)' : `Chrome could not start (${res.error.code || res.error.message})`;
      else if (res.signal) why = `Chrome terminated by ${res.signal}`;
      else {
        const outcome = `Chrome exited ${res.status}`;
        const stat = fs.existsSync(png) ? fs.lstatSync(png) : null;
        if (!stat) why = `${outcome}: no PNG was written`;
        else if (!stat.isFile() || stat.mtimeMs < started || stat.size > 32 * 1024 * 1024 || !validPng(fs.readFileSync(png)) || (res.status !== 0 && !decodes(fs.readFileSync(png))))
          why = `${outcome}: render did not produce a fresh valid PNG`;
        else { fs.copyFileSync(png, f2); written = true; if (res.status !== 0) audit('note', `${outcome} after writing a valid PNG; image accepted`); }
      }
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
    if (written) { audit('write', './' + f2); out.push(f2); }
    else audit('note', 'dashboard PNG not written: ' + (why || 'render failed')); }
  const f3 = `${STAMP}-worthit-audit.log`; writeAudit('./' + f3, VERSION); dashAudit = './' + f3; out.push(f3);
  return out;
}

// ---------------------------------------------------------------- UI
const FR = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏', GOLD = C.gold;
const mid = (s, n) => s.length <= n ? s : s.slice(0, Math.floor(n * .45)) + '…' + s.slice(-(n - Math.floor(n * .45) - 1));
function StepLine({ s, i, total, f, wd = W }) {
  const head = `Step ${i + 1} of ${total} · ${s.title}`;
  if (s.state === 'wait') return h(Text, { dimColor: true }, '· ' + head);
  if (s.state === 'done') return h(Box, { flexDirection: 'column', marginBottom: 1 }, h(Text, {}, fg(C.cx, '✓') + ' ' + bold(w(head)) + d('  ' + s.secs + 's')), h(Box, { paddingLeft: 2 }, h(Text, {}, s.lines.join('\n'))));     // wrap: truncate-end cuts the whole text at its first long line
  return h(Box, { flexDirection: 'column', marginBottom: 1 },
    h(Text, { wrap: 'truncate-end' }, fg(GOLD, FR[f % 10]) + ' ' + bold(w(head)) + '  ' + (s.pct == null ? d('working') : bar(s.pct, 1, 28, C.cl, C.pink) + ' ' + w(lpad(Math.round(s.pct * 100) + '%', 4))) + d('  ' + Math.round((Date.now() - s.t0) / 1000) + 's')),
    h(Text, { dimColor: true, wrap: 'truncate-end' }, '  ⎿ ' + mid(s.detail || 'starting', wd - 6)));     // one line: exactly what is being read right now
}
const Title = ({ label, live, f, who }) => h(Box, { flexDirection: 'column' },
  h(Box, { gap: 1 }, h(Text, { bold: true, color: GOLD }, live.done ? '✓' : FR[f % 10]), h(Text, { bold: true }, label),
    h(Text, { dimColor: true }, live.done ? (live.done.err ? 'failed: ' + live.done.err : live.done.cached ? `${who} · saved report from ${live.done.cached} (numbers moved under 2%)` : `${who}${live.done.secs == null ? '' : ' · ' + live.done.secs + 's'}`) : `${who} · ${live.status}`)),
  live.done || !live.trace ? null : h(Text, { dimColor: true, italic: true, wrap: 'truncate-end' }, '  ⎿ ' + live.trace));
function AskBar({ onSubmit, f, openUrl, onOpen }) {
  const [v, setV] = useState('');
  useInput((input, key) => { if (key.return) { if (v.trim()) { onSubmit(v.trim()); setV(''); } else if (openUrl) onOpen(); } else if (key.backspace || key.delete) setV(x => x.slice(0, -1)); else if (input && !key.ctrl && !key.meta) setV(x => x + input); });
  return h(Box, { borderStyle: 'round', borderColor: GOLD, paddingX: 1, marginTop: 1, width: W }, h(Text, { color: GOLD, bold: true }, '› '), h(Text, {}, v), h(Text, { color: GOLD }, Math.floor(f / 5) % 2 ? '█' : ' '),
    v ? null : openUrl ? h(Text, { color: GOLD }, 'press enter to open X with this post') : h(Text, { dimColor: true }, 'Would you like to know anything else about your usage?'), h(Box, { flexGrow: 1 }), h(Text, { dimColor: true }, openUrl && !v ? 'or type a question · ctrl+c to exit' : 'enter to ask · ctrl+c to exit'));
}
// Mouse: the questions are clickable. The terminal reports a click as a screen row; the cursor position report tells where
// the live area ends, so a click is turned into "N lines up from the last line". Mouse reporting is on only while a question
// is on screen, so text selection works normally on the dashboard.
const TEST_INPUT = process.env.WORTHIT_TEST_INPUT, MOUSE = TTY || !!TEST_INPUT;
let mouseUsed = false;   // set once this run turns reporting on: a run that never did (share, hosts) keeps its stdout clean
const mouseOff = () => { if (mouseUsed) process.stdout.write('\x1b[?1000l\x1b[?1006l'); };
process.on('exit', mouseOff);
function useClick(onClick) {
  const { internal_eventEmitter: ee } = useStdin(); const pend = useRef(null), cb = useRef(onClick); cb.current = onClick;
  useEffect(() => { if (!MOUSE || !ee) return;
    mouseUsed = true; process.stdout.write('\x1b[?1000h\x1b[?1006h');
    const on = data => { const s = String(data), re = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g; let mm;
      while ((mm = re.exec(s))) if (mm[4] === 'M' && (+mm[1] & 3) === 0 && !(+mm[1] & 96)) { pend.current = { x: +mm[2], y: +mm[3] }; process.stdout.write('\x1b[6n'); }   // left button down, not a drag or wheel
      const r = /\x1b\[(\d+);(\d+)R/.exec(s); if (r && pend.current) { const p = pend.current; pend.current = null; cb.current(+r[1] - 1 - p.y, p.x); } };
    ee.on('input', on); return () => { ee.removeListener('input', on); mouseOff(); }; }, [ee]);
}
function Choice({ q, options, onPick }) {       // arrows move, enter picks; the recommended answer is already selected
  const [i, setI] = useState(0);
  useClick(up => { const k = options.length - 1 - up; if (k >= 0 && k < options.length) { setI(k); onPick(options[k]); } });
  useInput((input, key) => { if (key.upArrow || key.leftArrow) setI(x => (x + options.length - 1) % (options.length || 1)); else if (key.downArrow || key.rightArrow || key.tab) setI(x => (x + 1) % (options.length || 1));
    else if (key.return) onPick(options[i]); else { const k = options.findIndex(o => o.key === input.toLowerCase()); if (k >= 0) onPick(options[k]); } });
  return h(Box, { flexDirection: 'column', marginTop: 1 }, h(Box, { gap: 1 }, h(Text, { color: GOLD, bold: true }, '?'), h(Text, { bold: true }, q), h(Text, { dimColor: true }, '↑↓ to move · enter to confirm · or click')),
    ...options.map((o, k) => h(Box, { key: o.label, gap: 1 }, h(Text, { color: GOLD }, k === i ? '  ❯' : '   '), h(Text, { bold: k === i, color: k === i ? GOLD : undefined }, o.label), h(Text, { dimColor: true }, o.hint || ''))));
}
function MultiChoice({ q, options, initial, onDone }) {   // ↑↓ move, space ticks, a = all, n = none, enter confirms
  const [i, setI] = useState(0); const [sel, setSel] = useState(() => new Set(initial)); const selRef = useRef(sel); selRef.current = sel;
  const finish = () => onDone(options.map(o => o.alias).filter(a => selRef.current.has(a)));
  useClick(up => { if (up === 0) return finish(); const k = options.length - up; if (k < 0 || k >= options.length) return; setI(k);
    setSel(s => { const n = new Set(s), a = options[k].alias; n.has(a) ? n.delete(a) : n.add(a); return n; }); });
  useInput((input, key) => { if (key.upArrow) setI(x => (x + options.length - 1) % (options.length || 1)); else if (key.downArrow || key.tab) setI(x => (x + 1) % (options.length || 1));
    else if (input === ' ' && options[i]) setSel(s => { const n = new Set(s), a = options[i].alias; n.has(a) ? n.delete(a) : n.add(a); return n; });
    else if (input === 'a') setSel(new Set(options.map(o => o.alias))); else if (input === 'n') setSel(new Set());
    else if (key.return) finish(); });
  return h(Box, { flexDirection: 'column', marginTop: 1 }, h(Box, { gap: 1 }, h(Text, { color: GOLD, bold: true }, '?'), h(Text, { bold: true }, q), h(Text, { dimColor: true }, '↑↓ move · space or click to tick · a all · n none · enter confirm')),
    h(Text, { dimColor: true }, '    from your saved ssh hosts · scanned in parallel with the same read-only script · your choice is remembered'),
    ...RETIRED.map(r => h(Text, { key: 'retired-' + r.machine, dimColor: true }, `    ${r.machine}: retired (not offered)`)),
    ...options.map((o, k) => h(Box, { key: o.alias, gap: 1 }, h(Text, { color: GOLD }, k === i ? '  ❯' : '   '), h(Text, { color: sel.has(o.alias) ? 'green' : undefined }, sel.has(o.alias) ? '◉' : '○'),
      h(Text, { bold: k === i, color: k === i ? GOLD : undefined }, o.alias), h(Text, { dimColor: true }, o.hostname !== o.alias ? o.hostname : ''))),
    h(Text, { color: GOLD, bold: true }, `   [ Confirm · this machine${sel.size ? ' + ' + sel.size + ' more' : ' only'} ]`));
}
const ASK_HOSTS = F_HOSTS == null && DETECTED.length + RETIRED.length > 0;
// The next question that neither a flag nor an answer has settled: 0 git, 1 AI, 2 which agent; null when nothing is left to ask.
const nextQ = c => c.git == null ? 0 : c.ai == null && AGENTS.length ? 1 : c.ai && !c.agent && AGENTS.length > 1 ? 2 : null;
function Setup({ onDone }) {
  const [hostsAsked, setHostsAsked] = useState(!ASK_HOSTS);
  const [ans, setAns] = useState([]); const [cfg, setCfg] = useState({ ...(F_GIT && { git: F_GIT !== 'no' }), ...(F_AI && { ai: F_AI !== 'no', agent: AGENTS.find(a => a.id === F_AI) || null }) }), step = nextQ(cfg);
  const pick = (label, patch) => o => { setAns(a => [...a, label + ': ' + o.label]); const c = { ...cfg, ...patch(o) }; setCfg(c); if (nextQ(c) === null) onDone(c); };
  const qs = [
    h(Choice, { key: 'g', q: 'Include git data (commits, merged PRs)?', onPick: pick('Git data', o => ({ git: o.v })),
      options: [{ label: 'Yes', key: 'y', v: true, hint: 'recommended · your merged PRs (gh) and local commits; adds cost per PR' }, { label: 'No', key: 'n', v: false, hint: 'tokens and plan value only' }] }),
    h(Choice, { key: 'a', q: 'Use an AI agent for the summary and your questions?', onPick: pick('AI', o => ({ ai: o.v })),
      options: [{ label: 'Yes', key: 'y', v: true, hint: 'recommended · runs through your own CLI login; the week\'s data is sent to it' }, { label: 'No', key: 'n', v: false, hint: 'same dashboard, nothing leaves this machine, no questions' }] }),
    h(Choice, { key: 'w', q: 'Which agent?', onPick: pick('Agent', o => ({ agent: o.v })),
      options: AGENTS.map((a, k) => ({ label: a.label, v: a, hint: (k === 0 ? 'recommended · ' : '') + (a.via || 'medium reasoning, via ' + a.cli) })) })];
  return h(Box, { flexDirection: 'column' }, ...ans.map(a => h(Box, { key: a, gap: 1 }, h(Text, { color: 'green' }, '✓'), h(Text, {}, a))),
    AGENTS.length === 0 && step === 0 && hostsAsked ? h(Text, { dimColor: true }, '  no claude or codex CLI found: the dashboard will be built without AI') : null,
    hostsAsked ? qs[step] : h(MultiChoice, { q: 'Include your other machines?', options: DETECTED, initial: SAVED || [],
      onDone: sel => { HOSTS = sel; if (!DEMO) saveHosts(sel); setAns(a => [...a, 'Machines: this one' + (sel.length ? ' + ' + sel.join(', ') : ' only')]); setHostsAsked(true); if (step === null) onDone(cfg); } }));
}
const blank = () => ({ spec: null, n: 0, status: 'starting', trace: '', done: null });
// what an answer said, in words: the blocks placed and any text in them (kept so the next question can refer back)
const answerText = spec => { const out = []; for (const e of Object.values((spec && spec.elements) || {})) { const t = Object.values(e.props || {}).filter(v => typeof v === 'string' && v.length > 12).join(' '); out.push(t ? `${e.type}: ${t}` : e.type); }
  return out.filter(x => !/^(Row|Column|Stack|Box)$/.test(x)).join(' | ').slice(0, 900) || '(no answer)'; };

function Main({ cfg }) {
  const { exit } = useApp(); const [f, setF] = useState(0); const agent = cfg.ai ? (cfg.agent || null) : null, [whoNow, setWho] = useState(null), who = whoNow || (agent ? agent.model : 'built-in, no AI');
  const [steps, setSteps] = useState(() => [{ title: 'Scanning your logs' }, { title: 'Pricing every request, reading the weekly meters' }, ...(cfg.git ? [{ title: 'Git activity' }] : [])].map(s => ({ ...s, state: 'wait', pct: 0, detail: '', lines: [] })));
  const [dash, setDash] = useState(null), [cur, setCur] = useState(null), [past, setPast] = useState([]), [fail, setFail] = useState(null), [saved, setSaved] = useState(null); const last = useRef(0);
  // the hardware pet: lives in the right corner while the run works, then reports what the run cost this machine
  const [pet, setPet] = useState(null), [hw, setHw] = useState(null), stopPet = useRef(null), PETW = PET_W, cols = process.stdout.columns || 100, showPet = (TTY || !!TEST_INPUT) && cols >= 92;
  useEffect(() => { if (!(TTY || TEST_INPUT)) return; stopPet.current = (DEMO ? demoPet : startPet)(setPet); return () => { if (stopPet.current) stopPet.current(); }; }, []);
  const endPet = () => { if (!stopPet.current) return; const t = stopPet.current(); stopPet.current = null; setHw(t); audit('note', 'hardware during this run: ' + petSummary(t)); };
  const petBox = () => h(Box, { flexDirection: 'column', width: PETW, flexShrink: 0 }, h(Text, { wrap: 'truncate-end' }, petLines(pet, Math.floor(f / 2)).join('\n')));
  const S = (i, patch) => setSteps(s => s.map((x, k) => k === i ? { ...x, ...patch } : x));
  const st = set => (status, trace) => set(x => x && ({ ...x, status, trace: trace ?? x.trace }));
  const [xUrl, setXUrl] = useState(null);
  const openX = () => { const post = xUrl, { opened, error } = openInX(post, keepDash); setXUrl(null);
    setPast(p => [...p, { kind: 'panel', id: 'x' + p.length, q: 'open X', who: 'worthit', lines: [' ' + (opened ? fg(C.cx, '✓') + m(` opened X with the text filled in. ${postStep(post)}`) : fg(C.gold, '!') + m(' X did not open. The link: ' + post.url)), ...(error ? [' ' + fg(C.gold, '!') + m(' ' + error)] : [])], done: { n: 1, secs: '0.0' } }]); };
  const talk = useRef([]);
  const ask = q => { q = redactProjects(q, DATA); setXUrl(null); setCur({ ...blank(), q, ...(agent && !DEMO ? { who: agent.model } : {}) }); const t0 = Date.now(), turn = { q, a: null };
    const earlier = [...(dash && dash.spec ? ['[the week summary you wrote] ' + answerText(dash.spec)] : []), ...talk.current.slice(-12).map(x => `Person: ${x.q}\nYou: ${x.a}`)];
    const base = 'DATA:\n' + forModel() + (earlier.length ? '\n\nEARLIER IN THIS SESSION (oldest first):\n' + earlier.join('\n') : '') + '\n\nQuestion: ' + q;
    const closeAsk = done => { const { error: unlogged } = keepDash(); if (ASK && done.err) process.exitCode = 1; setCur(x => { if (x && !turn.a) { turn.a = x.said || (done.err ? '(failed: ' + done.err + ')' : answerText(x.spec)); if (!done.refused) talk.current.push(turn); } setPast(p => [...p, { kind: 'panel', ...x, done: { ...done, secs: ((Date.now() - t0) / 1000).toFixed(1) }, id: 'a' + p.length }, ...(unlogged && !done.refused ? [{ kind: 'panel', id: 'l' + p.length, q: 'audit log', who: 'worthit', lines: [' ' + fg(C.gold, '!') + m(' ' + unlogged)], done: { n: 1, secs: '0.0' } }] : [])]); return null; }); if (!TTY || ASK) setTimeout(exit, 200); };
    if (DEMO) { setCur(x => ({ ...x, spec: demoAnswer(), n: 2 })); setTimeout(() => closeAsk({ n: 2 }), 700); return; }
    // the agent may first ask for lookups in the local store (worthit get / days / sql / schema): they are run here, read-only, and logged
    const round = (user, lookups) => feed({ system: askSystem(), user, agent, keep: keepDash }, (spec, n) => setCur(x => ({ ...x, spec, n })), st(setCur), done => {
      const sh = !done.n && !done.err ? /^\s*`?SHARE:\s*(.+?)`?\s*$/m.exec(String(done.raw || '')) : null;
      if (sh) { const topic = sh[1].trim().replace(/^["']|["']$/g, ''); st(setCur)('making the card', 'worthit share ' + topic); audit('run', `worthit share ${topic}   (asked for in the question bar)`);
        return makeShare(DATA, topic, { agent, clipOk: TTY && !TEST_INPUT, files: !NO_FILES, keep: keepDash, say: t => st(setCur)('writing the post', t) }).then(r => { if (TTY) setXUrl(r); setCur(x => x && ({ ...x, lines: sharePanel(r, TTY && !ASK), said: `made a share card (${r.key}) and this post: ${r.text}` })); closeAsk({ n: 1 }); }, e => closeAsk({ err: e.message })); }
      const cmds = !done.n && !done.err && lookups < 2 ? [...String(done.raw || '').matchAll(/^\s*`?QUERY:\s*worthit\s+(.+?)`?\s*$/gm)].map(x => x[1].trim()).slice(0, 3) : [];
      if (!cmds.length) return closeAsk(done);
      const res = cmds.map(c => { const av = [...c.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(x => x[1] ?? x[2] ?? x[3]); st(setCur)('looking up', 'worthit ' + c); audit('run', `worthit ${c}   (lookup in the local store, asked for by ${agent.cli})`);
        let v; try { if (!QUERY_COMMANDS.includes(av[0])) throw new Error('only get, days, sql and schema can be looked up'); let note = ''; v = JSON.stringify(runForAgent(av, DATA, label => { note = label + '\n'; })); v = note + v; } catch (e) { v = 'error: ' + e.message; }
        return `$ worthit ${c}\n${v.length > 6000 ? v.slice(0, 6000) + ' … (truncated)' : v}`; });
      round(base + '\n\nLookup results from the local store:\n' + res.join('\n\n') + '\n\nNow answer by placing blocks. Do not ask for more lookups.', lookups + 1); });
    round(base, 0); };
  useEffect(() => { const t = setInterval(() => setF(x => x + 1), 90);
    const live = i => p => { const now = Date.now(); if (now - last.current < 80 && p.pct !== 1) return; last.current = now; S(i, { pct: p.pct, detail: p.detail }); };
    const fin = (i, t0, lines) => S(i, { state: 'done', secs: ((Date.now() - t0) / 1000).toFixed(0), lines });
    (async () => { try {
      const scanCfg = { days: DAYS, hosts: HOSTS, ...(!DEMO ? { rootPolicy: sourceRootPolicy(HOME, HOSTS) } : {}) };
      const gT = Date.now(); let gSecs = '0';
      let meterDone; const waitForMeter = cfg.git && !DEMO ? new Promise(r => { meterDone = r; }) : null;
      const gP = cfg.git ? (DEMO ? demoGit(live(2)) : git({ ...cfg, ...scanCfg, onMeterDone: meterDone }, live(2))).then(x => { gSecs = ((Date.now() - gT) / 1000).toFixed(0); return x; }) : null; if (gP) S(2, { state: 'run', t0: gT });   // git runs while the logs are scanned
      let t0 = Date.now(); S(0, { state: 'run', t0 }); const info = DEMO ? await demoScan(HOSTS, live(0)) : await scan({ ...scanCfg, waitForMeter }, live(0));
      const scanned = `${Object.values(info.counts).reduce((a, b) => a + b, 0).toLocaleString('en-US')} files on this machine` + (info.cached ? ` (${info.cached.toLocaleString('en-US')} unchanged, from cache)` : '') + (info.hosts.length ? ` · ${info.hosts.filter(x => x.ok).length} other machine${info.hosts.filter(x => x.ok).length === 1 ? '' : 's'} read in parallel` : '') + ` · last ${DAYS} days`;
      const hl = info.hosts.map(x => x.saved_at ? fg(C.gold, '~ ') + w(x.alias) + d(' no answer · saved scan used') : x.ok ? fg(C.cx, '✓ ') + w(x.alias) + d(' ' + x.files.toLocaleString('en-US') + ' files' + (x.cached ? ', ' + x.cached.toLocaleString('en-US') + ' cached' : '')) : x.same_as ? d('= ' + x.alias + ' same as ' + x.same_as) : fg(C.bad || C.go, '✗ ') + m(x.alias) + d(' no answer')), hrows = []; for (let k = 0; k < hl.length; k += 4) hrows.push('  ' + hl.slice(k, k + 4).join(d('  ·  ')));
      const scanSecs = ((Date.now() - t0) / 1000).toFixed(0); fin(0, t0, [m(scanned), ...hrows]);
      t0 = Date.now(); S(1, { state: 'run', t0, pct: null, detail: 'each request = its tokens × that model\'s API list price' }); const report = DEMO ? await demoPricing() : await analyse(info.runDir); const t1 = t0;
      const g = gP ? await gP : null;
      DATA = DEMO ? demoData({ git: cfg.git }) : buildData(report, g, { days: DAYS, hosts: HOSTS }, info);
      const col = { claude: C.cl, codex: C.cx, antigravity: C.go, alex: C.ink2, omp: C.pink, dsh: C.gold }, T = DATA.tools, tot = k => T.reduce((s, x) => s + x[k], 0);
      const end = Date.parse(DATA.generated_at);
      const unpricedTools = new Set((report?.activity || []).filter(row => {
        const time = Date.parse(row.hour + ':00:00Z');
        return row.has_unpriced && time >= end - 7 * 864e5 && time <= end;
      }).map(row => row.provider));
      const apiValue = (value, partial) => (partial ? 'at least ' : '') + usd(value);
      const totalValue = apiValue(tot('usd'), Object.keys(DATA.unpriced_models_output_tokens || {}).length);
      const valueWidth = Math.max(11, totalValue.length + 1);
      const hd = d(pad('  Tool', 17) + lpad('Sessions', 9) + lpad('Requests', 10) + lpad('Output', 9) + lpad('Cached in', 11) + lpad('Fresh in', 10) + lpad('API value', valueWidth));
      fin(0, 0, [m(scanned), hd, ...T.map(x => x.found ? fg(C.cx, '✓') + ' ' + pad(fg(col[x.key], x.tool), 15) + lpad(x.sessions ? w(x.sessions.toLocaleString('en-US')) : d('·'), 9) + lpad(w(x.requests.toLocaleString('en-US')), 10) + lpad(w(fmtTok(x.output)), 9) + lpad(w(fmtTok(x.cached)), 11) + lpad(w(fmtTok(x.fresh)), 10) + lpad(x.priced === 'not priced' ? d('not priced') : w(apiValue(x.usd, x.unpriced_output_tokens > 0 || unpricedTools.has(x.key))), valueWidth) : d('– ' + pad(x.tool, 15) + 'no logs found')),
        '  ' + pad(bold(w('Last 7 days')), 15) + lpad('', 9) + lpad(bold(w(tot('requests').toLocaleString('en-US'))), 10) + lpad(bold(fg(GOLD, fmtTok(tot('output')))), 9) + lpad(bold(w(fmtTok(tot('cached')))), 11) + lpad(bold(w(fmtTok(tot('fresh')))), 10) + lpad(bold(w(totalValue)), valueWidth)]);
      S(0, { secs: scanSecs });
      fin(1, t1, DATA.plans.length ? DATA.plans.map(p => fg(C.cx, '✓') + ' ' + pad(fg(p.color, p.plan), 17) + m(pad(p.meter, 34)) + d('→ ') + bold(w(usd(p.usd_per_full_week))) + d(' per full week' + (p.proof === 'floor' ? ' · ' + floorLabel(p) : ''))) : [m('No weekly limit ran to its cap inside the scanned days: plans are ranked once one does.')]);
      if (cfg.git) { fin(2, gT, [fg(C.cx, '✓') + ' ' + w((DATA.git.coverage?.prs ? '' : 'at least ') + DATA.git.merged_prs) + m(' merged PRs · ') + w((DATA.git.coverage?.commits ? '' : 'at least ') + DATA.git.commits.toLocaleString('en-US')) + m(' commits · ') + w(DATA.git.repos) + m(' repos') + d('  in the last 7 days'), d(`  sources, 14 days: GitHub ${g.src.github} PRs · usagemeter ${g.src.meter} PRs` + (g.src.gitea ? ` · Gitea ${g.src.gitea}` : '') + (g.src.gitlab ? ` · GitLab ${g.src.gitlab}` : '') + (g.meter ? ` (usagemeter ${g.meter.version}${g.meter.downloaded ? ', downloaded' : ''})` : ''))]); S(2, { secs: gSecs }); }
      setSteps(s => { setPast(p => [{ kind: 'steps', id: 'steps', steps: s }, ...p]); return s; });
      const finish = (x, done) => { endPet(); if (!DEMO) saveSettings(HOME, { last: { hosts: HOSTS, git: !!cfg.git, ai: !!cfg.ai, agent: cfg.agent ? cfg.agent.id : null } }); let files = []; try { files = writeFiles(x.spec); } catch (e) { audit('note', 'files not written: ' + e.message); logAfterFailure(); } setSaved(files); setPast(p => [...p, { kind: 'panel', ...x, done, id: 'dash' }]); return { ...x, done, moved: true }; };
      // Tables first: the tables need no model, so they are shown at once; the agent's Verdict and Summary are added below when they arrive.
      // The files keep the agent's full layout (headline on top).
      const textOnly = spec => { const r = ready(spec); if (!r) return false; const E = r.elements, ids = Object.keys(E).filter(k => E[k].type === 'Verdict').concat(Object.keys(E).filter(k => E[k].type === 'Summary')); if (!ids.length) return false;
        const el = { r: { ...E[r.root], children: ids } }; for (const k of ids) el[k] = E[k]; return { root: 'r', elements: el }; };
      const tablesNow = () => setPast(p => [...p, { kind: 'panel', id: 'tables', label: 'YOUR WEEK', who: 'your data', spec: builtin(), done: { secs: null } }]);
      const writing = () => ({ ...blank(), textOnly: true, label: 'SUMMARY' });
      if (DEMO) { tablesNow(); setDash(writing()); st(setDash)('drawing', 'placing Verdict'); setTimeout(() => st(setDash)('drawing', 'placing Summary'), 900);
        setTimeout(() => { const sp = demoSpec(builtin(), DATA); setDash(finish({ ...writing(), spec: sp, show: textOnly(sp), n: 15 }, { secs: '6.2' })); if (!ASK && (!TTY || !agent)) setTimeout(exit, 300); }, 1900); }
      else if (!agent) setTimeout(() => { setDash(finish({ ...blank(), spec: builtin() }, { secs: null })); setTimeout(exit, 300); }, 120);
      else { const key = reportKey(agent), rc = FRESH ? null : readReport();
        if (rc && sameReport(rc.key, key) && ready(rc.spec)) {        // nothing material changed since the saved report: show it, do not call the model
          const cachedWho = rc.agent || agent.model;
          setWho(cachedWho);
          audit('agent', `no headline number moved more than 2% since ${rc.at}: the saved report is shown (${cachedWho}), ${agent.cli} is not called (--fresh forces a new one)`);
          setTimeout(() => { setDash(finish({ ...blank(), spec: rc.spec, n: rc.n, who: cachedWho }, { secs: null, cached: rc.at.slice(0, 16).replace('T', ' ') })); if (!ASK && !TTY) setTimeout(exit, 300); }, 120); }   // let the step lines paint first
        else { tablesNow(); setDash(writing());
          // the chosen agent writes the report; if it cannot, fall back to built-in tables (never silently cross vendors)
          feed({ system: SYSTEM, user: 'Here is this week\'s data as JSON. Compose the dashboard now.\n\n' + forModel(), agent }, (spec, n) => setDash(x => ({ ...x, spec, n })), st(setDash),
            done => { if (done.err) audit('note', `${agent.cli} could not write the report (${done.err}): falling back to built-in tables`);
              setDash(x => { const ok = !(done.err || !ready(x.spec)); if (ok) saveReport(key, agent, x.spec, x.n); else setWho('built-in, no AI'); return finish(ok ? { ...x, show: textOnly(x.spec) } : { ...x, spec: builtin(), show: false, who: 'built-in, no AI' }, ok ? done : { ...done, err: done.err || 'no valid layout' }); }); if (!ASK && !TTY) setTimeout(exit, 300); });
        } }
    } catch (e) { endPet(); process.exitCode = 1; setFail(e.message); setTimeout(exit, 200); } })();
    return () => clearInterval(t); }, []);
  // --ask waits for the finished dashboard: its files, the audit log among them, are written by then.
  const finished = !!(dash && dash.moved);
  useEffect(() => { if (ASK && finished && (agent || DEMO)) ask(ASK); }, [finished]);
  const collected = past.some(p => p.kind === 'steps');
  return h(Box, { flexDirection: 'column', marginTop: 1 },
    h(Static, { items: past, style: { width: W } }, it => it.kind === 'steps' ? h(Box, { key: it.id, flexDirection: 'column', width: Math.min(W, cols) }, ...it.steps.map((s, i) => h(StepLine, { key: i, s, i, total: it.steps.length, f: 0 })))
      : h(Box, { key: it.id, flexDirection: 'column', marginBottom: 1 }, h(Title, { label: it.label || (it.id === 'dash' ? 'YOUR WEEK' : '› ' + it.q), live: it, f: 0, who: it.who || who }), it.show === false ? null : it.lines ? h(Text, {}, it.lines.join('\n')) : h(View, { spec: it.show || it.spec, k: it.id }))),
    collected ? null : h(Box, { flexDirection: 'row' }, h(Box, { flexDirection: 'column', width: showPet ? cols - PETW - 1 : undefined, flexShrink: 1 }, ...steps.map((s, i) => h(StepLine, { key: i, s, i, total: steps.length, f, wd: showPet ? Math.min(W, cols - PETW - 1) : W }))), showPet && !fail ? petBox() : null),
    fail ? h(Text, { color: 'red' }, '✖ ' + fail) : null,
    dash && !dash.moved ? h(Box, { flexDirection: 'column' }, collected && showPet && !hw ? h(Box, { flexDirection: 'row' }, h(Box, { flexDirection: 'column', width: cols - PETW - 1 }, h(Title, { label: dash.label || 'YOUR WEEK', live: dash, f, who })), petBox()) : h(Title, { label: dash.label || 'YOUR WEEK', live: dash, f, who }), dash.textOnly ? null : h(View, { spec: dash.spec, k: dash.n })) : null,
    cur ? h(Box, { flexDirection: 'column' }, h(Title, { label: '› ' + cur.q, live: cur, f, who }), h(View, { spec: cur.spec, k: cur.n })) : null,
    saved && saved.length && !cur ? h(Text, {}, fg(C.cx, '✓') + m(' Saved to ./  ') + saved.map(x => w(x)).join(d('  ·  '))) : null,
    hw && hw.seconds && dash && dash.moved && !cur ? h(Text, { wrap: 'truncate-end' }, fg(C.pink, '◆') + m(' This run cost your machine  ') + d(petSummary(hw))) : null,
    dash && dash.moved && !cur && TTY && agent && !ASK ? h(AskBar, { onSubmit: ask, f, openUrl: xUrl, onOpen: openX }) : null,
    dash && dash.moved && !agent && !ASK ? h(Text, { dimColor: true }, '  AI is off: run again and pick an agent to ask questions about your usage') : null);
}
function SkillQ({ onDone }) {      // "Install skill?": runs the skills CLI, which installs the worthit skill into the coding agents it finds
  const [state, setState] = useState('ask'), [msg, setMsg] = useState('');
  const end = (v, line) => { if (v && !DEMO) saveSettings(HOME, { skill: v, skill_at: new Date().toISOString() }); setMsg(line); setState('done'); setTimeout(onDone, 900); };
  const pick = o => { if (!o.v) return end('declined', 'Skill not installed. Any time: npx worthit install-skill');
    if (DEMO) return end('installed', 'worthit skill installed for your coding agents (demo: nothing was run)');
    setState('run'); audit('run', SKILL_CMD.join(' ') + SKILL_NOTE); const p = spawn(SKILL_CMD[0], SKILL_CMD.slice(1), { stdio: 'ignore' });
    p.on('error', () => end(null, 'Could not run npx. Later: npx worthit install-skill'));
    p.on('close', code => code ? end(null, 'The skills CLI did not finish. Later: npx worthit install-skill') : end('installed', 'worthit skill installed for your coding agents')); };
  if (state === 'run') return h(Text, {}, fg(GOLD, '⠿') + ' ' + w('Installing the worthit skill') + d('  ' + SKILL_CMD.join(' ')));
  if (state === 'done') return h(Text, {}, fg(C.cx, '✓') + ' ' + m(msg));
  return h(Choice, { q: 'Install the worthit skill for your coding agents?', onPick: pick,
    options: [{ label: 'Yes', key: 'y', v: true, hint: 'recommended · they can then answer usage questions with worthit' }, { label: 'No', key: 'n', v: false, hint: 'later: npx worthit install-skill' }] });
}
// --ask without an agent: said in one sentence instead of dropping the question. The demo answers from its sample, so it needs none.
const askNeedsAgent = () => `--ask needs an AI agent, and ${AGENTS.length ? 'AI is off for this run' : 'none was found (claude, codex, omp or dsh)'}: the question was not answered.`;
function NoAgent() {
  const { exit } = useApp();
  useEffect(() => { process.exitCode = 2; setTimeout(exit, 100); }, []);
  return h(Text, { color: 'red' }, '✖ ' + askNeedsAgent());
}
function App() {
  const preset = () => { const ai = F_AI ? F_AI !== 'no' : AGENTS.length > 0; return { git: F_GIT ? F_GIT !== 'no' : true, ai: ai && AGENTS.length > 0, agent: !ai ? null : (F_AI ? AGENTS.find(a => a.id === F_AI) : AGENTS[0] || null) }; };
  const [cfg, setCfg] = useState((!TTY && !TEST_INPUT) || (F_GIT && (F_AI || (!AGENTS.length && !ASK_HOSTS))) ? preset() : null);
  // asked once: the answer is remembered in ~/.worthit/settings.json
  const [skillAsked, setSkillAsked] = useState(!(TTY || TEST_INPUT) || !!(F_GIT && F_AI) || (!DEMO && (!!settings(HOME).skill || !has('npx'))));
  // after one finished run: offer the same answers again; No starts the questions over
  const last = DEMO ? null : settings(HOME).last, [reuse, setReuse] = useState(!cfg && !DEMO && F_GIT == null && F_AI == null && F_HOSTS == null && last ? 'ask' : 'no');
  if (reuse === 'ask') { const hosts = (last.hosts || []).filter(a => DETECTED.some(x => x.alias === a)), agent = last.agent ? (AGENTS.find(a => a.id === last.agent) || null) : (AGENTS[0] || null), ai = !!last.ai && !!agent;
    const sum = 'this machine' + (hosts.length ? ' + ' + hosts.join(', ') : ' only') + ' · git ' + (last.git ? 'yes' : 'no') + ' · AI ' + (ai ? agent.label : 'no');
    return h(Choice, { q: 'Same settings as last time?', onPick: o => { if (o.v) { HOSTS = hosts; setCfg({ git: !!last.git, ai, agent }); } setReuse('no'); },
      options: [{ label: 'Yes', key: 'y', v: true, hint: sum }, { label: 'No', key: 'n', v: false, hint: 'answer the questions again' }] }); }
  if (!cfg) return h(Setup, { onDone: c => setCfg({ agent: c.ai ? (c.agent || AGENTS[0] || null) : null, ...c }) });
  if (ASK && !DEMO && !(cfg.ai && cfg.agent)) return h(NoAgent);
  return skillAsked ? h(Main, { cfg }) : h(SkillQ, { onDone: () => setSkillAsked(true) });
}
// ---------------------------------------------------------------- worthit share: one stat as an X-ready post
// Works on the last finished run (no scan). Writes a card image, suggests the text, and builds the X link. X's link carries text only,
// so the image is copied to the clipboard for pasting. Numbers in built-in texts come straight from the data; an agent's text is checked against it.
const SHARE_TOPICS = {
  allowance: { title: 'weekly allowance check', hint: 'what one full weekly limit was worth, and whether it moved', alias: ['weekly', 'limits', 'quota', 'quotas', 'limit'],
    text: allowanceText },
  delivery: { title: 'what a shipped feature costs', hint: 'features merged, their AI cost each, and how that moved week by week', alias: ['feature', 'features', 'cost per feature', 'productivity', 'shipped', 'delivered', 'entrega'],
    text: D => { const v = D.delivery; if (!v || (v.usd_per_feature == null && !(v.features >= 5 && usageCostWithheld(D)))) return SHARE_TOPICS.allowance.text(D); return deliveryText(D); } },
  open: { title: 'open vs closed models', hint: 'how much of your work runs on open models', alias: ['open-source', 'opensource', 'oss', 'open models'],
    text: D => { const o = D.model_mix.open, c = D.model_mix.closed, n = o.share_pct.length - 1, ch = o.change_pts;
      const rates = o.usd_per_m_output != null && c.usd_per_m_output != null ? `.. $${o.usd_per_m_output} per M output vs $${c.usd_per_m_output} for closed` : '';
      return `how much of your ai coding runs on open models? mine this week: ${Math.round(o.share_pct[n])}% of output tokens${ch == null || Math.abs(ch) < 0.5 ? '' : ` (${ch > 0 ? '▲' : '▼'}${Math.abs(Math.round(ch))} pts vs last week)`}${rates}. whats yours? npx worthit`; } },
  models: { title: 'my model ranking', hint: 'the models you use, most to least', alias: ['model', 'mix', 'ranking of models'],
    text: D => { const n = D.model_mix.weeks.length - 1, top = D.model_mix.series.filter(s => !s.models).sort((a, b) => b.share_pct[n] - a.share_pct[n]).slice(0, 4).map(s => `${s.model} ${Math.round(s.share_pct[n])}%`);
      return `my model mix this week, most used first: ${top.join(', ')}. whats yours? npx worthit`; } },
  value: { title: 'the receipt', hint: 'what your best plan gave for its price', alias: ['receipt', 'worth', 'plan'],
    text: D => { const p = D.plans.slice().sort((a, b) => b.times_plan_price - a.times_plan_price)[0], mo = Math.round(p.plan_usd_per_week * 52 / 12 / 10) * 10;
      const qual = p.proof !== 'measured' ? 'at least ' : '';
      return `i pay $${mo}/mo for ${p.plan.toLowerCase()}. last week one weekly limit gave me ${qual}${usd(p.usd_per_full_week)} of api-priced usage.. ${qual}${p.times_plan_price}× the price.${p.has_unpriced ? ' ' + floorLabel(p) + '.' : ''}${p.proof === 'measured' && p.retirement_note ? ' ' + p.retirement_note + '.' : ''} priced at API list rates, from my own local logs, not vibes. npx worthit`; } },
  ranking: { title: 'plan ranking', hint: 'which plan gave more', alias: ['plans', 'compare', 'comparison'],
    text: D => `which ai plan actually gives more? priced from my local logs this week: ${D.plans.slice().sort((a, b) => b.times_plan_price - a.times_plan_price).map(p => `${p.plan.toLowerCase()} ${p.times_plan_price}×${p.proof !== 'measured' ? ' (' + floorLabel(p) + ')' : p.retirement_note ? ' (' + p.retirement_note + ')' : ''}`).join(', ')} the price. one command: npx worthit` },
  waste: { title: 'unused allowance', hint: 'what you paid for and did not use', alias: ['unused', 'wasted'],
    text: D => { const un = D.waste.reduce((a, x) => a + (x.unused_usd || 0), 0), risk = D.waste.reduce((a, x) => a + (x.at_risk_usd || 0), 0), unread = wasteUnread(D).map(x => x.name.toLowerCase()).join(', ');
      if (!D.waste.length) return `how much ai allowance did i leave unused last week? not measured: ${UNREAD} i used. check yours: npx worthit`;
      return `ai allowance i paid for and left unused last week: ${usd(un)}${risk ? `.. another ${usd(risk)} still open before the reset` : D.waste.some(x => x.open) ? '.. a week is still open' : ''}${unread ? `. not measured: ${unread}` : ''}. check yours: npx worthit`; } },
};
// the card as a few terminal lines: the same headline, caption and rows the image shows; a long note goes on under itself, inside 80 columns unless the label or a word is too long
const cardLines = c => [' ' + d(c.eyebrow.toUpperCase()), '', ' ' + bold(fg(c.color, c.hero)) + '  ' + w(c.cap) + (c.sub ? d('  ·  ') + fg(c.subColor, c.sub) : ''), '',
  ...c.rows.flatMap(r => {
    const n = barCells(r.pct / barScale(c.rows)), head = ' ' + pad(fg(r.color, r.label), 26) + (r.pct == null ? ' '.repeat(c.rows.some(x => x.pct != null) ? 21 : 0) : fg(r.color, '█'.repeat(n)) + fg(C.track, '█'.repeat(20 - n)) + ' ') + lpad(bold(w(r.value)), 10) + '  ', [note = '', ...more] = wrap(r.note, Math.max(20, 80 - len(head)));
    return [head + d(note), ...more.map(x => ' '.repeat(len(head)) + d(x)), ...(r.retirement_note ? [' ' + d(r.retirement_note)] : [])];
  })];
const numbersIn = s => (strip(String(s)).match(/\d[\d,]*(?:\.\d+)?/g) || []).map(x => String(+x.replace(/,/g, '')));
// every number the data holds (walked value by value, so neighbours in a list are never glued together), plus each one rounded to 0, 1 and 2 decimals
const knownNumbers = D => { const out = new Set(); (function walk(v) { if (typeof v === 'number') { for (const k of [String(v), v.toFixed(0), v.toFixed(1), v.toFixed(2)]) out.add(String(+k)); } else if (typeof v === 'string') numbersIn(v).forEach(x => out.add(x)); else if (v && typeof v === 'object') Object.values(v).forEach(walk); })(D); return out; };
// one share = the blocks for the card, the post text, the card image and the X link. Used by `worthit share` and by the question bar.
async function makeShare(D, ask, { agent = null, clipOk = false, files = true, say = () => {}, keep } = {}) {
  ask = redactProjects(ask, D);
  const warnings = [], keys = Object.keys(SHARE_TOPICS);
  const ageH = Math.round((Date.now() - Date.parse(D.generated_at)) / 36e5); if (ageH >= 24) warnings.push(`the numbers are from a run ${ageH} hours ago: run worthit again for this week's figures`);
  const floorsAt = warnings.length;
  if (D.git && !D.git.coverage?.prs) warnings.push('merged PRs and features: at least (git source coverage is incomplete); costs use a partial count');
  if (usageCostWithheld(D)) warnings.push('usage is a floor: costs withheld for partial usage; not compared');
  const lc = ask.toLowerCase(); let key = keys.find(k => k === lc || SHARE_TOPICS[k].alias.includes(lc)), spec, text, by = 'built-in';
  const fallback = (why, refused) => { warnings.push(why + ': using the weekly allowance post instead'); key = 'allowance'; try { spec = cardSpec('allowance', D); } catch (e) { throw refused ? new Error(`${why}; ${e.message}`) : e; } text = SHARE_TOPICS.allowance.text(D); };
  if (key === 'delivery' && D.delivery?.usd_per_feature == null && !(D.delivery?.features >= 5 && usageCostWithheld(D))) fallback(D.delivery ? 'delivery has no cost per feature in this run' : 'delivery data is unavailable in this run');
  else if (key) { spec = cardSpec(key, D); text = SHARE_TOPICS[key].text(D); }
  else {      // anything else: the agent chooses the blocks and writes the post; its numbers are checked against the data
    if (!agent) fallback(`"${ask}" needs an AI agent (${DEMO ? 'the sample never asks one' : 'none found, or --ai no'})`);
    else { say(`asking ${agent.label} for a post about: ${ask}`);
      const system = 'You write ONE post for X about a developer\'s own AI coding statistics. Voice: lowercase, casual, first person, no hashtags, no emojis, at most 250 characters, and it ends with "npx worthit". '
        + 'Use only numbers that appear in the data; never invent or round differently. The data covers the last 7 days only: describe this week and never generalise (no "every", "always", "usually"). Reply with one line of JSON and nothing else: {"text":"...","headline":"...","caption":"...","facts":[{"label":"...","value":"..."}]}. The card image shows ONE big number: headline is that number exactly as in the data with its unit (like $53.95, 448 or 32%), at most 8 characters; caption says what it is in at most 60 characters; facts are 2 to 4 supporting numbers (label at most 24 characters, value at most 14).'
        + ' ' + GIT_RULE + ' ' + PLAN_RULE + ' ' + WASTE_RULE;
      const done = await new Promise(r => feed({ system, user: `What the person wants to share: ${ask}\n\nTheir data (JSON):\n${forModel()}`, agent, keep }, () => {}, () => {}, r));
      let j = null; try { j = JSON.parse((/\{[\s\S]*\}/.exec(done.raw || '') || [])[0]); } catch { /* not JSON */ }
      const facts = j && Array.isArray(j.facts) ? j.facts.filter(f => f && f.label && f.value != null).slice(0, 4) : [];
      if (done.refused) fallback(done.err, true);
      else if (done.err || !j || typeof j.text !== 'string' || j.headline == null || facts.length < 2) fallback(`${agent.cli} gave no usable post${done.err ? ' (' + String(done.err).slice(0, 60) + ')' : ''}`);
      else { const known = knownNumbers(D), bad = numbersIn([j.text, j.headline, j.caption, ...facts.map(f => f.value)].join(' ')).filter(x => !known.has(x));
        if (bad.length) fallback(`the agent's post used numbers that are not in your data (${bad.slice(0, 3).join(', ')})`); else { key = 'custom'; spec = customSpec(D, ask, { ...j, facts }); text = j.text.trim().slice(0, 280); by = agent.label; } } }
  }
  // Only the plans this card shows: open, models, delivery and an agent's own card show none, the receipt shows the best one.
  const shown = key === 'value' ? D.plans.slice().sort((a, b) => b.times_plan_price - a.times_plan_price).slice(0, 1) : ['allowance', 'ranking', 'waste'].includes(key) ? D.plans : [];
  const floors = shown.filter(p => p.proof !== 'measured').map(p => p.plan); if (floors.length) warnings.splice(floorsAt, 0, `${floors.join(' and ')}: a floor ("at least this much"), not a full measurement; the card says so`);
  if (key === 'custom' && D.plans.some(p => p.proof !== 'measured')) warnings.splice(floorsAt, 0, 'some plan values in this run are floors ("at least this much"), not full measurements');
  // A card without a plan still shows usage: say that some is missing when no line above has said it.
  else if (!shown.length && !usageCostWithheld(D) && usageIncomplete(D)) warnings.splice(floorsAt, 0, 'this week is not complete: a machine, a folder or a log was not read, so the numbers and shares can still move either way');
  const card = cardLines(spec);
  const url = 'https://x.com/intent/post?text=' + encodeURIComponent(text); let image = null, clip = false, imageError = null, imageNote = null;
  if (files) { say('drawing the card image');
    const slug = key === 'custom' ? (ask.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'custom') : key;
    const rendered = await renderCardImage(spec, `${STAMP}-worthit-share-${slug}.png`, { onRun: () => audit('run', `headless Chrome screenshot of the ${key} card (local file, no network)`) });
    image = rendered.image; imageError = rendered.error; imageNote = rendered.note;
    if (image) audit('write', tilde(image)); else audit('note', `${key} card image not written: ${imageError || 'render failed'}`);
    if (imageError || imageNote) warnings.push(imageError || imageNote); }
  if (image && clipOk) clip = copyImageToClipboard(image, { hasCmd: has, onRun: cmd => audit('run', `${cmd}   (copies the card image to the clipboard)`) });
  return { key, by, text, card, url, image, clip, warnings, imageError, imageNote };
}
// what a share looks like on screen, below the card or the blocks
const shareText = r => [...r.warnings.map(x => fg(C.gold, ' ! ') + m(x)), '', ' ' + bold(w('Suggested post')) + d(`  ·  ${r.text.length} characters  ·  ${r.by}`), '', ...r.text.split('\n').map(l => '   ' + w(l)), '',
  ' ' + d('image  ') + (r.image ? m(r.image) + (r.clip ? fg(C.cx, '  ✓ copied: paste it into the post') : d('  (attach it to the post)')) : d(`not written (${r.imageError || 'files disabled'})`))];
const sharePanel = (r, tty) => [...r.card, ...shareText(r), ...(tty ? [] : [' ' + d('link   ') + m(r.url)]), '',
  ' ' + d('other cards: ask to share ') + m(Object.keys(SHARE_TOPICS).filter(k => k !== r.key).join(' · ')) + d(', or say what you want to brag about')];
// Opening X hands it the post, so the log has the line before the browser starts, and says when it did not start.
function openInX(r, keep) {
  audit('run', 'opens X with the post text filled in (asked for by the person)'); let { error } = keep();
  if (error) { audit('note', 'X was not opened: its line could not be written to the log'); return { opened: false, error }; }
  const p = TEST_INPUT ? { status: 0 } : spawnSync(process.platform === 'darwin' ? 'open' : 'xdg-open', [r.url], { stdio: 'ignore' }), opened = p.status === 0;
  if (!opened) { audit('note', 'X did not open: ' + (p.error ? p.error.code || p.error.message : p.signal || 'exit ' + p.status)); error = keep().error; }
  return { opened, error };
}
const postStep = r => r.clip ? 'Paste the image (cmd+V), then press Post.' : r.image ? 'Attach the image, then press Post.' : 'Press Post.';
async function share() {
  let D; try { D = DEMO ? demoData() : JSON.parse(fs.readFileSync(path.join(HOME, 'last.json'), 'utf8')); } catch { console.error('worthit share: no finished run yet. Run `npx worthit` first, then share.'); process.exit(1); }
  DATA = D; const tty = !!process.stdout.isTTY && !!process.stdin.isTTY && !JSON_MODE, keys = Object.keys(SHARE_TOPICS);
  const rl = q => new Promise(r => { const i = readline.createInterface({ input: process.stdin, output: process.stdout }); i.question(q, a => { i.close(); r(a.trim()); }); });
  let ask = (argv[0] === 'share' ? argv.slice(1) : argv.slice(argv.indexOf('--share') + 1)).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] === '--ai')).join(' ').trim();
  if (!ask && tty) { console.log('\n ' + bold(w('What do you want to share?')) + '\n'); keys.forEach((k, i) => console.log(`  ${w(String(i + 1))}  ${pad(fg(C.cl, k), 11)} ${d(SHARE_TOPICS[k].hint)}`)); console.log(d('\n  or type anything: "brag about my streak", "my busiest hours" …\n'));
    const a = await rl(' › '); ask = keys[+a - 1] || a; }
  if (!ask) ask = 'allowance';
  const st = DEMO ? {} : (settings(HOME).last || {}), agent = DEMO || F_AI === 'no' ? null : F_AI ? AGENTS.find(a => a.id === F_AI) : (st.agent ? (AGENTS.find(a => a.id === st.agent) || null) : (AGENTS[0] || null));
  const r = await makeShare(D, ask, { agent, clipOk: tty && !DEMO, files: !NO_FILES, keep: () => commandAudit('share'), say: t => { if (tty) console.log(d('\n  ' + t)); } });
  const log = commandAudit('share'); sayAudit('share', log);
  if (!tty) { console.log(JSON.stringify({ topic: r.key, written_by: r.by, text: r.text, characters: r.text.length, image: r.image, url: r.url, data_generated_at: D.generated_at, warnings: r.warnings }, null, 1)); return; }
  console.log('\n' + r.card.join('\n')); console.log(shareText(r).join('\n')); console.log(' ' + d('link   ') + m(r.url) + '\n');
  const go = flag('--open') ? 'y' : await rl(' Open X with this text now? [Y/n] ');
  if (!/^n/i.test(go)) { const { opened, error } = openInX(r, () => commandAudit('share')); if (error) sayAudit('share', { error }); console.log(d(opened ? ' opened. ' + postStep(r) : ' X did not open: use the link above.')); }
}
if (WEEKLY) {
  let db;
  try {
    const cfg = { days: DAYS, hosts: HOSTS, git: false, fresh: true };
    const info = DEMO ? null : await scan(cfg, () => {});
    const D = DEMO ? demoData({ git: false }) : buildData(await analyse(info.runDir), null, cfg, info);
    if (!D.plans.length || !(D.totals.output_tokens || D.totals.api_value_usd || D.plans.some(p => p.has_unpriced))) throw new Error('no allowance data for this week');
    if (!DEMO) {
      db = openWeekly(HOME);
      // Millisecond collisions must still record one row per successful invocation.
      const exists = db.prepare('SELECT 1 FROM weekly WHERE generated_at = ?');
      while (exists.get(D.generated_at)) D.generated_at = new Date(Date.parse(D.generated_at) + 1).toISOString();
    }
    const checkpoint = prepareWeekly(D, db ? weeklyBaseline(db, D) : null);
    checkpoint.audit_log = NO_FILES ? null : path.resolve(`${STAMP}-worthit-audit.log`);
    const result = await makeShare(D, 'allowance', { agent: null, clipOk: false, files: !NO_FILES });
    if (!NO_FILES && !result.image) throw new Error(`allowance PNG could not be rendered: ${result.imageError}; use --no-files to skip the image`);
    if (result.imageNote) console.error('worthit weekly: ' + result.imageNote);
    checkpoint.text = result.text; checkpoint.image = result.image;
    if (db) audit('write', tilde(path.join(HOME, 'worthit.db')) + '  (weekly checkpoint)');
    if (checkpoint.audit_log) writeAudit(checkpoint.audit_log, VERSION);
    if (db) saveWeekly(db, checkpoint);
    console.log(JSON.stringify(checkpoint, null, 1));
    process.exitCode = checkpoint.safe_to_post || flag('--allow-partial') ? 0 : 3;
  } catch (e) {
    audit('note', 'weekly checkpoint not saved; any weekly checkpoint write above was attempted. Audit log write entries record attempts, including retries.');
    console.error('worthit weekly: ' + e.message); process.exitCode = 1;
    if (!NO_FILES) {
      const file = path.resolve(`${STAMP}-worthit-audit.log`);
      try { writeAudit(file, VERSION); console.error('worthit weekly: audit log: ' + file); }
      catch (error) { console.error('worthit weekly: could not write audit log ' + file + ': ' + error.message); }
    }
  }
  finally { db?.close(); }
} else if (SHARE) {
  try { await share(); }
  catch (e) { if (AUDIT.length) sayAudit('share', commandAudit('share')); console.error('worthit share: ' + e.message); process.exit(1); }
  await finish();
}
else {
if (ASK && !DEMO && (F_AI === 'no' || !AGENTS.length)) { console.error('worthit: ' + askNeedsAgent()); process.exit(2); }   // the flags already settle it: no scan
console.log('\n' + LOGO.join('\n') + '\n ' + m('what your AI coding subscription is really worth') + d(`  ·  v${VERSION}  ·  ` + (DEMO ? 'demo · sample data' : 'reads your local logs')));
const fake = () => { const s = new PassThrough(); s.isTTY = true; s.setRawMode = () => s; s.ref = () => s; s.unref = () => s; return s; };   // no keyboard (pipes, tests): a stand-in input
const stdin = process.stdin.isTTY ? null : fake();
render(h(App), stdin ? { stdin } : {});
if (stdin && TEST_INPUT) { let t = 0; for (const [ms, text] of JSON.parse(TEST_INPUT)) { t += ms; setTimeout(() => stdin.write(text), t); } }   // scripted keys and clicks, for tests
}
