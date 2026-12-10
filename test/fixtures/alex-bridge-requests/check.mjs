import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

function jsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
}

function scan() {
  const run = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
    cwd: tmp, env, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(run.status, 0, run.stderr || run.error?.message);
  return JSON.parse(run.stdout);
}

try {
  const cwd = path.join(tmp, 'fixture-project');
  const origin = 'https://forge.example.invalid/fixture/bridge.git';
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.git/config'), `[remote "origin"]\n  url = ${origin}\n`);
  const claudeModel = 'claude-sonnet-5-5', claudeSession = 'claude-fixture', codexSession = 'codex-fixture';
  const claudeRequest = (timestamp, id, model, input_tokens, output_tokens) => ({
    timestamp, sessionId: claudeSession, requestId: id, cwd, gitBranch: 'fixture-claude', type: 'assistant',
    message: { id, role: 'assistant', model, usage: { input_tokens, output_tokens } },
  });
  jsonl(path.join(home, '.claude/projects/fixture/mixed.jsonl'), [
    claudeRequest('2026-11-13T08:30:00Z', 'priced', claudeModel, 100, 100000),
    claudeRequest('2026-11-13T08:35:00Z', 'bridged', 'alex', 11, 13),
  ]);
  const reset = Date.parse('2026-11-14T12:00:00Z') / 1000;
  jsonl(path.join(home, '.worthit/claude-limits.jsonl'), [
    ['04:00', claudeSession, 0], ['04:01', 'meter-fixture-b', 0], ['04:02', 'meter-fixture-c', 0],
    ['08:00', claudeSession, 50], ['12:00', 'meter-fixture-b', 100],
  ].map(([hhmm, session, used_percentage]) => ({
    ts: `2026-11-13T${hhmm}:00Z`, session, account: 'fixture-meter', model: claudeModel,
    seven_day: { used_percentage, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset },
  })));

  const timestamp = '2026-11-13T09:15:00Z';
  const usage = { input_tokens: 29, cached_input_tokens: 7, output_tokens: 31, total_tokens: 60 };
  jsonl(path.join(home, '.codex/sessions/bridge.jsonl'), [
    { timestamp, type: 'session_meta', payload: { id: codexSession, cwd, git: { branch: 'fixture-codex', repository_url: origin } } },
    { timestamp, type: 'turn_context', payload: { model: 'alex-eco' } },
    { timestamp, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } } },
  ]);

  const data = scan();
  const plan = data.plans.find(p => p.key === 'claude');
  assert.equal(plan?.proof, 'measured', 'the Claude meter week stays measured with a bridged alex request');
  assert.equal(plan.has_unpriced, false);

  const tools = Object.fromEntries(data.tools.map(t => [t.key, t]));
  const alex = tools.alex;
  assert.ok(alex?.found, 'bridged usage alone creates the alex tool row');
  assert.deepEqual([alex.requests, alex.fresh, alex.cached, alex.output, alex.unpriced_output_tokens, alex.usd], [2, 33, 7, 44, 44, 0]);
  assert.deepEqual(data.unpriced_models_output_tokens, { alex: 13, 'alex-eco': 31 });
  assert.equal(tools.claude.requests, 1);
  assert.equal(tools.codex.requests, 0);
  for (const tool of [tools.claude, tools.codex]) assert.equal(tool.unpriced_output_tokens, 0, tool.key);
  assert.deepEqual([tools.claude.sessions, tools.codex.sessions, alex.sessions], [1, 0, 2]);

  const weeks = path.join(env.WORTHIT_HOME, 'weeks');
  const week = fs.readdirSync(weeks).find(name => /^\d{4}-/.test(name));
  const report = JSON.parse(fs.readFileSync(path.join(weeks, week, 'report.json'), 'utf8'));
  const bridged = report.project_activity.filter(row => row.provider === 'alex');
  assert.deepEqual(bridged.map(row => [row.model, row.branch, row.project, row.requests, row.output]), [
    ['alex', 'fixture-claude', 'forge.example.invalid/fixture/bridge', 1, 13],
    ['alex-eco', 'fixture-codex', 'forge.example.invalid/fixture/bridge', 1, 31],
  ]);

  // Simulate upgrading with a saved scan whose buckets still belong to the log readers.
  const savedFile = path.join(env.WORTHIT_HOME, 'run-keep/local.json');
  const saved = JSON.parse(fs.readFileSync(savedFile, 'utf8'));
  for (const b of saved.buckets.filter(b => b.provider === 'alex')) b.provider = b.session === claudeSession ? 'claude' : 'codex';
  const mixed = saved.sessions.find(s => s.provider === 'claude');
  const mixedAlex = saved.sessions.find(s => s.provider === 'alex' && s.id === claudeSession);
  mixed.tokens += mixedAlex.tokens;
  mixed.last = mixedAlex.last;
  saved.sessions = saved.sessions.filter(s => s !== mixedAlex);
  saved.sessions.find(s => s.id === codexSession).provider = 'codex';
  fs.writeFileSync(savedFile, JSON.stringify(saved));
  const upgraded = scan();
  assert.deepEqual(upgraded.machines_retained, [], 'old attribution alone does not make the saved scan fuller');
  assert.equal(upgraded.plans.find(p => p.key === 'claude').proof, 'measured');
  assert.deepEqual(upgraded.tools, data.tools, 'a pre-fix saved scan cannot duplicate bridged requests');
  console.log('alex-bridge-requests: PASS');
} finally {
  isolated.cleanup();
}
