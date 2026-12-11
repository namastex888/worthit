import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';

const { tmp, env, python, cleanup } = isolatedEnvironment();
const root = path.resolve(import.meta.dirname, '../../..');
const run = path.join(tmp, 'run');
const since = '2026-11-08T00:00:00Z';
const model = 'claude-opus-4-6';
const meter = { host: 'fixture-meter', since, buckets: [],
  meter_fields: ['ts', 'session', 'label', 'week_pct', 'week_reset'], meter_readings: [] };
const cap = { host: 'fixture-cap', since, buckets: [], events: [] };
const unlogged = { host: 'fixture-unlogged', since, buckets: [] };

function addStretch(day, measuredOutput, unloggedOutput) {
  const date = `2026-11-${day}`;
  const reset = Date.parse(`${date}T12:00:00Z`) / 1000;
  const session = `cap-${day}`;
  for (const [time, id, pct] of [
    ['00:00', 'a', 0], ['00:01', 'b', 0], ['00:02', 'c', 0],
    ['03:00', 'a', 50], ['06:00', 'b', 100],
  ]) meter.meter_readings.push([`${date}T${time}:00Z`, `${day}-${id}`, 'fixture-login', pct, reset]);
  cap.events.push({ provider: 'claude', session, ts: `${date}T06:05:00Z`, limit_type: 'seven_day', resets_at: reset });
  const bucket = { provider: 'claude', session, model, hour: `${date}T04`, requests: 1, output: measuredOutput };
  cap.buckets.push(bucket);
  if (unloggedOutput) unlogged.buckets.push({ ...bucket, session: `other-${day}`, output: unloggedOutput });
}

try {
  addStretch('10', 400000, 0);       // $10 measured, nothing unlogged.
  addStretch('11', 400000, 39600);   // $0.99 unlogged, just below 10%.
  addStretch('12', 36000, 3600);     // $0.09 unlogged, exactly 10% of $0.90.
  addStretch('13', 800000, 400000);  // $10 unlogged, half the measured value.
  fs.mkdirSync(run);
  for (const scan of [meter, cap, unlogged]) {
    fs.writeFileSync(path.join(run, scan.host + '.json'), JSON.stringify(scan));
  }
  execFileSync(python, [path.join(root, 'core/weekly.py'), run], { cwd: tmp,
    env: { ...env, PYTHONPATH: path.join(root, 'test/support'), FIXTURE_NOW: '2026-11-14T12:00:00Z', WORTHIT_OUT: tmp } });
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'weeks/2026-11-14/report.json'), 'utf8'));
  const stints = report.claude_stints;
  assert.equal(stints.length, 4);
  for (const stint of stints) assert.deepEqual(stint.joined_by_cap_match, [cap.host]);
  assert.deepEqual(stints.map(s => s.measured.api_usd), [10, 10, 0.90, 20]);
  assert.deepEqual(stints.map(s => s.unlogged_usage_same_period_usd), [0, 0.99, 0.09, 10]);
  assert.deepEqual(stints.map(s => s.quality), ['clean', 'clean', 'partial', 'partial']);
  assert.equal(report.this_week.claude_candidates, 2);
  assert.equal(report.this_week.claude.usd_per_full_week, 10);
  assert.equal(report.pooled.claude.usd_per_full_week, 10);
} finally { cleanup(); }
