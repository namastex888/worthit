import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

// Issue #191: a Claude record with usage but no model was skipped with its tokens. It is counted
// under model `unknown`, which has no price, so the Claude plan becomes a floor with has_unpriced.
// A `<synthetic>` record is not an API request and stays skipped.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });
const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

try {
  const reset = 1794657600;
  writeJsonl(path.join(home, '.claude/projects/p1/s1.jsonl'), [
    { timestamp: '2026-11-13T08:30:00Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 1000000 } } },
    { timestamp: '2026-11-13T08:45:00Z', sessionId: 's2', requestId: 'r4', message: { id: 'm4', model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 1000000 } } },
    { timestamp: '2026-11-13T08:35:00Z', sessionId: 's1', requestId: 'r2', message: { id: 'm2', usage: { input_tokens: 300, cache_read_input_tokens: 700, output_tokens: 500 } } },
    { timestamp: '2026-11-13T08:40:00Z', sessionId: 's2', requestId: 'r3', message: { id: 'm3', model: '<synthetic>', usage: { input_tokens: 40000, output_tokens: 90000 } } },
    // A user record (tool result) with nested usage is not a request.
    { type: 'user', timestamp: '2026-11-13T08:50:00Z', sessionId: 's4', uuid: 'u5', message: { role: 'user', content: [{ type: 'tool_result' }], usage: { output_tokens: 700 } } },
    // An empty-string model counts under unknown.
    { type: 'assistant', timestamp: '2026-11-13T08:51:00Z', sessionId: 's5', requestId: 'r6', message: { id: 'm6', role: 'assistant', model: '', usage: { input_tokens: 200, output_tokens: 40 } } },
    // Two copies of one request: the copy with a model owns it (its model, input and cache), even when it comes second.
    { type: 'assistant', timestamp: '2026-11-13T08:52:00Z', sessionId: 's6', requestId: 'r7', message: { id: 'm7', role: 'assistant', usage: { input_tokens: 7, cache_read_input_tokens: 9, output_tokens: 10 } } },
    { type: 'assistant', timestamp: '2026-11-13T08:52:00Z', sessionId: 's6', requestId: 'r7', message: { id: 'm7', role: 'assistant', model: 'claude-sonnet-5-5', usage: { input_tokens: 400, output_tokens: 20000 } } },
    // The model-less copy has the larger output: the request keeps output 900 and so does its session.
    { type: 'assistant', timestamp: '2026-11-13T08:53:00Z', sessionId: 's7', requestId: 'r8', message: { id: 'm8', role: 'assistant', usage: { input_tokens: 5, output_tokens: 900 } } },
    { type: 'assistant', timestamp: '2026-11-13T08:53:00Z', sessionId: 's7', requestId: 'r8', message: { id: 'm8', role: 'assistant', model: 'claude-sonnet-5-5', usage: { input_tokens: 50, output_tokens: 100 } } },
    // The two copies are in different sessions: the session that held only the model-less copy is gone.
    { type: 'assistant', timestamp: '2026-11-13T08:54:00Z', sessionId: 's8', requestId: 'r9', message: { id: 'm9', role: 'assistant', usage: { input_tokens: 3, output_tokens: 30 } } },
    { type: 'assistant', timestamp: '2026-11-13T08:54:00Z', sessionId: 's9', requestId: 'r9', message: { id: 'm9', role: 'assistant', model: 'claude-sonnet-5-5', usage: { input_tokens: 60, output_tokens: 60 } } },
  ]);
  // The meter of the unpriced-models fixture: two clean stretches, so the plan is measured when pricing is complete.
  writeJsonl(path.join(home, '.worthit/claude-limits.jsonl'), [
    { ts: '2026-11-13T04:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:01:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:02:00Z', session: 's3', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T08:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 50, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T12:00:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 100, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
  ]);

  const wrong = [];
  const want = (label, got, expected) => { if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(expected)}`); };

  // Layer 1: the extractor's buckets.
  const scanRun = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: tmp, env, encoding: 'utf8', timeout: 30000, maxBuffer: 16 << 20 });
  assert.equal(scanRun.status, 0, scanRun.stderr || scanRun.error?.message);
  const scan = JSON.parse(scanRun.stdout);
  const claude = scan.buckets.filter(b => b.provider === 'claude');
  const sum = (rows, key) => rows.reduce((n, b) => n + (b[key] || 0), 0);
  const fields = ['requests', 'input_uncached', 'cache_read', 'output'];
  const totals = rows => Object.fromEntries(fields.map(f => [f, sum(rows, f)]));
  want('claude totals (synthetic skipped)', totals(claude), { requests: 7, input_uncached: 3010, cache_read: 700, output: 2021500 });
  want('unknown row', totals(claude.filter(b => b.model === 'unknown')), { requests: 2, input_uncached: 500, cache_read: 700, output: 540 });
  want('user record with usage', totals(claude.filter(b => b.session === 's4')), { requests: 0, input_uncached: 0, cache_read: 0, output: 0 });
  want('empty-string model', claude.filter(b => b.session === 's5').map(b => [b.model, b.requests, b.input_uncached, b.output]), [['unknown', 1, 200, 40]]);
  want('two copies, model-less first', claude.filter(b => b.session === 's6').map(b => [b.model, b.requests, b.input_uncached, b.cache_read, b.output]), [['claude-sonnet-5-5', 1, 400, 0, 20000]]);
  const sessTokens = id => scan.sessions.filter(x => x.provider === 'claude' && x.id === id).map(x => x.tokens);
  want('model-less output 900, then a model', claude.filter(b => b.session === 's7').map(b => [b.model, b.requests, b.input_uncached, b.output]), [['claude-sonnet-5-5', 1, 50, 900]]);
  want('session s7 tokens carry output 900', sessTokens('s7'), [950]);
  want('copies in two sessions', claude.filter(b => ['s8', 's9'].includes(b.session)).map(b => [b.session, b.model, b.requests, b.input_uncached, b.output]), [['s9', 'claude-sonnet-5-5', 1, 60, 60]]);
  want('session of the moved copy', sessTokens('s8'), []);
  want('session s9 tokens', sessTokens('s9'), [120]);
  want('no empty rows', claude.filter(b => !b.requests).length, 0);
  want('models', [...new Set(claude.map(b => b.model))].sort(), ['claude-sonnet-5-5', 'unknown']);
  want('claude_messages', scan.stats.claude_messages, 7);

  // Layer 2: the run JSON.
  const outDir = path.join(tmp, 'out'); fs.mkdirSync(outDir);
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
    cwd: outDir, env, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 60000,
  });
  assert.equal(r.status, 0, r.stderr);
  const D = JSON.parse(r.stdout);
  want('tools[].sessions for Claude', D.tools.find(t => t.key === 'claude')?.sessions, 6);
  want('unpriced_models_output_tokens', D.unpriced_models_output_tokens, { unknown: 540 });
  const plan = (D.plans || []).find(p => p.key === 'claude');
  want('claude plan proof', plan?.proof, 'floor');
  want('claude plan has_unpriced', plan?.has_unpriced, true);
  want('claude plan not_compared has unpriced_model', !!plan?.not_compared?.includes('unpriced_model'), true);

  // The agent contract says it in both places: SKILL.md and worthit schema.
  const skill = fs.readFileSync(path.join(root, 'skills/worthit/SKILL.md'), 'utf8').split('\n').find(l => l.startsWith('| `plans[].has_unpriced`'));
  const schema = JSON.parse(spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'schema'], { env, encoding: 'utf8', timeout: 30000, maxBuffer: 16 << 20 }).stdout || '{}');
  const schemaRow = schema['pricing.coverage']?.fields?.['plans[].has_unpriced, compared_with.plans[].has_unpriced'] || '';
  for (const [where, text] of [['SKILL.md', skill || ''], ['schema', schemaRow]]) {
    if (!/A Claude record without a model is counted under `?unknown`?, which has no price, so a plan that was `?measured`? can turn `?floor`? after the upgrade\./.test(text)) wrong.push(`${where} plans[].has_unpriced does not explain the model-less record`);
  }
  assert.deepEqual(wrong, [], 'a Claude record without a model is counted under unknown and makes the plan a floor');
  console.log('claude-no-model-tokens: a model-less record counts under unknown, <synthetic> stays skipped, the Claude plan is a floor with has_unpriced');
} finally { isolated.cleanup(); }
