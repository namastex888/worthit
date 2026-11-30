// F5 regression: unpriced models (including Claude lc_output and Antigravity claude-*) must be tracked, warned, and downgrade measured -> estimate.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { openWeekly, prepareWeekly, saveWeekly, weeklyBaseline } from '../../../src/weekly.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

try {
  const reset = 1794657600;
  // Valid Claude stint + normal & long-context (>100K input) unlisted Claude model + known Claude model.
  writeJsonl(path.join(home, '.claude/projects/p1/s1.jsonl'), [
    { timestamp: '2026-11-13T08:30:00Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-haiku-6-tiny', usage: { input_tokens: 1000, output_tokens: 1000000 } } },
    { timestamp: '2026-11-13T08:35:00Z', sessionId: 's1', requestId: 'r2', message: { id: 'm2', model: 'claude-haiku-6-tiny', usage: { input_tokens: 120000, output_tokens: 500000 } } },
    { timestamp: '2026-11-13T08:40:00Z', sessionId: 's2', requestId: 'r3', message: { id: 'm3', model: 'claude-sonnet-5-5', usage: { input_tokens: 100, output_tokens: 100000 } } },
  ]);
  writeJsonl(path.join(home, '.worthit/claude-limits.jsonl'), [
    { ts: '2026-11-13T04:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:01:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:02:00Z', session: 's3', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T08:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 50, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T12:00:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 100, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
  ]);

  // Antigravity transcript with unlisted claude-* model AND unlisted gemini-* model.
  writeJsonl(path.join(home, '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl'), [
    { created_at: '2026-11-13T10:30:00Z', model: 'claude-sonnet-6-test', input_tokens: 100, output_tokens: 200000 },
    { created_at: '2026-11-13T10:31:00Z', model: 'gemini-9-test', input_tokens: 100, output_tokens: 300000 },
  ]);

  // Seed a 7-day-old measured baseline in worthit.db to verify comparison suppression.
  const store = path.join(tmp, 'store');
  fs.mkdirSync(store, { recursive: true });
  const db = new DatabaseSync(path.join(store, 'worthit.db'));
  db.exec("CREATE TABLE plan_value(day TEXT, provider TEXT, plan TEXT, usd_per_full_week INTEGER, times_plan_price INTEGER, stretches INTEGER, proof TEXT, source_roots TEXT, PRIMARY KEY(day, provider)); INSERT INTO plan_value VALUES('2026-11-07','claude','Claude Ultra',10,1,1,'measured','[]');");
  db.close();

  const outDir = path.join(tmp, 'out'); fs.mkdirSync(outDir);
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
    cwd: outDir, env: { ...env, WORTHIT_HOME: store }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(r.status, 0, r.stderr);
  const D = JSON.parse(r.stdout);

  assert.deepEqual(D.unpriced_models_output_tokens, {
    'claude-haiku-6-tiny': 1500000,
    'claude-sonnet-6-test': 200000,
    'gemini-9-test': 300000,
  });
  assert.equal(D.tools.find(t => t.key === 'claude').unpriced_output_tokens, 1500000, 'Claude tool includes normal + lc_output unpriced tokens');
  assert.equal(D.tools.find(t => t.key === 'antigravity').unpriced_output_tokens, 500000, 'Antigravity tool includes unlisted claude-* + gemini-* tokens');
  assert.ok(Array.isArray(D.warnings) && D.warnings.some(w => w.includes('claude-haiku-6-tiny') && w.includes('claude-sonnet-6-test') && w.includes('gemini-9-test')), 'warnings discloses unpriced fallback models');

  const claudePlan = D.plans.find(p => p.key === 'claude');
  assert.equal(claudePlan.proof, 'estimate', 'unpriced model downgrades complete plan from measured to estimate');
  assert.equal(claudePlan.change_vs_last_week_pct, null, 'estimate plan suppresses week-over-week comparison');
  assert.ok(claudePlan.not_compared.includes('unpriced_model'), 'not_compared includes unpriced_model');

  const audit = fs.readFileSync(D.audit_log, 'utf8');
  assert.match(audit, /unpriced models.*claude-haiku-6-tiny/);

  const wkDir = path.join(store, 'weeks', fs.readdirSync(path.join(store, 'weeks')).filter(x => /^\d{4}-/.test(x)).sort().pop());
  const report = JSON.parse(fs.readFileSync(path.join(wkDir, 'report.json'), 'utf8'));
  assert.equal(report.project_activity.find(a => a.model === 'claude-sonnet-6-test').cost_complete, false);
  assert.equal(report.project_activity.find(a => a.model === 'claude-haiku-6-tiny').cost_complete, false);
  assert.equal(report.project_activity.find(a => a.model === 'claude-sonnet-5-5').cost_complete, true);

  // Weekly output must keep unpriced_model, label estimate (not at least), surface unpriced_models_output_tokens, and fail safe_to_post (exit 3).
  const rw = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'weekly', '--hosts', 'none', '--no-files'], {
    cwd: outDir, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store-weekly') }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(rw.status, 3, `weekly must exit 3 when plan uses unpriced fallback rates (got ${rw.status}): ${rw.stderr}`);
  const W = JSON.parse(rw.stdout);
  assert.equal(W.safe_to_post, false, 'unpriced fallback plan must not be safe_to_post');
  assert.equal(W.plans[0].proof, 'estimate');
  assert.ok(W.plans[0].not_compared.includes('unpriced_model'), 'weekly plan keeps unpriced_model in not_compared');
  assert.match(W.text, /\(estimate\)/, 'weekly allowance text labels estimate');
  assert.doesNotMatch(W.text, /\(at least\)/, 'weekly allowance text must not mislabel estimate as at least');
  assert.ok(W.reasons.some(r => /unpriced models.*claude-haiku-6-tiny/i.test(r)), 'weekly reasons discloses unpriced fallback rates');
  assert.deepEqual(W.unpriced_models_output_tokens, D.unpriced_models_output_tokens, 'weekly JSON includes unpriced_models_output_tokens');

  // 3-week regression: unpriced_model in Week 1 must NOT stick onto Week 3 when Week 2 and Week 3 are both clean measured weeks.
  const stickyHome = path.join(tmp, 'store-sticky-3w');
  const wdb = openWeekly(stickyHome);
  try {
    const mkWeek = (generatedAt, from, to, usd, proof, extraPlan = {}, unpricedMap = {}) => ({
      generated_at: generatedAt,
      week: { from, to },
      machines: 1,
      machines_missing: [],
      machines_left_out: [],
      machines_retained: [],
      machines_retired: [],
      scan_errors: [],
      unpriced_models_output_tokens: unpricedMap,
      plans: [{ plan: 'Claude Ultra', usd_per_full_week: usd, times_plan_price: Math.round(usd / 46), proof, ...extraPlan }],
    });

    // Week 1: estimate (unpriced model) -> unpriced_model in not_compared, safe_to_post: false.
    const d1 = mkWeek('2026-11-01T12:00:00.000Z', '2026-10-25', '2026-11-01', 500, 'estimate', { has_unpriced: true }, { 'claude-haiku-6-tiny': 1000 });
    const w1 = prepareWeekly(d1, weeklyBaseline(wdb, d1));
    assert.equal(w1.safe_to_post, false, 'Week 1 (estimate) must not be safe_to_post');
    assert.equal(w1.plans[0].proof, 'estimate');
    assert.ok(w1.plans[0].not_compared.includes('unpriced_model'), 'Week 1 includes unpriced_model');
    saveWeekly(wdb, w1);

    // Week 2: clean measured, compared against estimate Week 1 -> comparison skipped (unpriced_model in not_compared), safe_to_post: true, proof stays measured.
    const d2 = mkWeek('2026-11-08T12:00:00.000Z', '2026-11-01', '2026-11-08', 600, 'measured');
    const w2 = prepareWeekly(d2, weeklyBaseline(wdb, d2));
    assert.equal(w2.safe_to_post, true, 'Week 2 (clean measured vs estimate Week 1) must be safe_to_post');
    assert.equal(w2.plans[0].proof, 'measured', 'Week 2 own proof stays measured');
    assert.equal(w2.plans[0].change_vs_last_week_pct, null, 'Week 2 comparison skipped against estimate Week 1');
    assert.ok(w2.plans[0].not_compared.includes('unpriced_model'), 'Week 2 records unpriced_model because baseline Week 1 was estimate');
    assert.ok(w2.plans[0].not_compared.includes('floor'), 'Week 2 records floor because baseline Week 1 was non-measured');
    saveWeekly(wdb, w2);

    // Week 3: clean measured, compared against clean measured Week 2 -> NO sticky unpriced_model, normal WoW delta computed, safe_to_post: true.
    const d3 = mkWeek('2026-11-15T12:00:00.000Z', '2026-11-08', '2026-11-15', 660, 'measured');
    const w3 = prepareWeekly(d3, weeklyBaseline(wdb, d3));
    assert.equal(w3.safe_to_post, true, 'Week 3 (clean measured vs clean Week 2) must be safe_to_post');
    assert.equal(w3.plans[0].proof, 'measured');
    assert.equal(w3.plans[0].change_vs_last_week_pct, 10, 'Week 3 computes normal +10% WoW delta vs Week 2');
    assert.deepEqual(w3.plans[0].not_compared, [], `Week 3 must NOT carry sticky unpriced_model (got ${JSON.stringify(w3.plans[0].not_compared)})`);
  } finally {
    wdb.close();
  }

  console.log('unpriced-models: PASS');
} finally {
  isolated.cleanup();
}
