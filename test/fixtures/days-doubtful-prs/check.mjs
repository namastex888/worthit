// Issue #195, RFC 0009 section 6: a saved day that may count GitLab merge requests twice is marked, once, and never changed.
// Two real merges look exactly like one counted twice, so every number stays whatever a later run can or cannot see.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), commands = path.join(root, 'test/fixtures/gitlab-merge-request-key/commands.mjs');
const host = 'forge.example.test', repo = host + '/group/project';
// day: [saved count, [merge request: number, forge time, meter time or null], ...]
const DAYS = {
  '2026-08-01': [2, [6, '2026-08-01T14:00Z', '2026-08-01T14:00Z']],      // twice, long ago
  '2026-10-10': [4, [1, '2026-10-10T14:00Z', '2026-10-10T14:00Z'], [2, '2026-10-10T15:00Z', '2026-10-10T15:00Z']],      // twice, both
  '2026-10-16': [3],      // no merge request near it: nothing could be counted twice
  '2026-10-20': [1, [4, '2026-10-20T14:00Z', null]],      // the forge explains it
  '2026-10-25': [1], '2026-10-26': [1, [5, '2026-10-26T00:02Z', '2026-10-25T23:58Z']],      // one merge request, saved on both days
  '2026-11-10': [2, [7, '2026-11-10T14:00Z', '2026-11-10T14:00Z']],      // inside git's 14 days: a complete scan counts it again, as before
};
const SAVED = Object.fromEntries(Object.entries(DAYS).map(([d, [n]]) => [d, n])), OLD = ['2026-08-01', '2026-10-10', '2026-10-25'];

