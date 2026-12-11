import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const isolated = isolatedEnvironment();
const { home, tmp, env, python } = isolated;
const support = path.join(root, 'test/support');
Object.assign(env, { PYTHONPATH: support, NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}` });
const options = { cwd: tmp, env, encoding: 'utf8', timeout: 30000 };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const reportPath = 'weeks/2026-11-14/report.json';
const base = path.join(home, '.gemini/antigravity');

try {
  writeAgySummaries(base);
  fs.mkdirSync(path.join(base, 'log'));
  // Each process names its account only after both caps. Both resets are inside the scan.
  for (const n of [1, 2]) {
    const id = `aaaaaaaa-0000-4000-8000-00000000000${n}`;
    fs.writeFileSync(path.join(base, 'log', `process-${n}.log`), [
      `I1111 09:00:00.000000 1 agent.go:1] start conversation_id=${id}`,
      'E1111 11:00:00.000000 1 agent.go:1] agent executor error: RESOURCE_EXHAUSTED: quota exhausted. Resets in 48h0m0s',
      `I1111 12:00:00.000000 1 auth.go:1] applyAuthResult: email=fixture-${n}@example.test`,
    ].join('\n') + '\n');
    const dir = path.join(base, 'brain', id, '.system_generated/logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'transcript.jsonl'), JSON.stringify({
      created_at: '2026-11-11T10:00:00Z', model: 'gemini-4-neon', input_tokens: 100, output_tokens: 100000,
    }) + '\n');
  }

  const data = JSON.parse(execFileSync(process.execPath, [path.join(root, 'bin/worthit.mjs'),
    '--json', '--hosts', 'none', '--ai', 'no', '--git', 'no', '--days', '21'], options));
  const scan = read(path.join(env.WORTHIT_HOME, 'run-keep/local.json'));
  const caps = scan.events.filter(e => e.kind === 'cap');
  assert.deepEqual(caps.map(e => e.account), ['unknown', 'unknown']);
  assert.deepEqual(scan.buckets.map(b => b.login), ['unknown', 'unknown']);
  assert.equal(data.tools.find(t => t.key === 'antigravity').output, 200000);

  const report = read(path.join(env.WORTHIT_HOME, reportPath));
  assert.equal(report.google_unbound_caps, 2);
  assert.match(report.this_week.google_note, /caps were hit but could not be tied to an account/i);
  assert.deepEqual({
    weeks: report.google_weeks.map(w => [w.quality, w.cap_events, w.measured.output_tokens]),
    candidates: report.this_week.google_candidates,
    weeklyValue: data.plans.find(p => p.key === 'google')?.usd_per_full_week ?? null,
  }, { weeks: [], candidates: 0, weeklyValue: null }, 'unbound caps and usage cannot establish an account-week');

  // Saved scans can also carry null, missing, empty or unattributed accounts.
  delete caps[0].account;
  caps[1].account = null;
  scan.events.push(
    { ...caps[0], account: '', ts: '2026-11-11T11:01:00' },
    { ...caps[0], account: 'unattributed', ts: '2026-11-11T11:02:00' },
    { ...caps[0], resets_in_hours: 24, ts: '2026-11-11T11:03:00' },
  );
  delete scan.buckets[0].login;
  scan.buckets[1].login = null;
  const saved = path.join(tmp, 'saved');
  fs.mkdirSync(saved);
  function savedReport() {
    fs.writeFileSync(path.join(saved, 'local.json'), JSON.stringify(scan));
    execFileSync(python, [path.join(root, 'core/weekly.py'), saved], {
      ...options, env: { ...env, WORTHIT_OUT: tmp },
    });
    return read(path.join(tmp, reportPath));
  }
  const legacy = savedReport();
  assert.equal(legacy.google_unbound_caps, 4, 'short resets are ineligible regardless of account');
  assert.deepEqual(legacy.google_weeks, []);
  assert.equal(legacy.this_week.google, null);

  scan.events = [{ ...caps[0], ts: '2026-10-30T11:00:00', resets_at: Date.parse('2026-11-01T11:00:00Z') / 1000 }];
  const oldOnly = savedReport();
  assert.equal(oldOnly.google_unbound_caps, 1);
  assert.equal(oldOnly.this_week.google_note, undefined);
} finally {
  isolated.cleanup();
}
