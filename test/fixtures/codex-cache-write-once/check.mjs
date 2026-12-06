import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';

// Issue #203: Codex input_tokens already holds cached_input_tokens and cache_write_input_tokens
// (Responses API usage.input_tokens_details is a breakdown of input_tokens). Uncached input is
// input_tokens - cached - cache writes, so price() charges every input token at exactly one rate.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, python, env } = isolated;
Object.assign(env, { PYTHONPATH: support });
const run = (args, input) => {
  const r = spawnSync(python, args, { cwd: tmp, env, input, encoding: 'utf8', timeout: 30000, maxBuffer: 16 << 20 });
  assert.equal(r.status, 0, r.stderr || r.error?.message || r.stdout);
  return JSON.parse(r.stdout);
};
try {
  const model = 'gpt-6.1-sol';     // prices.json: in 2, cache_read 0.1, cache_write 2.5, out 10 per million
  // First call: the layout of OpenAI's prompt-caching guide example, 12000 = 4000 read + 7000 written + 1000 ordinary.
  const first = { input_tokens: 12000, cached_input_tokens: 4000, cache_write_input_tokens: 7000, output_tokens: 2000, reasoning_output_tokens: 500, total_tokens: 14000 };
  // Second call, read as a delta of the cumulative total: 20000 = 10000 read + 6000 written + 4000 ordinary.
  const second = { input_tokens: 20000, cached_input_tokens: 10000, cache_write_input_tokens: 6000, output_tokens: 1000, reasoning_output_tokens: 0, total_tokens: 21000 };
  const total = Object.fromEntries(Object.keys(first).map(k => [k, first[k] + second[k]]));
  // One synthetic session per case: [timestamp, total_token_usage, last_token_usage] per token_count record.
  const session = (id, records) => {
    const file = path.join(env.CODEX_HOME, `sessions/2026/11/11/rollout-${id}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [
      { timestamp: '2026-11-11T12:00:00Z', type: 'session_meta', payload: { id, creator_account_id: 'synthetic-account' } },
      { timestamp: '2026-11-11T12:00:00Z', type: 'turn_context', payload: { model } },
      ...records.map(([timestamp, tot, last]) => ({ timestamp, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: tot, last_token_usage: last } } })),
    ].map(l => JSON.stringify(l)).join('\n') + '\n');
  };
  session('synthetic-cache-write', [['2026-11-11T12:00:01Z', first, first], ['2026-11-11T12:05:00Z', total, second]]);
  // Review counterexamples to the cumulative split (input, cached read, cache write; output 0, total = input).
  const u = (input_tokens, cached_input_tokens, cache_write_input_tokens) => ({ input_tokens, cached_input_tokens,
    ...(cache_write_input_tokens === undefined ? {} : { cache_write_input_tokens }), output_tokens: 0, reasoning_output_tokens: 0, total_tokens: input_tokens });
  // A: every counter grows, but the delta (10000, 10000, 20000) has less input than its two cache parts: use the valid last call.
  session('synthetic-bad-delta', [['2026-11-11T12:00:01Z', u(300000, 90000, 180000), u(300000, 90000, 180000)],
    ['2026-11-11T13:00:01Z', u(310000, 100000, 200000), u(300000, 100000, 200000)]]);
  // B: input goes backwards (a reset) and the last call itself is not a valid split: skip it and count it.
  session('synthetic-bad-last', [['2026-11-11T12:00:01Z', u(400000, 100000, 100000), u(400000, 100000, 100000)],
    ['2026-11-11T13:00:01Z', u(300000, 290000, 20000), u(300000, 290000, 20000)]]);
  // C: the cache-write key disappears from the next total; that is inconsistent, never a -7000 delta.
  session('synthetic-write-gone', [['2026-11-11T12:00:01Z', u(12000, 4000, 7000), u(12000, 4000, 7000)],
    ['2026-11-11T13:00:01Z', u(24000, 8000), u(12000, 4000)]]);

  const scan = run([path.join(root, 'core/extract_usage.py'), '21']);
  const fields = ['requests', 'input_uncached', 'cache_read', 'cache_write', 'lc_input_uncached', 'lc_cache_read', 'lc_cache_write'];
  const of = id => Object.fromEntries(fields.map(f => [f, scan.buckets.filter(b => b.session === id).reduce((n, b) => n + (b[f] || 0), 0)]));
  const cases = {
    'synthetic-bad-delta': { requests: 2, input_uncached: 0, cache_read: 0, cache_write: 0, lc_input_uncached: 30000, lc_cache_read: 190000, lc_cache_write: 380000 },
    'synthetic-bad-last': { requests: 1, input_uncached: 0, cache_read: 0, cache_write: 0, lc_input_uncached: 200000, lc_cache_read: 100000, lc_cache_write: 100000 },
    'synthetic-write-gone': { requests: 2, input_uncached: 9000, cache_read: 8000, cache_write: 7000, lc_input_uncached: 0, lc_cache_read: 0, lc_cache_write: 0 },
  };
  const wrong = Object.entries(cases).filter(([id, want]) => JSON.stringify(of(id)) !== JSON.stringify(want)).map(([id]) => `${id}: ${JSON.stringify(of(id))}`);
  const negative = scan.buckets.filter(b => Object.values(b).some(v => typeof v === 'number' && v < 0)).map(b => b.session);
  if (negative.length) wrong.push(`negative token counts in ${[...new Set(negative)].join(', ')}`);
  if (scan.stats.codex_invalid_split !== 1) wrong.push(`codex_invalid_split ${scan.stats.codex_invalid_split}, want 1`);
  assert.deepEqual(wrong, [], 'an invalid split is never bucketed');
  const codex = scan.buckets.filter(b => b.session === 'synthetic-cache-write');
  const sum = key => codex.reduce((n, b) => n + (b[key] || 0), 0);
  assert.equal(sum('requests'), 2, 'both token_count records are read');
  assert.deepEqual({ input_uncached: sum('input_uncached'), cache_read: sum('cache_read'), cache_write: sum('cache_write'), output: sum('output'), lc_input_uncached: sum('lc_input_uncached') },
    { input_uncached: 5000, cache_read: 14000, cache_write: 13000, output: 3000, lc_input_uncached: 0 },
    'uncached input excludes both cache reads and cache writes');
  assert.equal(sum('input_uncached') + sum('cache_read') + sum('cache_write'), total.input_tokens, 'every input token sits in exactly one priced field');

  const priceCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(root, 'core'))})
from pricing import price
with open(${JSON.stringify(path.join(root, 'core/prices.json'))}) as f: prices = json.load(f)
print(json.dumps(sum(price(b, prices) for b in json.load(sys.stdin))))
`;
  const usd = run(['-c', priceCode], JSON.stringify(codex));
  // (5000 * 2 + 14000 * 0.1 + 13000 * 2.5 + 3000 * 10) / 1e6. The double charge priced 18000 uncached: 0.0999.
  assert.ok(Math.abs(usd - 0.0739) < 1e-12, `each input token priced once: expected 0.0739 USD, got ${usd}`);
  console.log('codex-cache-write-once: cache writes leave uncached input, are priced once, and an invalid split is never bucketed');
} finally { isolated.cleanup(); }
