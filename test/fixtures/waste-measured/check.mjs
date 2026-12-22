// #154: a waste row says 100% or "hit the cap" only when the plan's own meter proves it, on every surface.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { blocks, strip } from '../../../src/draw.mjs';
import { cardHtml, cardSpec } from '../../../src/card.mjs';
import { demoData } from '../../../src/demo.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const errors = [], check = (label, fn) => { try { fn(); console.log(label + ': PASS'); } catch (e) { errors.push(label); console.error(`${label}: FAIL\n${e.message}`); } };
const jsonl = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
const CAP = /hit the cap|100%|every weekly limit|badge earned|No account week closed/;

// The rows of a card as `worthit share <topic>` prints them on a terminal, without its headline line: the CLI draws it only on a real TTY.
const terminal = (python, options, topic, ...args) => {
  const r = spawnSync(python, ['-c', 'import pty, sys; sys.exit(pty.spawn(sys.argv[1:]))', process.execPath, path.join(root, 'bin/worthit.mjs'), 'share', topic, '--ai', 'no', '--no-files', ...args],
    { ...options, input: 'n\n', encoding: 'utf8', timeout: 60000 });
  const lines = strip(r.stdout).replaceAll('\r', '').split('Suggested post')[0].split('\n');
  return lines.slice(lines.findIndex(l => /^ (\$|\d+%)/.test(l)) + 1).filter(l => l.trim() && !l.startsWith(' ! '));
};
const fits = (label, lines, why) => check(label, () => { assert.ok(lines.length, 'no card row'); assert.ok(lines.every(l => l.length <= 80), lines.join('\n')); assert.ok(lines.map(l => l.slice(60).trim()).join(' ').includes(why), lines.join('\n')); });

// One synthetic store per case, through the real scanner, core and CLI. The clock stands at 14 Nov 12:00.
// A stretch: login, day, first and last meter reading, day its weekly window resets (its own by default), machine.
async function run(stretches, { hosts = 'none', offline = '' } = {}, name = '') {
  const { tmp, home, bin, python, env, cleanup } = isolatedEnvironment();
  try {
    Object.assign(env, { FIXTURE_MACHINE: 'box-a', FIXTURE_TMP: tmp, FIXTURE_PYTHON: python, FIXTURE_TRACE: path.join(tmp, 'commands.jsonl'), FIXTURE_OFFLINE_ALIASES: offline });
    if (hosts !== 'none') {
      fs.mkdirSync(path.join(home, '.ssh')); fs.writeFileSync(path.join(home, '.ssh/config'), 'Host box-b\n  HostName box-b.invalid\n');
      fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(root, 'test/support/commands.mjs')}' ssh "$@"\n`, { mode: 0o755 });
    }
    env.NODE_OPTIONS = `--import=${path.join(root, 'test/support/clock.mjs')}`; env.PYTHONPATH = path.join(root, 'test/support');
    const readings = {};
    for (const { login, day, from = 0, to, resetDay = day, machine = 'box-a' } of stretches) {
      const at = time => `2026-11-${day}T${time}:00Z`, id = s => `${login}-${day}-${s}`, reset = Date.parse(`2026-11-${resetDay}T12:00:00Z`) / 1000;
      const machineHome = machine === 'box-a' ? home : path.join(tmp, machine);
      jsonl(path.join(machineHome, `.claude/projects/sample/${id('a')}.jsonl`), [{ timestamp: at('05:30'), sessionId: id('a'), requestId: 'r-' + id('a'),
        message: { id: 'm-' + id('a'), model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 500000 } } }]);
      for (const [time, s, pct] of [['00:00', 'a', from], ['00:01', 'b', from], ['00:02', 'c', from], ['05:00', 'a', (from + to) / 2], ['10:00', 'b', to]])
        (readings[machineHome] ||= []).push({ ts: at(time), session: id(s), account: login, model: 'claude-sonnet-5-5', seven_day: { used_percentage: pct, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } });
    }
    for (const [dir, rows] of Object.entries(readings)) jsonl(path.join(dir, '.worthit/claude-limits.jsonl'), rows);
    const cli = async (...args) => (await promisify(execFile)(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env: { ...env, COLUMNS: '120', LINES: '40' }, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 })).stdout;
    const D = JSON.parse(await cli('--json', '--git', 'no', '--hosts', hosts));
    const dashboard = strip(await cli('--git', 'no', '--ai', 'no', '--hosts', hosts)), post = JSON.parse(await cli('share', 'waste', '--ai', 'no', '--no-files')).text;
    const file = fs.readdirSync(tmp).find(f => /-worthit\.md$/.test(f)), md = fs.readFileSync(path.join(tmp, file), 'utf8').split('## Subscription waste')[1].split('\n## ')[0];
    return { D, post, md, table: dashboard.slice(dashboard.indexOf('SUBSCRIPTION WASTE')).split('╰')[0], you: strip(blocks.LevelCard(D).join('\n')), card: JSON.stringify(cardSpec('waste', D)), rows: name === 'reopened' ? terminal(python, { cwd: tmp, env }, 'waste') : [] };
  } finally { cleanup(); }
}
const unproven = (label, r, name) => {
  check(label + ' / JSON has no Claude row', () => assert.deepEqual(r.D.waste, []));
  for (const surface of ['table', 'md', 'card', 'post', 'you']) check(`${label} / ${surface} claims no cap`, () => assert.doesNotMatch(r[surface], CAP));
  for (const surface of ['table', 'md', 'card']) check(`${label} / ${surface} names the plan`, () => { assert.ok(r[surface].includes(name), r[surface]); assert.match(r[surface], /not measured/); });
  check(label + ' / post says not measured', () => { assert.match(r.post, /not measured/); assert.doesNotMatch(r.post, /\$0/); });
};

