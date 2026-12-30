// What a person reads outside the live dashboard: the saved .md, the projects table, the share card and its warnings.
// #85 card bars, #113 plan warnings, #134 projects table, #124 --demo, #141 the .md hour grid, #241 unpriced models, #245 week labels.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { cardHtml, cardSpec } from '../../../src/card.mjs';
import { demoData } from '../../../src/demo.mjs';
import { blocks, strip } from '../../../src/draw.mjs';
import { buildProjects, projectsText } from '../../../src/projects.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), support = path.join(root, 'test/support');
const iso = isolatedEnvironment(), { tmp, env } = iso;
Object.assign(env, { WORTHIT_HOME: path.join(tmp, 'store'), NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support, WORTHIT_TEST_CHROME: path.join(tmp, 'no-chrome') });
const cli = (args, cwd = tmp) => { const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd, env, input: '', encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 }); assert.equal(r.status, 0, r.stderr || r.stdout); return r.stdout; };
const failures = [], check = (name, f) => { try { f(); console.log(`plain-surfaces: ${name} PASS`); } catch (e) { failures.push(`${name}: ${e.message}`); } };
const grid = dir => { fs.mkdirSync(dir); cli(['--hosts', 'none', '--git', 'no', '--ai', 'no'], dir);
  const lines = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('-worthit.md'))), 'utf8').split('\n');
  return { days: lines.filter(l => /^│ (Mon|Tue|Wed|Thu|Fri|Sat|Sun)  /.test(l)).map(l => l.slice(7, 55)), legend: lines.find(l => l.includes('less ')) }; };