function world({ days = DAYS, spec = {}, tz } = {}) {
  const iso = isolatedEnvironment(), { tmp, bin, env } = iso, store = env.WORTHIT_HOME, file = path.join(store, 'worthit.db'), meterFile = path.join(env.METER_STATE_DIR, 'meter.db');
  Object.assign(env, { NODE_OPTIONS: `--import=${path.join(root, 'test/support/clock.mjs')}`, FIXTURE_NOW: '2026-11-14T12:00:00Z', FIXTURE_TRACE: path.join(tmp, 'commands.jsonl'), FIXTURE_SPEC: path.join(tmp, 'spec.json'), ...(tz ? { TZ: tz } : {}) });
  for (const c of ['usagemeter', 'gh', 'glab']) fs.writeFileSync(path.join(bin, c), `#!/bin/sh\nexec '${process.execPath}' '${commands}' ${c} "$@"\n`, { mode: 0o755 });
  const setSpec = s => fs.writeFileSync(env.FIXTURE_SPEC, JSON.stringify(s)); setSpec(spec);
  fs.mkdirSync(env.METER_STATE_DIR, { recursive: true }); fs.mkdirSync(store);
  const on = f => q => { const d = new DatabaseSync(f); try { d.exec(q); } finally { d.close(); } }, sql = on(file), meter = on(meterFile);
  meter('CREATE TABLE pr (repo TEXT, pr INTEGER, merged_ms INTEGER); CREATE TABLE cwd_repo (repo TEXT, cwd TEXT, checked_ms INTEGER)');
  sql(`CREATE TABLE pr_kind (key TEXT PRIMARY KEY, merged_ms INTEGER, kind TEXT); CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER);
    CREATE TABLE day_provider (day TEXT, provider TEXT, api_usd REAL, output_tokens INTEGER, requests INTEGER, PRIMARY KEY (day, provider));`);
  const history = {}, merge = (n, forge, met) => { if (forge) sql(`INSERT INTO pr_kind VALUES ('${repo}!${n}', ${Date.parse(forge)}, 'fix')`); if (met) meter(`INSERT INTO pr VALUES ('${repo}', ${n}, ${Date.parse(met)})`); };
  for (const [day, [prs, ...mrs]] of Object.entries(days)) {
    if (day !== '2026-10-10') sql(`INSERT INTO day VALUES ('${day}', ${prs}, 7)`);      // one day only history.json holds
    sql(`INSERT INTO day_provider VALUES ('${day}', 'claude', 1, 1, 1)`); history[day] = { out: 1, usd: 1, prs, commits: 7 };
    for (const m of mrs) merge(...m);
  }
  fs.writeFileSync(path.join(store, 'history.json'), JSON.stringify({ days: history }));
  const cli = (...args) => { const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 });
    assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr || r.stdout}`); return { out: JSON.parse(r.stdout), err: r.stderr }; };
  return { env, store, setSpec, sql, meter, merge, cli, cleanup: iso.cleanup, scan: (git = 'yes') => cli('--json', '--no-files', '--hosts', 'none', '--git', git, '--ai', 'no').out,
    // the same number in worthit days and in history.json
    saved() { const get = pairs => Object.fromEntries(Object.keys(days).map(k => [k, pairs[k]])), rows = get(Object.fromEntries(cli('days').out.map(r => [r.period, r.merged_prs])));
      assert.deepEqual(get(Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(path.join(store, 'history.json'))).days).map(([k, r]) => [k, r.prs]))), rows, 'history.json'); return rows; },
    marked: () => cli('days').out.filter(r => r.older_pr_count_days).map(r => r.period) };
}
const cases = {
  'doubtful days are marked in every view, and no number changes'(w) {
    const D = w.scan(), now = { ...SAVED, '2026-11-10': 1 }; assert.equal(D.git.coverage.prs, true); assert.deepEqual(w.saved(), now); assert.deepEqual(w.marked(), OLD);
    const why = 'GitLab merge requests that the usage meter also knew were counted twice'; assert.deepEqual(D.saved_days.merged_prs, { older: [{ why, days: 3, from: '2026-08-01', to: '2026-10-25' }] });
    assert.ok(D.warnings.includes(`Merged PRs, 3 days between 2026-08-01 and 2026-10-25: older count, can be too high: ${why}.`), D.warnings.join('\n'));
    assert.deepEqual(Object.fromEntries(D.months.map(m => [m.month, m.older_pr_count_days])), { '2026-08': 1, '2026-10': 2, '2026-11': 0 });
    const month = w.cli('days', '--group', 'month'); assert.deepEqual(month.out.map(r => [r.period, r.merged_prs, r.older_pr_count_days ?? 0, r.older_count_days ?? 0]), [['2026-08', 2, 1, 0], ['2026-10', 10, 2, 0], ['2026-11', 1, 0, 0]]);
    assert.match(month.err, /older_pr_count_days can be too high/); assert.equal(w.cli('days', '--group', 'week').out.filter(r => r.older_pr_count_days).length, 3);
    for (const by of [['--by', 'tool'], ['--tool', 'claude'], ['--since', '2026-10-26']]) assert.ok(!w.cli('days', ...by).out.some(r => r.older_pr_count_days), by.join(' '));
    assert.deepEqual(w.cli('sql', 'SELECT day FROM day WHERE older_prs = 1 ORDER BY day').out.map(r => r.day), OLD);
    assert.equal(fs.existsSync(path.join(w.store, 'days-before-recount.json')), false, 'nothing was changed, so nothing is copied');
    // The mark is made once: it stays without git, and when the lists a later run sees are longer or shorter.
    for (const change of [() => 'no', () => w.sql(`INSERT INTO pr_kind VALUES ('${repo}!90', ${Date.parse('2026-08-01T15:00Z')}, 'fix')`), () => w.meter('DELETE FROM pr'), () => w.sql('DELETE FROM pr_kind')]) { const D = w.scan(change() === 'no' ? 'no' : 'yes'); assert.deepEqual([w.marked(), D.saved_days.merged_prs.older[0].days], [OLD, 3]); assert.deepEqual({ ...w.saved(), '2026-11-10': 1 }, now); }
  },
  'a recent day keeps its number and its mark until every source answers'(w) {
    w.setSpec({ glab: { [host]: { message: 'unavailable' } } }); assert.equal(w.scan().git.coverage.prs, false); assert.deepEqual(w.saved(), SAVED); assert.deepEqual(w.marked(), [...OLD, '2026-11-10']);
    w.setSpec({}); w.scan(); assert.equal(w.saved()['2026-11-10'], 1); assert.deepEqual(w.marked(), OLD);
  },
  'a day this version counted is never doubted later'(w) {
    w.merge(8, null, '2026-11-10T16:00Z'); w.scan(); assert.equal(w.saved()['2026-11-10'], 2); assert.deepEqual(w.marked(), OLD);
    w.env.FIXTURE_NOW = '2026-12-20T12:00:00Z'; w.meter('DELETE FROM pr WHERE pr = 8'); w.scan(); assert.equal(w.saved()['2026-11-10'], 2); assert.deepEqual(w.marked(), OLD);
  },
};
const worlds = {
  // Two real merges of one day, then a run in another time zone, where the first belongs to the day before. A guess would take one off.
  'a change of time zone takes no merge off a day': [{ tz: 'Asia/Kolkata', days: { '2026-10-21': [2, [1, '2026-10-21T06:00Z', '2026-10-21T06:00Z'], [2, '2026-10-21T15:00Z', '2026-10-21T15:00Z']] } }, w => {
    w.env.TZ = 'America/Los_Angeles'; for (const run of [1, 2]) { w.scan(); assert.deepEqual(w.saved(), { '2026-10-21': 2 }, `run ${run}`); assert.deepEqual(w.marked(), ['2026-10-21']); } }],
  'a merge the new usage meter does not know stays': [{ days: { '2026-10-21': [2, [1, '2026-10-21T06:00Z', '2026-10-21T06:00Z']] } }, w => { for (const run of [1, 2]) { w.scan(); assert.deepEqual(w.saved(), { '2026-10-21': 2 }, `run ${run}`); assert.deepEqual(w.marked(), ['2026-10-21']); } }],
  // The night the clock goes forward has 23 hours: the meter's day is the next calendar day all the same.
  'the night of the clock change': [{ tz: 'America/New_York', days: { '2026-03-07': [1, [1, '2026-03-08T04:58Z', '2026-03-08T05:02Z']], '2026-03-08': [1], '2026-03-09': [1] } }, w => { w.scan(); assert.deepEqual(w.marked(), ['2026-03-08']); assert.deepEqual(w.saved(), { '2026-03-07': 1, '2026-03-08': 1, '2026-03-09': 1 }); }],
  'a merge request stored by its web address': [{ days: { '2026-10-10': [2] } }, w => { w.sql(`INSERT INTO pr_kind VALUES ('${host}/https://${repo}/-/merge_requests/1', ${Date.parse('2026-10-10T14:00Z')}, 'fix')`); w.scan(); assert.deepEqual(w.marked(), ['2026-10-10']); }],
  'an old Gitea row counts, but not beside its own newer key': [{ days: { '2026-10-10': [2, [1, '2026-10-10T14:00Z', null]], '2026-10-20': [3, [2, '2026-10-20T14:00Z', null]] } }, w => {
    for (const [k, d] of [['gitea/team/other#2', '10'], ['gitea/team/other#3', '20'], ['git.example.test/team/other#3', '20']]) w.sql(`INSERT INTO pr_kind VALUES ('${k}', ${Date.parse(`2026-10-${d}T16:00Z`)}, 'fix')`); w.scan(); assert.deepEqual(w.marked(), ['2026-10-20']); }],
  'without GitLab nothing is doubtful': [{ days: { '2026-08-01': [9], '2026-10-16': [3] } }, w => { const D = w.scan(); assert.deepEqual(D.saved_days.merged_prs, { older: [] }); assert.deepEqual(w.marked(), []); assert.ok(!D.warnings.some(x => /Merged PRs/.test(x))); assert.deepEqual(w.saved(), { '2026-08-01': 9, '2026-10-16': 3 }); }],
};
for (const [name, [options, run]] of [...Object.entries(cases).map(([n, f]) => [n, [{}, f]]), ...Object.entries(worlds)]) { const w = world(options); try { run(w); } catch (e) { e.message = `${name}: ${e.message}`; throw e; } finally { w.cleanup(); } }
console.log('days-doubtful-prs: PASS');