// The cases share nothing, so three run at a time.
const cases = {
  below: [[{ login: 'login-a', day: 13, to: 60 }]],
  mixed: [[{ login: 'login-a', day: 12, to: 100 }, { login: 'login-b', day: 13, to: 60 }]],
  almost: [[{ login: 'login-a', day: 13, to: 99 }]],
  capped: [[{ login: 'login-a', day: 13, to: 100 }]],
  reopened: [[{ login: 'login-a', day: 12, to: 100, resetDay: 13 }, { login: 'login-a', day: 14, to: 35, resetDay: 20 }]],
  openCap: [[{ login: 'login-a', day: 14, to: 100, resetDay: 20 }]],
  both: [[{ login: 'login-a', day: 11, to: 40, resetDay: 13 }, { login: 'login-a', day: 12, from: 40, to: 100, resetDay: 13, machine: 'box-b' }], { hosts: 'box-b' }],
  shared: [[{ login: 'login-a', day: 11, to: 100, resetDay: 13 }, { login: 'login-b', day: 12, to: 40, resetDay: 13 }]],
  missing: [[{ login: 'login-a', day: 13, to: 100 }], { hosts: 'box-b', offline: 'box-b' }],
};
const done = {}, waiting = Object.keys(cases);
await Promise.all([1, 2, 3].map(async () => { for (let name; (name = waiting.shift());) done[name] = await run(cases[name][0], cases[name][1], name); }));
const { below, mixed, almost, capped, reopened, openCap, both, shared, missing } = done;

// 1. The meter stays at 60% for the whole week.
unproven('below the cap', below, 'Claude Code');
check('no plan value / card footer claims nothing', () => { assert.deepEqual(below.D.plans, []); assert.equal(cardSpec('waste', below.D).foot, ''); });
// 2. One window ran to the cap, another closed at 60%: the plan has a value, but not a 100% share.
check('one of two windows capped / plan value kept', () => assert.equal(mixed.D.plans[0]?.meter_to, 100));
unproven('one of two windows capped', mixed, 'Claude Ultra');
// 3. A last reading of 99% is not a reading at the cap.
unproven('stopped at 99%', almost, 'Claude Ultra');
// 4. Every window was read at 100%: the row stays.
check('capped / row stays', () => assert.deepEqual(capped.D.waste.map(x => [x.account, x.used_pct, x.unused_usd, x.why]), [['Claude Ultra', 100, 0, 'hit the cap']]));
for (const surface of ['table', 'md', 'card']) check(`capped / ${surface}`, () => { assert.match(capped[surface], /hit the cap/); assert.doesNotMatch(capped[surface], /not measured/); });
const rowOf = r => r.D.waste.map(x => [x.account, x.used_pct, !!x.open, x.why]);
const oneCap = [['Claude Ultra', 100, false, 'hit the cap']];
// 4a. The capped week closed and the next one is running: the cap stays proven, but not every limit is spent.
check('new week open / row stays and says so', () => assert.deepEqual(rowOf(reopened), [['Claude Ultra', 100, true, 'hit the cap, new week open']]));
for (const surface of ['table', 'md', 'card']) check(`new week open / ${surface}`, () => assert.match(reopened[surface], /hit the cap, new week open/));
for (const surface of ['table', 'md', 'card', 'post', 'you']) check(`new week open / ${surface} does not say every limit was spent`, () => assert.doesNotMatch(reopened[surface], /every weekly limit|badge earned/));
check('new week open / card and badge name the open week', () => { assert.match(reopened.card, /a week is still open/); assert.match(reopened.you, /still open/); });
check('new week open / post names the open week', () => assert.match(reopened.post, /\$0\.\. a week is still open\./));
fits('new week open / terminal card says so in 80 columns', reopened.rows, 'hit the cap, new week open');
// 4b. An open window read at the cap is spent.
check('open window at the cap / row stays', () => assert.deepEqual(rowOf(openCap), oneCap));
// 4c. One account reached the cap on two machines, one after the other: two stretches, one rising line.
check('one window on two machines / both answered', () => assert.deepEqual([both.D.machines, both.D.machines_missing], [2, []]));
check('one window on two machines / row stays', () => assert.deepEqual(rowOf(both), oneCap));
// 4d. Two lines share one reset time and the later one ends low: they are two accounts, so the window proves nothing.
unproven('two lines with one reset', shared, 'Claude Ultra');
// 4e. A selected machine gave no answer: the plan is a floor, and a floor cannot claim a cap.
check('machine missing / plan is a floor', () => assert.deepEqual([missing.D.machines_missing.length, missing.D.plans[0]?.proof], [1, 'floor']));
unproven('machine missing', missing, 'Claude Ultra');