try {
  check('#141 an empty week is not drawn as busy', () => {
    const { days, legend } = grid(path.join(tmp, 'empty'));
    assert.equal(days.length, 7); for (const day of days) assert.equal(day, '·'.repeat(48));
    assert.match(legend, /less ··░░▒▒▓▓██ more/);
  });
  check('#141 only the busy hours stand out', () => {
    const file = path.join(env.CLAUDE_CONFIG_DIR, 'projects/p/a.jsonl'); fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [['2026-11-13T12:00:00Z', 4000], ['2026-11-13T15:00:00Z', 1000]].map(([timestamp, output_tokens], i) => JSON.stringify({ type: 'assistant', timestamp, sessionId: 's', cwd: tmp, requestId: 'r' + i,
      message: { id: 'm' + i, role: 'assistant', model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens }, content: [] } })).join('\n') + '\n');
    const cells = grid(path.join(tmp, 'busy')).days.join('').match(/../g);
    assert.deepEqual([cells.length, cells.filter(c => c === '██').length, cells.filter(c => c === '░░').length, cells.filter(c => c === '··').length], [168, 1, 1, 166]);
  });
  check('#141 the terminal keeps its coloured grid', () => assert.ok(!strip(blocks.Heatmap(demoData()).join('\n')).includes('░')));
  check('#245 two week labels stay apart', () => {
    const D = demoData(), cut = s => ({ ...s, share_pct: s.share_pct.slice(-2) });
    D.model_mix = { ...D.model_mix, weeks: ['Nov 26', 'Dec 3'], series: D.model_mix.series.map(cut), open: cut(D.model_mix.open), closed: cut(D.model_mix.closed) };
    const lines = blocks.ModelMix(D).map(strip), text = lines.join('\n');
    assert.match(text, /Nov 26 {2,}Dec 3/); assert.equal(new Set(lines.map(l => l.length)).size, 1, 'the box keeps its width');
  });

  const hour = '2026-11-13T12', start = Date.parse('2026-11-07T00:00:00Z'), end = Date.parse('2026-11-14T00:00:00Z');
  const row = x => ({ hour, project: 'github.com/acme/app-api', provider: 'claude', model: 'model-a', output: 1000, requests: 1, usd: 2, cost_complete: true, ...x });
  const text = (activity, git) => projectsText({ projects: buildProjects(activity, git, true, start, end), week: { from: '2026-11-07', to: '2026-11-14' }, generated_at: '2026-11-14T00:00:00Z' });
  check('#241 a model without a price has no share', () => {
    const models = buildProjects([row(), row({ model: 'model-b', usd: 0, cost_complete: false })], null, true, start, end).rows[0].models;
    assert.deepEqual(models.map(m => [m.model, m.share_pct]), [['model-a', 100], ['model-b', null]]);
    const out = text([row(), row({ model: 'model-b', usd: 0, cost_complete: false })], null);
    assert.match(out, /model-a .*\| 100% value$/m); assert.match(out, /model-b .*\| no known price, not in this split$/m); assert.doesNotMatch(out, /\b0% value/);
    // a priced model that is only a sliver of the project, or partly priced, still has a share
    assert.deepEqual(buildProjects([row({ usd: 1000 }), row({ model: 'model-c', usd: 1 }), row({ model: 'model-c', usd: 0, cost_complete: false })], null, true, start, end).rows[0].models.map(m => m.share_pct), [100, 0]);
  });
  const merged = { project_prs: [{ key: 'github.com/acme/app-api#1', merged_ms: Date.parse(hour + ':00:00Z') }], delivery_evidence: [], coverage: { prs: true } };
  check('#134 one is singular and unlinked usage is readable', () => {
    const out = text([row({ branch: 'feat/a', usd: 2.4381 })], merged);
    assert.match(out, /· 1 canonical delivery \(1 physical merged PR\)/); assert.doesNotMatch(out, /\b1 (?:canonical deliveries|physical merged PRs|PRs led)/);
    assert.match(out, /^Unlinked usage: no_matching_branch 1 row, 1000 output tokens, \$2\.44; daily: worthit get projects\.delivery\.daily$/m);
    assert.match(text([], merged), /^Unlinked usage: none; daily:/m);
  });

  check('#85 bars are drawn against the largest value on the card', () => {
    const plan = { plan: 'Example plan', usd_per_full_week: 6, plan_usd_per_week: 46, times_plan_price: 0.13, proof: 'measured', color: '#78dcca' };
    const D = { generated_at: '2026-11-14T00:00:00Z', week: { to: '2026-11-14' }, plans: [plan], waste: [] };
    assert.deepEqual([...cardHtml(cardSpec('value', D)).matchAll(/class="fill" style="width:([\d.]+)%/g)].map(x => +x[1]), [13, 100]);
    assert.deepEqual([...cardHtml(cardSpec('open', demoData())).matchAll(/class="fill" style="width:([\d.]+)%/g)].map(x => +x[1]), [13, 87], 'shares of a whole keep their own scale');
  });
  check('#113 a plan warning only where the card shows that plan', () => {
    const floors = topic => JSON.parse(cli(['share', topic, '--demo', '--ai', 'no'])).warnings.filter(w => w.includes('a floor (')).join();
    for (const topic of ['open', 'models', 'delivery', 'value']) assert.equal(floors(topic), '', topic);      // the value card shows the best plan, which is measured in the sample
    for (const topic of ['allowance', 'ranking', 'waste']) assert.match(floors(topic), /^Google AI Ultra and ChatGPT Pro: a floor .*the card says so$/, topic);
  });
  check('a card without a plan still says that usage is missing', () => {
    const store = path.join(tmp, 'partial'); fs.mkdirSync(store);
    const said = (topic, more) => { fs.writeFileSync(path.join(store, 'last.json'), JSON.stringify({ ...demoData(), git: null, generated_at: '2026-11-14T00:00:00Z', ...more }));
      const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'share', topic, '--no-files', '--ai', 'no'], { cwd: tmp, env: { ...env, WORTHIT_HOME: store }, input: '', encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout).warnings.filter(w => w.includes('was not read')).length; };
    const sample = demoData(), week = machines => ({ projects: { ...sample.projects, coverage: { ...sample.projects.coverage, machines } } });
    for (const topic of ['open', 'models']) { assert.equal(said(topic, week(false)), 1, topic); assert.equal(said(topic, week(true)), 0, topic); }
    // A run saved before projects existed names the gap in its lists only.
    for (const more of [{ machines_missing: [{ machine: 'build-box', saved_scan_at: null }] }, { machines_left_out: ['build-box'] }, { scan_errors: [{ machine: 'build-box', error_count: 1, errors: [] }] }]) assert.equal(said('open', { projects: undefined, ...more }), 1);
    assert.equal(said('models', { projects: undefined }), 0);
    // No list names a machine that never answered: the Claude plan is a floor then. Other plans have no meter, so they say nothing here.
    for (const [key, proof, times] of [['claude', 'floor', 1], ['claude', 'measured', 0], ['google', 'floor', 0]]) for (const topic of ['open', 'models']) assert.equal(said(topic, { projects: undefined, plans: [{ ...sample.plans[0], key, proof }] }), times, `${topic} ${key} ${proof}`);
    // The run ends on 14 November: kept days and a retirement count inside its week, not before it.
    for (const [day, times] of [['2026-11-12', 1], ['2026-11-02', 0]]) for (const more of [{ machines_retained: [{ machine: 'build-box', days_kept: 1, units: [{ day, provider: 'claude' }] }] },
      { machines_retired: [{ machine: 'build-box', days_kept: 1, retired_at: day + 'T12:00:00Z' }] }]) assert.equal(said('open', { projects: undefined, ...more }), times, day + JSON.stringify(more));
    // Older days kept outside this week leave it measured; a plan card has its own word on every plan it shows.
    assert.equal(said('open', { ...week(true), machines_retained: [{ machine: 'build-box', days_kept: 1, units: [{ day: '2026-11-02', provider: 'claude' }] }] }), 0);
    for (const topic of ['value', 'allowance']) assert.equal(said(topic, week(false)), 0, topic);
  });
  check('#124 --demo never installs the skill or opens the machine list', () => {
    const marker = path.join(tmp, 'npx-ran'), store = path.join(tmp, 'untouched');
    fs.writeFileSync(path.join(iso.bin, 'npx'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, '');\n`, { mode: 0o755 });
    fs.mkdirSync(store); fs.writeFileSync(path.join(store, 'settings.json'), '{"mine":1}'); fs.writeFileSync(path.join(store, 'hosts.json'), 'not json');
    for (const args of [['install-skill', '--demo'], ['--demo', 'install-skill'], ['hosts', '--demo'], ['--demo', 'hosts'], ['hosts', 'retire', 'build-box', '--demo']]) {
      const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env: { ...env, WORTHIT_HOME: store }, input: '', encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 2, args.join(' ')); assert.match(r.stderr, /^worthit: --demo is not supported for (install-skill|hosts): .*\n$/, args.join(' '));
    }
    assert.equal(fs.existsSync(marker), false, 'no installer ran'); assert.equal(fs.readFileSync(path.join(store, 'settings.json'), 'utf8'), '{"mine":1}');
  });
} finally { iso.cleanup(); }
assert.equal(failures.length, 0, '\n' + failures.join('\n'));
