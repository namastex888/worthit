// A model without a price is named, and days saved before a model had a price can be counted again.
// Everything is synthetic: real CLI runs over made-up Codex logs in an isolated home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { installChromeStub } from '../../support/chrome-stub.mjs';
import { machineNotes } from '../../../src/draw.mjs';
import { hasPrice, laterPriced, planRecount, recordRecount, readSavedDays } from '../../../src/saved-days.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), support = path.join(root, 'test/support');
const iso = isolatedEnvironment(), { python, tmp, cleanup } = iso, store = path.join(tmp, 'store');
const env = { ...iso.env, WORTHIT_HOME: store, NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support, COLUMNS: '120' };
const cli = (...args) => { const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const quiet = ['--git', 'no', '--ai', 'no', '--hosts', 'none', '--no-files'], scan = (...more) => JSON.parse(cli('--json', ...quiet, ...more));
const file = (day, id) => path.join(env.CODEX_HOME, `sessions/${day.replaceAll('-', '/')}/rollout-${day}-${id}.jsonl`);
const codex = (day, id, model) => { const u = { input_tokens: 100000, cached_input_tokens: 0, output_tokens: 10000, reasoning_output_tokens: 0, total_tokens: 110000 }, at = `${day}T12:00:0`;
  fs.mkdirSync(path.dirname(file(day, id)), { recursive: true });
  fs.writeFileSync(file(day, id), [{ timestamp: at + '0Z', type: 'session_meta', payload: { id: day + id } }, { timestamp: at + '0Z', type: 'turn_context', payload: { model } },
    { timestamp: at + '1Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: u, last_token_usage: u } } }].map(x => JSON.stringify(x)).join('\n') + '\n'); };
const db = fn => { const d = new DatabaseSync(path.join(store, 'worthit.db')); try { return fn(d); } finally { d.close(); } };
const day = d => db(x => { const r = x.prepare("SELECT api_usd, has_unpriced FROM day_provider WHERE day = ? AND provider = 'codex'").get(d); return [r.api_usd, r.has_unpriced]; });
const AGAIN = /count again: worthit --days/, notes = D => D.warnings.filter(w => AGAIN.test(w));

try {
  // OpenAI's list, https://developers.openai.com/api/docs/pricing.md, read 2026-12-29: input, cached, 30-minute cache write, output; long context.
  const M = 1e6, short = { provider: 'codex', input_uncached: M, cache_read: M, cache_write: M, output: M }, long = { provider: 'codex', lc_input_uncached: M, lc_cache_read: M, lc_cache_write: M, lc_output: M };
  const sol = [5 + 0.5 + 6.25 + 30, 10 + 1 + 12.5 + 45], cases = [['gpt-5.6-sol', ...sol], ['gpt-5.6', ...sol], ['gpt-5.6-terra', 2 + 0.2 + 2.5 + 12, 4 + 0.4 + 5 + 18], ['gpt-5.6-luna', 0.2 + 0.02 + 0.25 + 1.2, 0.4 + 0.04 + 0.5 + 1.8]];
  const ids = ['gpt-5.6', 'gpt-6.3-astra', 'gpt-6.3-astra-2026-12-01', 'codex-auto-review', 'gpt-9-made-up'].map(m => ['codex', m]).concat(
    ['claude-opus-5-6', 'claude-opus-5-6[1m]', 'claude-haiku-4-5[1m]', 'claude-opus-5-5-20261001', 'claude-made-up'].map(m => ['claude', m]),
    ['gemini-4-neon-high', 'gemini-4-neon', 'claude-opus-5-5-high', 'gemini-4-hydrogen-tiered-high'].map(m => ['google', m]), [['alex', 'alex-1']]);
  const r = spawnSync(python, ['-c', `
import json, sys
from collections import Counter
from pricing import price
PR = json.load(open(sys.argv[1])); cases, ids = json.loads(sys.argv[2])
def known(p, m):
    missing = Counter(); price({'provider': 'antigravity' if p == 'google' else p, 'model': m, 'output': 1}, PR, missing); return not missing
print(json.dumps([[price(b, PR) for b in cases], [known(p, m) for p, m in ids]]))`, path.join(root, 'core/prices.json'),
    JSON.stringify([cases.flatMap(([model]) => [{ ...short, model }, { ...long, model }]), ids])], { cwd: tmp, env: { ...iso.env, PYTHONPATH: path.join(root, 'core') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); const [usd, known] = JSON.parse(r.stdout);
  cases.forEach(([model, a, b], i) => { assert.ok(Math.abs(usd[2 * i] - a) < 1e-9, `${model}: ${usd[2 * i]}`); assert.ok(Math.abs(usd[2 * i + 1] - b) < 1e-9, `${model}, long: ${usd[2 * i + 1]}`); });
  ids.forEach(([p, m], i) => assert.equal(hasPrice(p, m), known[i], `${p} ${m}: the same answer as core/pricing.py`));

  codex('2026-10-20', 'a', 'gpt-6.3-astra'); codex('2026-10-20', 'b', 'gpt-6.1-sol'); codex('2026-10-21', 'a', 'gpt-6.3-astra'); codex('2026-11-03', 'a', 'gpt-6.3-astra'); codex('2026-11-11', 'a', 'gpt-9-made-up');
  scan('--days', '40');
  // As the store looks when those days were saved before gpt-6.3-astra had a price.
  db(d => d.exec("UPDATE day_model SET api_usd = 0, has_unpriced = 1 WHERE model = 'gpt-6.3-astra'; UPDATE day_provider SET api_usd = CASE WHEN day = '2026-10-20' THEN 0.3 ELSE 0 END, has_unpriced = 1 WHERE day < '2026-11-05'"));

  // The usual run: the day inside its window is counted again, the older ones stay "at least" and the report says what to do.
  let D = scan();
  assert.deepEqual(day('2026-11-03'), [1.2, 0], 'inside the window: counted again'); assert.deepEqual([day('2026-10-20'), day('2026-10-21')], [[0.3, 1], [0, 1]], 'outside the window: untouched, at least');
  assert.equal(notes(D).length, 1); assert.match(notes(D)[0], /^Codex, 2 days between 2026-10-20 and 2026-10-21 \(UTC\): at least, gpt-6\.3-astra had no price then and has one now\. If the logs are still there, count again: worthit --days 27$/);
  // A model nobody has a price for is named on the dashboard, with its tokens.
  assert.ok(machineNotes(D).includes('no price known for gpt-9-made-up (10K out): not in the dollars'), machineNotes(D).join('\n'));
  const shown = cli(...quiet).replace(/\x1b\[[0-9;]*m/g, ''); assert.match(shown, /no price known for gpt-9-made-up/); assert.match(shown, /count again/);

  // One of the two old logs is gone. The advice, followed: what is there is counted again, the rest stays "at least", and the advice ends.
  fs.rmSync(file('2026-10-21', 'a')); fs.rmSync(path.join(store, 'run-keep'), { recursive: true });
  D = scan('--days', '27');
  assert.deepEqual(day('2026-10-20'), [1.5, 0], 'the log is there: counted again'); assert.deepEqual(day('2026-10-21'), [0, 1], 'the log is gone: still at least');
  assert.deepEqual(notes(D), []); assert.equal(D.months.find(m => m.month === '2026-10').has_unpriced, 1);
  assert.deepEqual(notes(scan()), [], 'the advice does not come back');
  // The day at the very edge of the window is not read whole: it is named too, and the look back it names is enough.
  codex('2026-10-24', 'a', 'gpt-6.3-astra'); scan('--days', '40'); db(d => d.exec("UPDATE day_model SET api_usd = 0, has_unpriced = 1 WHERE day = '2026-10-24'; UPDATE day_provider SET api_usd = 0, has_unpriced = 1 WHERE day = '2026-10-24'"));
  const edge = notes(scan()); assert.equal(edge.length, 1); assert.match(edge[0], /on 2026-10-24 \(UTC\)/);
  assert.deepEqual(notes(scan('--days', edge[0].match(/--days (\d+)$/)[1])), []); assert.deepEqual(day('2026-10-24'), [1.2, 0]);
  // After `worthit days restore` nothing is recounted, so nothing is advised; allowed again, it is counted again.
  cli('days', 'restore'); assert.deepEqual(notes(scan()), []); cli('days', 'recount'); scan('--days', '40'); assert.deepEqual(day('2026-10-24'), [1.2, 0], 'no advice ever blocks a recount');

  // The rules themselves, row by row.
  const old = { day: '2026-10-20', model: 'gpt-6.3-astra', provider: 'codex', output_tokens: 10, api_usd: 0, has_unpriced: 1, rules_version: 2 }, key = '2026-10-20|gpt-6.3-astra|codex';
  const plan = (row, now, sure, done = {}) => { const saved = { day_provider: [], day_model: [row], recount: 'on', done: { rows: { day_provider: [], day_model: [] }, kept: { day_provider: [], day_model: [] }, looked: [], days: [], ...done } };
    const p = planRecount(saved, { day_provider: new Map(), day_model: new Map(now ? [[key, { ...row, api_usd: 1, has_unpriced: 0, ...now }]] : []) }, { day_provider: new Map(), day_model: new Map([[key, row.rules_version ? {} : { 208: { api_usd: 0, output_tokens: 5, requests: 0 } }]]) }, () => sure, () => true);
    return { good: p.replaced.day_model.size, kept: p.kept.day_model, looked: recordRecount(saved.done, p, 0).looked, saved }; };
  assert.deepEqual((({ good, kept, looked }) => [good, kept, looked])(plan(old, {}, 'alone')), [1, [], []], 'counted again');
  assert.deepEqual((({ good, kept, looked }) => [good, kept, looked])(plan({ ...old, rules_version: null, api_usd: 1 }, { output_tokens: 5 }, 'compared')), [1, [], []], 'a counting fix took tokens out: counted again, and nothing is held against it');
  assert.deepEqual((({ good, kept, looked }) => [good, kept, looked])(plan({ ...old, output_tokens: 0 }, null, false)), [0, [], [key]], 'input only, log gone: the advice ends');
  assert.deepEqual((({ good, kept, looked }) => [good, kept, looked])(plan(old, {}, false)), [0, [], [key]], 'not provable: the advice ends, a later recount stays possible');
  assert.deepEqual(plan(old, { output_tokens: 30 }, 'alone').kept, [key], 'a row that only grew is no proof on the next run');
  const asked = looked => laterPriced({ ...plan(old, {}, false).saved, done: { looked } }, () => Date.parse('2026-10-20T00:00:00Z'), () => true, Date.parse('2026-11-14T12:00:00Z')).length;
  assert.deepEqual([asked([]), asked([key])], [1, 0]);
  assert.deepEqual(readSavedDays(store).done.looked.filter(k => k.startsWith('2026-10-24')), []);
  // Two long names: the top of the picture wraps them instead of cutting them off at its edge.
  codex('2026-11-12', 'x', 'gpt-9-made-up-long-context-preview'); codex('2026-11-12', 'y', 'another-made-up-model-with-a-long-name');
  Object.assign(env, { WORTHIT_TEST_CHROME: installChromeStub(iso.bin), FIXTURE_CHROME_TRACE: path.join(tmp, 'chrome.jsonl'), FIXTURE_CHROME_MODE: 'exit0' }); cli(...quiet.filter(x => x !== '--no-files'));
  const top = JSON.parse(fs.readFileSync(env.FIXTURE_CHROME_TRACE, 'utf8').trim().split('\n').at(-1)).source.replace(/<[^>]+>/g, '').split('TOKENS OUT')[0];
  assert.match(top, /another-made-up-model-with-a-long-name/); assert.ok(top.split('\n').filter(l => l.length > 98 && !l.includes('really worth')).join('\n') === '', top.split('\n').map(l => l.length + ' ' + l).join('\n'));
  console.log('price-added-later: PASS');
} finally { cleanup(); }
