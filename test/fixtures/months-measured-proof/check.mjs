// F8 regression: plan_value weekly_limit_usd only averages proof='measured' rows; Markdown & share labels never call floors measured.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';
import { cardSpec } from '../../../src/card.mjs';
import { strip } from '../../../src/draw.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, bin, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

try {
  const reset = 1794657600;
  writeJsonl(path.join(home, '.claude/projects/p1/s1.jsonl'), [
    { timestamp: '2026-11-13T08:30:00Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 500000 } } },
  ]);
  writeJsonl(path.join(home, '.worthit/claude-limits.jsonl'), [
    { ts: '2026-11-13T04:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:01:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:02:00Z', session: 's3', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T08:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 50, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T12:00:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 100, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
  ]);
  // Missing SSH host box-b makes Claude a 'floor' on this run.
  fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
  fs.writeFileSync(path.join(home, '.ssh/config'), 'Host box-b\n  HostName box-b.invalid\n');
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\nexit 255\n', { mode: 0o755 });

  // Sub-case A: Floor-only month -> weekly_limit_usd is null, readings is 0, Markdown Measured weekly limit cell is empty.
  const storeA = path.join(tmp, 'store-a'), outA = path.join(tmp, 'out-a');
  fs.mkdirSync(outA);
  const runJsonA = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], {
    cwd: outA, env: { ...env, WORTHIT_HOME: storeA }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(runJsonA.status, 0, runJsonA.stderr);
  const D_A = JSON.parse(runJsonA.stdout);
  assert.equal(D_A.plans.find(p => p.key === 'claude').proof, 'floor');
  assert.ok(D_A.months.length >= 1);
  for (const m of D_A.months) {
    assert.equal(m.weekly_limit_usd, null, `floor month ${m.month}/${m.key} must have weekly_limit_usd === null`);
    assert.equal(m.weekly_limit_readings, 0, `floor month ${m.month}/${m.key} must have weekly_limit_readings === 0`);
  }

  const runTuiA = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], {
    cwd: outA, input: '', env: { ...env, COLUMNS: '120', LINES: '40', WORTHIT_HOME: storeA }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(runTuiA.status, 0, runTuiA.stderr);
  const mdA = fs.readFileSync(path.join(outA, '2026-11-14-worthit.md'), 'utf8');
  assert.match(mdA, /^- API value used: \$[\d,]+/m, 'priced usage keeps its ordinary value label');
  const monthSectionA = mdA.split('## Month by month')[1].split('## ')[0];
  assert.match(monthSectionA, /\| 2026-11 \| Claude Ultra \|[^|\n]+\|[^|\n]+\|[^|\n]+\|  \|/, 'floor month leaves Measured weekly limit cell blank');

  // Verify share value / ranking on floor-only last.json.
  for (const topic of ['value', 'ranking']) {
    const sr = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'share', topic, '--ai', 'no', '--no-files'], {
      cwd: outA, env: { ...env, WORTHIT_HOME: storeA }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
    });
    assert.equal(sr.status, 0, sr.stderr);
    const sout = JSON.parse(sr.stdout);
    assert.doesNotMatch(sout.text, /\bmeasured\b/i, `share ${topic} on floor run must not say measured`);
    assert.match(sout.text, /at least/, `share ${topic} on floor run must say at least`);
  }

  // Sub-case B: Mixed month (measured $600 + legacy $200 + floor $100) averages ONLY measured ($600, count 1).
  const storeB = path.join(tmp, 'store-b'), outB = path.join(tmp, 'out-b');
  fs.mkdirSync(storeB, { recursive: true });
  fs.mkdirSync(outB, { recursive: true });
  const dbB = new DatabaseSync(path.join(storeB, 'worthit.db'));
  dbB.exec(`CREATE TABLE day_provider (day TEXT, provider TEXT, api_usd REAL, output_tokens INTEGER, requests INTEGER, PRIMARY KEY (day, provider));
    CREATE TABLE day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER);
    CREATE TABLE plan_value (day TEXT, provider TEXT, plan TEXT, usd_per_full_week INTEGER, times_plan_price INTEGER, stretches INTEGER, proof TEXT, source_roots TEXT, has_unpriced INTEGER, PRIMARY KEY (day, provider));
    INSERT INTO plan_value VALUES ('2026-11-07', 'claude', 'Claude Ultra', 600, 13, 1, 'measured', '[]', 0);
    INSERT INTO plan_value VALUES ('2026-11-12', 'claude', 'Claude Ultra', 200, 4, 1, 'measured', '[]', NULL);`);
  dbB.close();

  // One input-only unpriced request affects Claude dollars even with zero unpriced output.
  writeJsonl(path.join(home, '.claude/projects/p1/s4.jsonl'), [
    { timestamp: '2026-11-13T08:32:00Z', sessionId: 's4', requestId: 'r4', message: { id: 'm4', model: 'claude-fixture-unknown', usage: { input_tokens: 100, output_tokens: 0 } } },
  ]);
  writeAgySummaries(path.join(home, '.gemini/antigravity'));
  writeJsonl(path.join(home, '.gemini/antigravity/brain/fixture/.system_generated/logs/transcript.jsonl'), [
    { created_at: '2026-11-13T08:33:00Z', model: 'deepseek-fixture-unknown', input_tokens: 100, output_tokens: 200000 },
  ]);

  const runJsonB = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], {
    cwd: outB, env: { ...env, WORTHIT_HOME: storeB }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(runJsonB.status, 0, runJsonB.stderr);
  const D_B = JSON.parse(runJsonB.stdout);
  const mix = D_B.model_mix;
  assert.equal(mix.series.find(row => row.model === 'deepseek-fixture-unknown').usd_per_m_output, null);
  assert.equal(mix.open.usd_per_m_output, null);
  assert.equal(mix.closed.usd_per_m_output, null, 'input-only unpriced usage withholds the closed aggregate rate');
  assert.ok(mix.series.find(row => row.model === 'sonnet-5-5').usd_per_m_output > 0, 'priced model keeps its own rate');
  assert.deepEqual(cardSpec('open', D_B).rows.map(row => row.note), ['', '']);
  const claudeMonth = D_B.months.find(m => m.month === '2026-11' && m.key === 'claude');
  assert.equal(claudeMonth.weekly_limit_usd, 600, 'only measured plan_value row enters weekly_limit_usd');
  assert.equal(claudeMonth.weekly_limit_readings, 1, 'only measured plan_value row enters weekly_limit_readings');

  const runTuiB = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], {
    cwd: outB, input: '', env: { ...env, COLUMNS: '120', LINES: '40', WORTHIT_HOME: storeB }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(runTuiB.status, 0, runTuiB.stderr);
  const mdB = fs.readFileSync(path.join(outB, '2026-11-14-worthit.md'), 'utf8');
  assert.ok(mdB.includes(`- API value used: at least $${D_B.totals.api_value_usd} (not compared)`));
  const table = strip(runTuiB.stdout);
  assert.match(table, /Claude Code[^\n]*at least \$\d+/);
  assert.match(table, /Antigravity[^\n]*at least \$0/);
  assert.match(table, /Last 7 days[^\n]*at least \$\d+/);
  assert.match(mdB, /\| 2026-11 \| Claude Ultra \|[^|\n]+\|[^|\n]+\|[^|\n]+\| \$600 \|/);

  console.log('months-measured-proof: PASS');
} finally {
  isolated.cleanup();
}
