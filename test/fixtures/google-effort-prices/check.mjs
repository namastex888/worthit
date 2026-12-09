// #179 regression: Gemini 4 Neon has a list price, and Google ids with an effort suffix
// (gemini-4-neon-high, gemini-4-hydrogen-high) are priced at their base model's rate.
// #106: Gemini 4 Hydrogen is priced from Google's page, not at the pinned Gemini 4 row.
// #242: Gemini 3.8 Flash is priced at Google's introductory Standard list, not at the pinned Gemini 4 row.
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
  writeAgySummaries(path.join(home, '.gemini/antigravity'));
  writeJsonl(path.join(home, '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl'), [
    { created_at: ts, model: 'gemini-4-neon-high', input_tokens: 200000, cache_read_tokens: 1000000, output_tokens: 100000 },
    { created_at: ts, model: 'gemini-4-hydrogen-high', input_tokens: 100000, cache_read_tokens: 2000000, output_tokens: 300000 },
    { created_at: ts, model: 'gemini-4-neon', input_tokens: 0, output_tokens: 100000 },
    { created_at: ts, model: 'gemini-3.8-flash-low', input_tokens: 200000, cache_read_tokens: 2000000, output_tokens: 200000 },
    // Controls: an unknown base and a suffix that is not an effort level stay unpriced.
    { created_at: ts, model: 'gemini-9-test-high', input_tokens: 0, output_tokens: 50000 },
    { created_at: ts, model: 'gemini-4-neon-turbo', input_tokens: 0, output_tokens: 70000 },
  ]);
  // A step without a model falls back to the settings label, which maps to gemini-4-neon.
  fs.writeFileSync(path.join(home, '.gemini/antigravity/settings.json'), JSON.stringify({ model: 'Gemini 4 Neon (High)' }));
  writeJsonl(path.join(home, '.gemini/antigravity/brain/conv-2/.system_generated/logs/transcript.jsonl'), [
    { created_at: ts, input_tokens: 0, output_tokens: 200000 },
  ]);

  const D = cli(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none']);
  assert.deepEqual(D.unpriced_models_output_tokens, { 'gemini-9-test-high': 50000, 'gemini-4-neon-turbo': 70000 },
    'only the controls are unpriced models excluded from API dollars');
  const warning = D.warnings.find(w => w.includes('unpriced models excluded from API dollars')) || '';
  assert.ok(!/gemini-4-(neon|hydrogen)-high/.test(warning), `effort-suffixed ids are priced: ${warning}`);
  assert.equal(D.tools.find(t => t.key === 'antigravity').unpriced_output_tokens, 120000);

  const rows = cli(['sql', "SELECT model, output_tokens, api_usd, has_unpriced FROM day_model WHERE day='2026-11-13' AND provider='google'"]);
  const row = model => rows.find(r => r.model === model) || assert.fail(`no day_model row for ${model}: ${JSON.stringify(rows)}`);
  // USD per 1M tokens: Neon 3 in / 0.15 cached / 15 out; Hydrogen 1.5 / 0.075 / 7.5 from Google's page;
  // Flash 0.75 / 0.075 / 3.75, Google's introductory list through 31 Dec 2026.
  const priced = {
    'gemini-4-neon-high': 0.2 * 3 + 1 * 0.15 + 0.1 * 15,
    'gemini-4-hydrogen-high': 0.1 * 1.5 + 2 * 0.075 + 0.3 * 7.5,
    'gemini-4-neon': 0.3 * 15,               // the plain row plus the settings-label row
    'gemini-3.8-flash-low': 0.2 * 0.75 + 2 * 0.075 + 0.2 * 3.75,
  };
  for (const [model, usd] of Object.entries(priced)) {
    close(row(model).api_usd, usd, model);
    assert.equal(row(model).has_unpriced, 0, `${model} has a price`);
  }
  assert.equal(row('gemini-4-neon').output_tokens, 300000);
  for (const model of ['gemini-9-test-high', 'gemini-4-neon-turbo']) {
    assert.deepEqual([row(model).api_usd, row(model).has_unpriced], [0, 1], `${model} stays unpriced`);
  }

  // A separately listed variant wins over its base model's price.
  const py = spawnSync(python, ['-c', `
import json, sys
from pricing import price
PR = {'google': {'gemini-4-neon': {'in': 3, 'cache_read': 0.15, 'out': 15}, 'gemini-4-neon-high': {'in': 1, 'cache_read': 1, 'out': 1}}, 'claude': {}}
b = {'provider': 'antigravity', 'model': 'gemini-4-neon-high', 'input_uncached': 0, 'cache_read': 0, 'output': 1000000}
print(json.dumps([price(b, PR), price({**b, 'model': 'gemini-4-neon-xhigh'}, PR)]))
`], { cwd: tmp, env: { ...env, PYTHONPATH: path.join(root, 'core') }, encoding: 'utf8', timeout: 30000 });
  assert.equal(py.status, 0, py.stderr);
  assert.deepEqual(JSON.parse(py.stdout), [1, 15], 'listed variant first, then the base model');
  console.log('google-effort-prices: Neon and effort-suffixed Google ids are priced');
} finally {
  isolated.cleanup();
}
