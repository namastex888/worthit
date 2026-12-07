import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const model = 'gpt-6-luna';
const { tmp, env, cleanup } = isolatedEnvironment();
const support = path.join(root, 'test/support');
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

function writeRequest(day, input, read, write, output) {
  const timestamp = `${day}T12:00:00Z`;
  const id = `synthetic-luna-${day}`;
  const usage = { input_tokens: input, cached_input_tokens: read, cache_write_input_tokens: write,
    output_tokens: output, total_tokens: input + output };
  const records = [
    { type: 'session_meta', payload: { id } },
    { type: 'turn_context', payload: { model } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } } },
  ];
  const dir = path.join(env.CODEX_HOME, 'sessions', ...day.split('-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `rollout-${id}.jsonl`), records.map(r => JSON.stringify({ timestamp, ...r })).join('\n') + '\n');
}

try {
  writeRequest('2026-11-12', 200000, 80000, 20000, 50000);
  writeRequest('2026-11-13', 340000, 90000, 50000, 70000);
  const report = JSON.parse(execFileSync(process.execPath, [
    path.join(root, 'bin/worthit.mjs'), '--json', '--git', 'no', '--ai', 'no', '--hosts', 'none',
  ], { cwd: tmp, env, encoding: 'utf8' }));
  const weeks = path.join(env.WORTHIT_HOME, 'weeks');
  const [week] = fs.readdirSync(weeks).filter(name => /^\d{4}-/.test(name));
  const { project_activity } = JSON.parse(fs.readFileSync(path.join(weeks, week, 'report.json'), 'utf8'));
  const values = project_activity.filter(r => r.provider === 'codex' && r.model === model);
  assert.equal(values.length, 2);
  // The hourly report keeps the full API value before the ledger rounds to cents.
  const expected = {
    '2026-11-12T12': (100000 * 0.10 + 80000 * 0.01 + 20000 * 0.125 + 50000 * 0.50) / 1e6,
    '2026-11-13T12': (200000 * 0.20 + 90000 * 0.02 + 50000 * 0.25 + 70000 * 0.75) / 1e6,
  };
  for (const { hour, usd } of values) {
    assert.ok(Math.abs(usd - expected[hour]) < 1e-12, `${hour}: expected $${expected[hour]}, got $${usd}`);
  }
  assert.equal(Object.hasOwn(report.unpriced_models_output_tokens, model), false);
} finally { cleanup(); }
