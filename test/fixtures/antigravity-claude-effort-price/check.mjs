// #215 regression: Antigravity logs Claude ids with an effort suffix (claude-opus-5-5-high). Anthropic's list
// price does not vary by effort, so the id is priced at its base model's rate and keeps its logged name per model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};
const store = path.join(tmp, 'store');
const cli = args => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], {
    cwd: tmp, env: { ...env, WORTHIT_HOME: store }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout);
};
const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: ${actual} != ${expected}`);

try {
  const ts = '2026-11-13T10:30:00Z';
  const tokens = { input_tokens: 1000000, cache_read_tokens: 1000000, output_tokens: 100000 };
  writeAgySummaries(path.join(home, '.gemini/antigravity'));
  writeJsonl(path.join(home, '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl'), [
    { created_at: ts, model: 'claude-opus-5-5-high', ...tokens },
    { created_at: ts, model: 'claude-opus-5-5', ...tokens },
    // Controls: an unknown base and a suffix that is not an effort level stay unpriced, under the id as logged.
    { created_at: ts, model: 'claude-9-test-high', input_tokens: 0, output_tokens: 50000 },
    { created_at: ts, model: 'claude-opus-5-5-turbo', input_tokens: 0, output_tokens: 70000 },
  ]);

  const D = cli(['--json', '--git', 'no', '--ai', 'no', '--hosts', 'none']);
  assert.deepEqual(D.unpriced_models_output_tokens, { 'claude-9-test-high': 50000, 'claude-opus-5-5-turbo': 70000 },
    'claude-opus-5-5-high is not an unpriced model');
  const warning = D.warnings.find(w => w.includes('unpriced models excluded from API dollars')) || '';
  assert.ok(!warning.includes('claude-opus-5-5-high'), `effort-suffixed Claude id is priced: ${warning}`);
  assert.equal(D.tools.find(t => t.key === 'antigravity').unpriced_output_tokens, 120000, 'only the controls are unpriced');

  // Per model, the id stays as logged and carries the base model's list rate.
  const rows = cli(['sql', "SELECT model, provider, output_tokens, api_usd, has_unpriced FROM day_model WHERE day='2026-11-13'"]);
  const row = model => rows.find(r => r.model === model) || assert.fail(`no day_model row for ${model}: ${JSON.stringify(rows)}`);
  // claude-opus-5-5, USD per 1M tokens: 4 in / 0.2 cache read / 20 out.
  const usd = 1 * 4 + 1 * 0.2 + 0.1 * 20;
  close(row('claude-opus-5-5-high').api_usd, usd, 'claude-opus-5-5-high at the claude-opus-5-5 rate');
  close(row('claude-opus-5-5').api_usd, usd, 'claude-opus-5-5');
  assert.equal(row('claude-opus-5-5-high').has_unpriced, 0, 'claude-opus-5-5-high has a price');
  for (const model of ['claude-9-test-high', 'claude-opus-5-5-turbo']) {
    assert.deepEqual([row(model).api_usd, row(model).has_unpriced], [0, 1], `${model} stays unpriced`);
  }

  // A plan's has_unpriced is any(row.unpriced) over its rows (core/weekly.py summ). The same per-row flag
  // drives the report's hourly activity and model_days, so the priced id must not raise it there.
  const wkDir = path.join(store, 'weeks', fs.readdirSync(path.join(store, 'weeks')).filter(x => /^\d{4}-/.test(x)).sort().pop());
  const report = JSON.parse(fs.readFileSync(path.join(wkDir, 'report.json'), 'utf8'));
  const md = report.model_days.find(m => m.model === 'claude-opus-5-5-high') || assert.fail(`no model_days row: ${JSON.stringify(report.model_days)}`);
  assert.equal(md.has_unpriced, false, 'model_days row is priced');
  close(md.usd, usd, 'model_days usd');
  assert.ok(report.project_activity.filter(a => a.model === 'claude-opus-5-5-high').every(a => a.cost_complete === true), 'project activity cost is complete');

  const py = spawnSync(python, ['-c', `
import json
from collections import Counter
from pricing import price
PR = {'claude': {'claude-opus-5-5': {'in': 4, 'cache_read': 0.2, 'out': 20}}, 'google': {'gemini-4-neon': {'in': 3, 'cache_read': 0.15, 'out': 15}}}
b = {'provider': 'antigravity', 'input_uncached': 0, 'cache_read': 0, 'output': 1000000}
u = Counter()
plan_rows = [price({**b, 'model': m}, PR, u) for m in ('claude-opus-5-5-high', 'claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-xhigh')]
print(json.dumps([plan_rows, dict(u)]))
`], { cwd: tmp, env: { ...env, PYTHONPATH: path.join(root, 'core') }, encoding: 'utf8', timeout: 30000 });
  assert.equal(py.status, 0, py.stderr);
  assert.deepEqual(JSON.parse(py.stdout), [[20, 20, 20, 20], {}], 'every effort level takes the base rate and none is unpriced');
  console.log('antigravity-claude-effort-price: effort-suffixed Claude ids are priced at the base model rate');
} finally {
  isolated.cleanup();
}
