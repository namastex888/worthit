// Issue #212: `unknown` (usage whose model was not recorded) is neither open nor closed in the model mix,
// and a dollar mix never shows it as a measured `unknown 0%`.
// Synthetic week (2026-11-13): 400k output on a priced closed model, 100k on a recorded closed model named
// claude-unknown (normalizes to the sentinel's text, so it must stay apart from it), 300k with no model, 200k on an open model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';
import { cardSpec } from '../../../src/card.mjs';
import { C, blocks, strip } from '../../../src/draw.mjs';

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
  writeJsonl(path.join(home, '.claude/projects/p1/s1.jsonl'), [
    { type: 'assistant', timestamp: '2026-11-13T08:30:00Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', role: 'assistant', model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 250000 } } },
    { type: 'assistant', timestamp: '2026-11-13T08:45:00Z', sessionId: 's2', requestId: 'r2', message: { id: 'm2', role: 'assistant', model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 150000 } } },
    { type: 'assistant', timestamp: '2026-11-13T08:50:00Z', sessionId: 's2', requestId: 'r4', message: { id: 'm4', role: 'assistant', model: 'claude-unknown', usage: { input_tokens: 100, output_tokens: 100000 } } },
    // No model recorded: counted under `unknown`, which has no price.
    { type: 'assistant', timestamp: '2026-11-13T08:35:00Z', sessionId: 's1', requestId: 'r3', message: { id: 'm3', role: 'assistant', usage: { input_tokens: 300, output_tokens: 300000 } } },
  ]);
  writeJsonl(path.join(home, '.worthit/claude-limits.jsonl'), [
    { ts: '2026-11-13T04:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:01:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:02:00Z', session: 's3', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T08:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 50, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T12:00:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 100, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
  ]);
  writeAgySummaries(path.join(home, '.gemini/antigravity'));
  writeJsonl(path.join(home, '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl'), [
    { created_at: '2026-11-13T09:00:00Z', model: 'qwen-fixture-open', input_tokens: 100, output_tokens: 200000 },
  ]);

  const store = path.join(tmp, 'store-a'), out = path.join(tmp, 'out');
  fs.mkdirSync(out);
  const run = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
    cwd: out, env: { ...env, WORTHIT_HOME: store }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 60000,
  });
  assert.equal(run.status, 0, run.stderr);
  const D = JSON.parse(run.stdout);
  if (process.env.WORTHIT_FIXTURE_ARTIFACTS) fs.writeFileSync(path.join(process.env.WORTHIT_FIXTURE_ARTIFACTS, 'unknown-model-mix.json'), JSON.stringify(D));

  const wrong = [];
  const want = (label, got, expected) => { if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(expected)}`); };
  const X = D.model_mix;
  assert.ok(X, 'model_mix is built from the synthetic week');
  const n = X.weeks.length - 1, at = s => s.share_pct[n];
  const unk = X.series.find(s => s.model === 'unknown');
  assert.ok(unk, `a series row named unknown: ${X.series.map(s => s.model).join(', ')}`);

  // 1. Data: unknown is neither open nor closed; the denominator stays all output, so the three add to 100.
  want('series sonnet-5-5 share', at(X.series.find(s => s.model === 'sonnet-5-5')), 40);
  const named = X.series.find(s => s.model === 'claude-unknown');
  want('recorded claude-unknown keeps its own row', named && [at(named), named.open], [10, false]);
  want('series unknown share', at(unk), 30);
  want('series unknown open flag', unk.open, null);
  want('open share', at(X.open), 20);
  want('closed share excludes unknown', at(X.closed), 50);
  want('closed output tokens exclude unknown', X.closed.output_tokens, 500000);
  want('open + closed + unknown', +(at(X.open) + at(X.closed) + at(unk)).toFixed(1), 100);
  if (!/unknown/i.test(X.open_rule) || /everything else counts as closed/.test(X.open_rule)) wrong.push(`open_rule does not say unknown is neither: ${X.open_rule}`);

  // 2. The open card: the closed row is the closed share, and unknown has its own row that is not called closed.
  const open = cardSpec('open', D);
  want('open card hero', open.hero, '20%');
  want('open card rows', open.rows.map(r => [r.label, r.value]), [['open models', '20%'], ['closed models', '50%'], ['model not recorded', '30%']]);
  want('open card unknown note', (open.rows.find(r => /not recorded/.test(r.label)) || {}).note, 'neither open nor closed');

  // 3. The models card: unknown is labelled as not recorded, in neither the open nor the closed colour.
  const models = cardSpec('models', D), row = models.rows.find(r => r.label === 'unknown');
  if (!row) wrong.push(`models card has no unknown row: ${JSON.stringify(models.rows)}`);
  else {
    if (/closed|open/i.test(row.note)) wrong.push(`models card note for unknown: ${row.note}`);
    if (row.color === C.cl || row.color === C.cx) wrong.push(`models card colours unknown as open or closed: ${row.color}`);
  }
  want('models card closed row note', (models.rows.find(r => r.label === 'sonnet-5-5') || {}).note, 'closed');
  want('models card open row note', (models.rows.find(r => r.label === 'qwen-fixture-open') || {}).note, 'open');
  want('models card recorded claude-unknown note', (models.rows.find(r => r.label === 'claude-unknown') || {}).note, 'closed');

  // 3b. Rounded shares never decide whether unrecorded output exists: series tokens minus open and closed do.
  const mix = (o, c, u) => ({ ...D, model_mix: { weeks: ['w'], open: { share_pct: [o / 10], output_tokens: o, change_pts: null, usd_per_m_output: null, api_usd: 0 },
    closed: { share_pct: [c / 10], output_tokens: c, change_pts: null, usd_per_m_output: null, api_usd: 0 },
    series: [{ model: 'sonnet-5-5', open: false, share_pct: [c / 10], output_tokens: c, change_pts: null, tool: 'claude' }, { model: 'qwen-fixture-open', open: true, share_pct: [o / 10], output_tokens: o, change_pts: null, tool: 'google' },
      ...(u ? [{ model: 'unknown', open: null, share_pct: [u / 10], output_tokens: u, change_pts: null, tool: 'claude' }] : [])] } });
  want('open card 49.4/50.2/0.4', cardSpec('open', mix(494, 502, 4)).rows.map(r => [r.label, r.value]), [['open models', '49%'], ['closed models', '50%'], ['model not recorded', '<1%']]);
  want('open card 49.5/49.5/1', cardSpec('open', mix(495, 495, 10)).rows.map(r => [r.label, r.value]), [['open models', '50%'], ['closed models', '50%'], ['model not recorded', '1%']]);
  want('open card without unrecorded', cardSpec('open', mix(494, 506, 0)).rows.map(r => [r.label, r.value]), [['open models', '49%'], ['closed models', '51%']]);
  want('models card headline when unknown leads', cardSpec('models', mix(0, 0, 1000)).cap, 'of my output tokens had no model recorded');

  // 3c. The dashboard's OPEN vs CLOSED panel names what it leaves out, down to a week of only unrecorded output.
  const panel = x => blocks.ModelMix(x).map(strip).join('\n');
  if (!/model not recorded: 30%/.test(panel(D))) wrong.push(`dashboard panel gives no unrecorded note:\n${panel(D)}`);
  if (!/model not recorded: 100%/.test(panel(mix(0, 0, 1000)))) wrong.push(`dashboard panel for an all-unrecorded week:\n${panel(mix(0, 0, 1000))}`);
  if (/not recorded/.test(panel(mix(494, 506, 0)))) wrong.push('dashboard panel notes unrecorded output that does not exist');

  // 4. The dollar mix: an unpriced model has no dollar share and never reads as a measured 0%.
  const plan = D.plans.find(p => p.key === 'claude');
  assert.ok(plan, `a Claude plan: ${JSON.stringify(D.plans.map(p => p.key))}`);
  if (/unknown 0%/.test(plan.models)) wrong.push(`plan models string shows unknown 0%: ${plan.models}`);
  if (!/sonnet-5-5 100%/.test(plan.models)) wrong.push(`plan models string lost the priced model: ${plan.models}`);
  if (!/unpriced/.test(plan.models)) wrong.push(`plan models string gives no note for unpriced usage: ${plan.models}`);

  // 5. The share texts use the same numbers.
  for (const topic of ['open', 'models']) {
    const sr = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'share', topic, '--ai', 'no', '--no-files'], {
      cwd: out, env: { ...env, WORTHIT_HOME: store }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
    });
    assert.equal(sr.status, 0, sr.stderr);
    const text = JSON.parse(sr.stdout).text;
    if (/unknown[^,.]*closed|closed[^,.]*unknown/i.test(text)) wrong.push(`share ${topic} calls unknown closed: ${text}`);
    if (topic === 'open' && !/\b20% of output tokens/.test(text)) wrong.push(`share open text: ${text}`);
  }

  assert.deepEqual(wrong, [], wrong.join('\n'));
  console.log('unknown-model-mix: PASS');
} finally {
  isolated.cleanup();
}
