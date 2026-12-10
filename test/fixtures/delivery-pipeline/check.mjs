// Real CLI -> collectors -> scan -> pricing -> model aggregation -> last.json -> lookup.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { openStore } from '../../../src/store.mjs';
import { isolatedEnvironment } from '../../support/environment.mjs';
const folder = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(folder, '../../..');
const i = isolatedEnvironment(), { env, home, bin, python, tmp } = i;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(root, 'test/support/clock.mjs')}`, PYTHONPATH: path.join(root, 'test/support'), FIXTURE_NOW: '2026-11-21T12:00:00Z', FIXTURE_MACHINE: 'box-a', FIXTURE_TRACE: path.join(tmp, 'commands.jsonl') });
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); };
const writeLog = (f, records) => write(f, records.map(r => JSON.stringify(r)).join('\n') + '\n');
const run = (exe, args) => { const r = spawnSync(exe, args, { cwd: tmp, env, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 }); assert.equal(r.status, 0, r.stderr || r.error); return r.stdout; };
const cli = args => JSON.parse(run(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args]));
try {
  // The stub accepts command as its first argument; wrappers keep executable paths synthetic.
  for (const name of ['gh', 'glab', 'usagemeter']) { write(path.join(bin, name), `#!/bin/sh\nexec '${process.execPath}' '${path.join(folder, 'forge-stub.mjs')}' '${name}' "$@"\n`); fs.chmodSync(path.join(bin, name), 0o755); }
  fs.mkdirSync(env.METER_STATE_DIR, { recursive: true });
  run(python, ['-c', "import sqlite3,sys; d=sqlite3.connect(sys.argv[1]); d.executescript('CREATE TABLE pr(repo TEXT,pr INTEGER,merged_ms INTEGER); CREATE TABLE cwd_repo(repo TEXT,cwd TEXT,checked_ms INTEGER)'); d.close()", path.join(env.METER_STATE_DIR, 'meter.db')]);
  const timestamp = '2026-11-19T12:00:00Z', branch = 'feat/example', model = 'gpt-6.2-sol';
  const astraModel = 'gpt-6.2-astra';
  const claudeCwd = path.join(home, 'web-client');
  write(path.join(claudeCwd, '.git/config'), '[remote "origin"]\n url = https://forge.example/acme/web-client.git\n');
  writeLog(path.join(home, '.claude/projects/example/usage.jsonl'), [
    { timestamp, sessionId: 'synthetic-claude', requestId: 'request-1', cwd: claudeCwd, gitBranch: branch,
      message: { id: 'message-1', model: 'claude-sonnet-5-5', usage: { output_tokens: 100000 } } },
  ]);
  // input_tokens holds cache reads and writes (#203): 100000 read + 40000 written + the ordinary rest.
  const short = { input_tokens: 240000, cached_input_tokens: 100000, cache_write_input_tokens: 40000, output_tokens: 69000, total_tokens: 309000 };
  const long = { input_tokens: 540000, cached_input_tokens: 100000, cache_write_input_tokens: 40000, output_tokens: 12000, total_tokens: 552000 };
  const total = Object.fromEntries(Object.keys(short).map(key => [key, short[key] + long[key]]));
  const astraCwd = path.join(home, 'sandbox');
  fs.mkdirSync(astraCwd);
  const codexSessions = [
    { id: 'synthetic-codex', cwd: path.join(home, 'app-api'), git: { branch, repository_url: 'https://github.com/acme/app-api.git' }, model },
    { id: 'synthetic-astra', cwd: astraCwd, model: astraModel },
  ];
  for (const { model: sessionModel, ...session } of codexSessions) {
    writeLog(path.join(env.CODEX_HOME, `sessions/${session.id}.jsonl`), [
      { timestamp, type: 'session_meta', payload: session },
      { timestamp, type: 'turn_context', payload: { model: sessionModel } },
      { timestamp, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: short, last_token_usage: short } } },
      { timestamp: '2026-11-19T12:01:00Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: long } } },
    ]);
  }
  write(path.join(env.WORTHIT_HOME, 'settings.json'), JSON.stringify({ projects: { first_pass_exclude: ['forge.example/acme/web-client'] } }));
  delete env.WORTHIT_NO_CACHE;
  const evidenceRows = () => {
    const db = openStore(path.join(env.WORTHIT_HOME, 'worthit.db'), { readOnly: true });
    try { return db.prepare('SELECT * FROM pr_evidence ORDER BY forge').all(); } finally { db.close(); }
  };
  const d = cli(['--json', '--hosts', 'none', '--no-files']);
  assert.equal(d.git.merged_prs, 2); assert.equal(d.projects.rows.reduce((n, r) => n + r.merged_prs, 0), 2);
  assert.equal(d.projects.delivery.coverage.canonical_deliveries, 2);
  // RFC 0010 delivery 2: the real collector carries the audit counts into the run's data.
  const { requests_used, ...counts } = d.projects.delivery.coverage.evidence;
  assert.deepEqual(counts, { from_cache: 0, from_network: 2, revalidated: 0, not_read: 0, request_limit: 1200 });
  assert.ok(Number.isInteger(requests_used) && requests_used > 0);
  const report = JSON.parse(fs.readFileSync(path.join(env.WORTHIT_HOME, 'weeks/2026-11-21/report.json'), 'utf8'));
  const astra = report.project_activity.find(r => r.provider === 'codex' && r.model === astraModel);
  assert.equal(astra.requests, 2);
  // Astra short: (100000 × $8 + 100000 × $0.40 + 40000 × $10 + 69000 × $40) / 1000000 = $4.
  // Astra long: (400000 × $16 + 100000 × $0.80 + 40000 × $20 + 12000 × $60) / 1000000 = $8.
  assert.equal(astra.usd, 12, 'GPT-6.2 Astra must use its short- and long-context rates');
  assert.equal(Object.hasOwn(report.unpriced_models_output_tokens, astraModel), false, 'GPT-6.2 Astra must have a price entry');
  assert.equal(Object.hasOwn(report.unpriced_models_output_tokens, model), false, 'GPT-6.2 Sol must have a price entry');
  const activity = report.project_activity.find(r => r.provider === 'codex' && r.model === model);
  assert.equal(activity.requests, 2);
  assert.equal(activity.cost_complete, true);
  // Standard rates per million yield $1 for the short request and $2 for the long request.
  assert.equal(activity.usd, 3);
  const github = d.projects.delivery.deliveries.find(r => r.project.startsWith('github.com'));
  assert.equal(github.first_pass.state, 'first_try');
  assert.equal(github.lead_model, model);
  assert.equal(github.lead_api_value_usd, 3);
  assert.equal(github.cost_floor, false);
  assert.equal(d.projects.delivery.models.find(r => r.model === model).prs_led, 1);
  const gitlab = d.projects.delivery.deliveries.find(r => r.project.startsWith('forge.example'));
  assert.equal(gitlab.lead_model, 'claude-sonnet-5-5');
  assert.ok(gitlab.api_value_usd > 0);
  assert.equal(gitlab.first_pass.state, 'not_measured');
  assert.ok(d.projects.delivery.coverage.forges.every(f => f.answered && ['metadata', 'commits', 'parents', 'diffs'].every(k => f[k].complete)));
  const saved = JSON.parse(fs.readFileSync(path.join(env.WORTHIT_HOME, 'last.json'))); assert.deepEqual(saved.projects, d.projects);
  const before = fs.readFileSync(env.FIXTURE_TRACE, 'utf8'); assert.deepEqual(cli(['get', 'projects.delivery.daily']), d.projects.delivery.daily);
  assert.equal(fs.readFileSync(env.FIXTURE_TRACE, 'utf8'), before, 'saved lookup makes no request');
  const cached = evidenceRows();
  assert.deepEqual(cached.map(r => r.forge), ['github', 'gitlab']);
  const off = cli(['--json', '--hosts', 'none', '--git', 'no', '--no-files']); assert.equal(off.projects.delivery, null);
  assert.equal(fs.readFileSync(env.FIXTURE_TRACE, 'utf8'), before, 'git off makes no metadata/network calls');
  assert.deepEqual(evidenceRows(), cached, 'git off leaves both evidence rows untouched');
  assert.ok(!before.includes('unexpected')); console.log('delivery-pipeline: GitHub/self-managed GitLab collect/build/save/config/lookup and git-off passed');
} finally { i.cleanup(); }
