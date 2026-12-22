// #154: a waste row says 100% or "hit the cap" only when the plan's own meter proves it, on every surface.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { blocks, strip } from '../../../src/draw.mjs';
import { cardHtml, cardSpec } from '../../../src/card.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const errors = [], check = (label, fn) => { try { fn(); console.log(label + ': PASS'); } catch (e) { errors.push(label); console.error(`${label}: FAIL\n${e.message}`); } };
const jsonl = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
const CAP = /hit the cap|100%|every weekly limit|badge earned|No account week closed/;

// One synthetic store per case, through the real scanner, core and CLI. A stretch: login, day, last meter reading.
function run(stretches) {
  const { tmp, home, env, cleanup } = isolatedEnvironment();
  try {
    env.NODE_OPTIONS = `--import=${path.join(root, 'test/support/clock.mjs')}`; env.PYTHONPATH = path.join(root, 'test/support');
    const readings = [];
    for (const { login, day, to } of stretches) {
      const at = time => `2026-11-${day}T${time}:00Z`, id = s => `${login}-${s}`, reset = Date.parse(at('12:00')) / 1000;
      jsonl(path.join(home, `.claude/projects/sample/${id('a')}.jsonl`), [{ timestamp: at('05:30'), sessionId: id('a'), requestId: 'r-' + login,
        message: { id: 'm-' + login, model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 500000 } } }]);
      for (const [time, s, pct] of [['00:00', 'a', 0], ['00:01', 'b', 0], ['00:02', 'c', 0], ['05:00', 'a', to / 2], ['10:00', 'b', to]])
        readings.push({ ts: at(time), session: id(s), account: login, model: 'claude-sonnet-5-5', seven_day: { used_percentage: pct, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } });
    }
    jsonl(path.join(home, '.worthit/claude-limits.jsonl'), readings);
    const cli = (...args) => { const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env: { ...env, COLUMNS: '120', LINES: '40' }, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 });
      assert.equal(r.status, 0, r.stderr || String(r.error)); return r.stdout; };
    const D = JSON.parse(cli('--json', '--git', 'no', '--hosts', 'none'));
    const dashboard = strip(cli('--git', 'no', '--ai', 'no', '--hosts', 'none')), post = JSON.parse(cli('share', 'waste', '--ai', 'no', '--no-files')).text;
    const file = fs.readdirSync(tmp).find(f => /-worthit\.md$/.test(f)), md = fs.readFileSync(path.join(tmp, file), 'utf8').split('## Subscription waste')[1].split('\n## ')[0];
    return { D, post, md, table: dashboard.slice(dashboard.indexOf('SUBSCRIPTION WASTE')).split('╰')[0], you: strip(blocks.LevelCard(D).join('\n')), card: JSON.stringify(cardSpec('waste', D)) };
  } finally { cleanup(); }
}
const unproven = (label, r, name) => {
  check(label + ' / JSON has no Claude row', () => assert.deepEqual(r.D.waste, []));
  for (const surface of ['table', 'md', 'card', 'post', 'you']) check(`${label} / ${surface} claims no cap`, () => assert.doesNotMatch(r[surface], CAP));
  for (const surface of ['table', 'md', 'card']) check(`${label} / ${surface} names the plan`, () => { assert.ok(r[surface].includes(name), r[surface]); assert.match(r[surface], /not measured/); });
  check(label + ' / post says not measured', () => { assert.match(r.post, /not measured/); assert.doesNotMatch(r.post, /\$0/); });
};

// 1. The meter stays at 60% for the whole week.
unproven('below the cap', run([{ login: 'login-a', day: 13, to: 60 }]), 'Claude Code');
// 2. One window ran to the cap, another closed at 60%: the plan has a value, but not a 100% share.
const mixed = run([{ login: 'login-a', day: 12, to: 100 }, { login: 'login-b', day: 13, to: 60 }]);
check('one of two windows capped / plan value kept', () => assert.equal(mixed.D.plans[0]?.meter_to, 100));
unproven('one of two windows capped', mixed, 'Claude Ultra');
// 3. A last reading of 99% is not a reading at the cap.
unproven('stopped at 99%', run([{ login: 'login-a', day: 13, to: 99 }]), 'Claude Ultra');
// 4. Every window was read at 100%: the row stays.
const capped = run([{ login: 'login-a', day: 13, to: 100 }]);
check('capped / row stays', () => assert.deepEqual(capped.D.waste.map(x => [x.account, x.used_pct, x.unused_usd, x.why]), [['Claude Ultra', 100, 0, 'hit the cap']]));
for (const surface of ['table', 'md', 'card']) check(`capped / ${surface}`, () => { assert.match(capped[surface], /hit the cap/); assert.doesNotMatch(capped[surface], /not measured/); });

// 5. A Google quota error gives the plan a value, never a used share.
const { tmp, env, cleanup } = isolatedEnvironment();
try {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import fs from 'node:fs'; import { buildData } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/collect.mjs')).href)};
const w = { usd_per_full_week: 20, meter_start_pct: 0, meter_end_pct: 100, hours: 1, measured: { api_usd: 20, output_tokens: 1000, cached_input_tokens: 10, model_mix_by_usd: {} } };
console.log(JSON.stringify(buildData({ prices: JSON.parse(fs.readFileSync('core/prices.json')), this_week: { google: w } }, null, { days: 21 }, { counts: {}, hosts: [] })));`],
  { cwd: root, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const D = JSON.parse(r.stdout), table = strip(blocks.WasteTable(D).join('\n'));
  check('google / plan without a waste row', () => { assert.equal(D.plans[0].key, 'google'); assert.deepEqual(D.waste, []); });
  check('google / table names it', () => { assert.match(table, /Google AI Ultra .*not measured/); assert.doesNotMatch(table, CAP); });
} finally { cleanup(); }
// 6. On a card that mixes rows with and without a value, a row without one draws an empty track, never a small bar.
const row = (label, pct, value) => ({ label, pct, color: '#ffffff', value, note: '' });
const html = cardHtml({ ...cardSpec('waste', capped.D), rows: [row('no value', null, 'n/a'), row('zero', 0, '0%'), row('half', 0.5, '50%')] });
check('card / a row without a value has no bar', () => assert.deepEqual([...html.matchAll(/<span class="track">(?:<span class="fill" style="width:([\d.]+)%)?/g)].map(x => x[1] ?? null), [null, '1.5', '50.0']));
console.log(`waste-measured: ${errors.length} failed`);
process.exitCode = errors.length ? 1 : 0;
