// Opus 5.6, Sonnet 5.6, GPT-6.3 Astra and Gemini Helium are priced at the list read on 2026-12-23
// (core/prices.json, _sources). A name with no official price keeps its tokens and gets no dollars.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { checkAntigravity } from './antigravity.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const { tmp, python, env, cleanup } = isolatedEnvironment();
const M = 1e6;
const claude = { provider: 'claude', input_uncached: M, cache_read: M, cache_write: 2 * M, cache_write_1h: M, output: M };
const codex = { provider: 'codex', input_uncached: M, cache_read: M, cache_write: M, output: M };
const long = { provider: 'codex', lc_input_uncached: M, lc_cache_read: M, lc_cache_write: M, lc_output: M };
const google = { provider: 'antigravity', input_uncached: M, cache_read: M, output: M };
const cases = [
  [{ ...claude, model: 'claude-opus-5-6' }, 4 + 0.2 + 5 + 8 + 20],
  [{ ...claude, model: 'claude-opus-5-6[1m]' }, 4 + 0.2 + 5 + 8 + 20],
  [{ ...claude, model: 'claude-sonnet-5-6' }, 2 + 0.1 + 2.5 + 4 + 10],
  [{ ...codex, model: 'gpt-6.3-astra' }, 8 + 0.4 + 10 + 40],
  [{ ...long, model: 'gpt-6.3-astra' }, 16 + 0.8 + 20 + 60],
  [{ ...google, model: 'gemini-helium-medium' }, 1.5 + 0.075 + 7.5],
  [{ ...codex, model: 'codex-auto-review' }, 0],
  [{ ...google, model: 'gemini-4-hydrogen-tiered-high' }, 0],
];

try {
  const r = spawnSync(python, ['-c', `
import json, sys
from collections import Counter
from pricing import price
with open(sys.argv[1]) as f: PR = json.load(f)
missing = Counter()
print(json.dumps([[price(b, PR, missing) for b in json.loads(sys.argv[2])], missing]))
`, path.join(root, 'core/prices.json'), JSON.stringify(cases.map(([b]) => b))],
  { cwd: tmp, env: { ...env, PYTHONPATH: path.join(root, 'core') }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  const [usd, missing] = JSON.parse(r.stdout);
  cases.forEach(([b, expected], i) => assert.ok(Math.abs(usd[i] - expected) < 1e-9, `${b.model}: ${usd[i]} != ${expected}`));
  assert.deepEqual(missing, { 'codex-auto-review': M, 'gemini-4-hydrogen-tiered-high': M });
} finally { cleanup(); }
checkAntigravity();