// 5. A Google quota error gives the plan a value, never a used share.
const { tmp, python, env, cleanup } = isolatedEnvironment();
try {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import fs from 'node:fs'; import { buildData } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/collect.mjs')).href)};
const w = { usd_per_full_week: 20, meter_start_pct: 0, meter_end_pct: 100, hours: 1, measured: { api_usd: 20, output_tokens: 1000, cached_input_tokens: 10, model_mix_by_usd: {} } };
console.log(JSON.stringify(buildData({ prices: JSON.parse(fs.readFileSync('core/prices.json')), this_week: { google: w } }, null, { days: 21 }, { counts: {}, hosts: [] })));`],
  { cwd: root, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const D = JSON.parse(r.stdout), table = strip(blocks.WasteTable(D).join('\n'));
  check('google / plan without a waste row', () => { assert.equal(D.plans[0].key, 'google'); assert.deepEqual(D.waste, []); });
  // 5a. A row with no unused dollars says its own reason: 78% used with money still open is not a cap (#151).
  const demo = demoData();
  check('demo / card rows say what the JSON rows say', () => { assert.ok(demo.waste.some(x => x.at_risk_usd && !x.unused_usd)); assert.deepEqual(cardSpec('waste', demo).rows.slice(0, demo.waste.length).map(x => x.note), demo.waste.map(x => x.why)); });
  fits('demo / terminal card says so in 80 columns', terminal(python, { cwd: tmp, env }, 'waste', '--demo'), '$68 left (1 open)');
  // 5b. A saved run, drawn as label|note per terminal line: a row without a why has no note, and a long label or word leaves no empty note line.
  const saved = (topic, data) => { fs.mkdirSync(env.WORTHIT_HOME, { recursive: true }); fs.writeFileSync(path.join(env.WORTHIT_HOME, 'last.json'), JSON.stringify(data));
    return terminal(python, { cwd: tmp, env }, topic).map(l => l.replace(/ *█+ +\d+%(?: used)? */, '|').trim()); };
  const word = 'x'.repeat(25), wasteRow = (account, why) => ({ account, limit_usd: 310, used_pct: 78, unused_usd: 0, why });
  const odd = { ...demo, waste: [wasteRow('Claude Ultra'), wasteRow('ChatGPT Pro 200', null), wasteRow('Google AI Ultra', word)] }, oddLines = saved('waste', odd);
  check('row without a why / image card prints no note', () => assert.deepEqual([...cardHtml(cardSpec('waste', odd)).matchAll(/<span class="note">([^<]*)</g)].map(x => x[1]), ['', '', word]));
  check('row without a why / terminal card prints no note', () => assert.deepEqual(oddLines.slice(0, 2), ['Claude Ultra|', 'ChatGPT Pro 200|']));
  check('unbroken long note / stays on its row', () => assert.deepEqual(oddLines.slice(2), ['Google AI Ultra|' + word]));
  const [name41, name48] = [41, 48].map(n => 'example-model-'.padEnd(n, 'x')), series = [[name41, false, 60], [name48, null, 40]].map(([model, open, pct]) => ({ model, open, share_pct: demo.model_mix.weeks.map(() => pct) }));
  const modelLines = saved('models', { ...demo, model_mix: { ...demo.model_mix, series } });
  for (const [name, note] of [[name41, 'closed'], [name48, 'model not recorded']]) check(`model name of ${name.length} characters / note stays on its row`, () => assert.ok(modelLines.includes(`${name}|${note}`), modelLines.join('\n')));
  check('long model names / one line per row', () => assert.equal(modelLines.length, 2, modelLines.join('\n')));
  check('google / table names it', () => { assert.match(table, /Google AI Ultra .*not measured/); assert.doesNotMatch(table, CAP); });
} finally { cleanup(); }
// 6. On a card that mixes rows with and without a value, a row without one draws an empty track, never a small bar.
const row = (label, pct, value) => ({ label, pct, color: '#ffffff', value, note: '' });
const html = cardHtml({ ...cardSpec('waste', capped.D), rows: [row('no value', null, 'n/a'), row('zero', 0, '0%'), row('half', 0.5, '50%')] });
check('card / a row without a value has no bar', () => assert.deepEqual([...html.matchAll(/<span class="track">(?:<span class="fill" style="width:([\d.]+)%)?/g)].map(x => x[1] ?? null), [null, '1.5', '50.0']));
console.log(`waste-measured: ${errors.length} failed`);
process.exitCode = errors.length ? 1 : 0;
