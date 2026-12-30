// Issue #195, RFC 0009: a saved day that counted GitLab merge requests twice is counted again when today's merged PRs explain
// its number. Any other day keeps its number and its mark, the old numbers stay in the copy, and one command puts them back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), commands = path.join(root, 'test/fixtures/gitlab-merge-request-key/commands.mjs');
const host = 'forge.example.test', repo = host + '/group/project', DAY = 864e5;
// day: [saved count, [merge requests: number, forge time, meter time or null], ...]
const DAYS = {
  '2026-10-10': [4, [1, '2026-10-10T14:00Z', '2026-10-10T14:00Z'], [2, '2026-10-10T15:00Z', '2026-10-10T15:00Z']],      // twice, both: 2
  '2026-10-12': [5, [3, '2026-10-12T14:00Z', '2026-10-12T14:00Z']],      // explains 2 of 5: stays
  '2026-10-16': [3],      // no merge request near it: never doubtful
  '2026-10-20': [1, [4, '2026-10-20T14:00Z', null]],      // right as saved
  '2026-10-25': [1], '2026-10-26': [1, [5, '2026-10-26T00:02Z', '2026-10-25T23:58Z']],      // the two times fall on two days: 0 and 1
  '2026-08-01': [2, [6, '2026-08-01T14:00Z', '2026-08-01T14:00Z']],      // over 12 weeks old: stays
  '2026-11-10': [2, [7, '2026-11-10T14:00Z', '2026-11-10T14:00Z']],      // inside git's 14 days: 1
};
const SAVED = Object.fromEntries(Object.entries(DAYS).map(([d, [n]]) => [d, n])), RIGHT = { ...SAVED, '2026-10-10': 2, '2026-10-25': 0, '2026-11-10': 1 };

function world({ days = DAYS, spec = {}, meta = {}, tz } = {}) {
  const iso = isolatedEnvironment(), { tmp, bin, env } = iso, store = env.WORTHIT_HOME;
  Object.assign(env, { NODE_OPTIONS: `--import=${path.join(root, 'test/support/clock.mjs')}`, FIXTURE_NOW: '2026-11-14T12:00:00Z', FIXTURE_TRACE: path.join(tmp, 'commands.jsonl'), FIXTURE_SPEC: path.join(tmp, 'spec.json'), ...(tz ? { TZ: tz } : {}) });
  for (const c of ['usagemeter', 'gh', 'glab']) fs.writeFileSync(path.join(bin, c), `#!/bin/sh\nexec '${process.execPath}' '${commands}' ${c} "$@"\n`, { mode: 0o755 });
  const setSpec = s => fs.writeFileSync(env.FIXTURE_SPEC, JSON.stringify(s)); setSpec(spec);
  fs.mkdirSync(env.METER_STATE_DIR, { recursive: true }); fs.mkdirSync(store);
  const meter = new DatabaseSync(path.join(env.METER_STATE_DIR, 'meter.db')), file = path.join(store, 'worthit.db'), db = new DatabaseSync(file);
  meter.exec('CREATE TABLE pr (repo TEXT, pr INTEGER, merged_ms INTEGER); CREATE TABLE cwd_repo (repo TEXT, cwd TEXT, checked_ms INTEGER)');
  db.exec(`CREATE TABLE pr_kind (key TEXT PRIMARY KEY, merged_ms INTEGER, kind TEXT); CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER);
    CREATE TABLE day_provider (day TEXT, provider TEXT, api_usd REAL, output_tokens INTEGER, requests INTEGER, PRIMARY KEY (day, provider));`);
  const history = {};
  for (const [day, [prs, ...mrs]] of Object.entries(days)) {
    if (day !== '2026-10-26') db.prepare('INSERT INTO day VALUES (?, ?, 7)').run(day, prs);      // one day only history.json holds
    db.prepare("INSERT INTO day_provider VALUES (?, 'claude', 1, 1, 1)").run(day); history[day] = { out: 1, usd: 1, prs, commits: 7 };
    for (const [n, forge, met] of mrs) { db.prepare('INSERT INTO pr_kind VALUES (?, ?, ?)').run(`${repo}!${n}`, Date.parse(forge), 'fix'); if (met) meter.prepare('INSERT INTO pr VALUES (?, ?, ?)').run(repo, n, Date.parse(met)); }
  }
  for (const [k, v] of Object.entries(meta)) db.prepare('INSERT INTO meta VALUES (?, ?)').run(k, String(v));
  meter.close(); db.close(); fs.writeFileSync(path.join(store, 'history.json'), JSON.stringify({ days: history }));
  const cli = (args, status = 0) => { const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 });
    assert.equal(r.status, status, `${args.join(' ')}\n${r.stderr || r.stdout}`); return { out: status ? null : JSON.parse(r.stdout), err: r.stderr }; };
  const sql = q => { const d = new DatabaseSync(file); try { d.exec(q); } finally { d.close(); } };
  return { store, setSpec, sql, cli, cleanup: iso.cleanup, scan: () => cli(['--json', '--no-files', '--hosts', 'none', '--git', 'yes', '--ai', 'no']).out,
    // the same number in SQLite, in worthit days and in history.json
    saved() { const d = new DatabaseSync(file, { readOnly: true }), rows = d.prepare('SELECT day, prs, commits FROM day').all(); d.close();
      const get = pairs => Object.fromEntries(Object.keys(days).map(k => [k, pairs[k]])), table = get(Object.fromEntries(rows.map(r => [r.day, r.prs])));
      assert.deepEqual(get(Object.fromEntries(cli(['days']).out.map(r => [r.period, r.merged_prs]))), table, 'worthit days');
      assert.deepEqual(get(Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(path.join(store, 'history.json'))).days).map(([k, r]) => [k, r.prs]))), table, 'history.json');
      return table; },
    marked: () => cli(['days']).out.filter(r => r.older_pr_count_days).map(r => r.period) };
}
const cases = {
  'only an explained number is corrected, and every view agrees'() {
    const w = world(); try {
      const D = w.scan(); assert.equal(D.git.coverage.prs, true);
      assert.deepEqual(w.saved(), RIGHT); assert.deepEqual(w.marked(), ['2026-08-01', '2026-10-12']);
      assert.deepEqual(D.git.prs_per_day.reduce((a, b) => a + b), 1); assert.equal(D.delivery.days.find(r => r.day === '2026-11-10').prs, 1);
      const { older, recounted } = D.saved_days.merged_prs;
      assert.deepEqual(older.map(({ days, from, to }) => [days, from, to]), [[2, '2026-08-01', '2026-10-12']]);
      assert.deepEqual(recounted.map(({ days, prs_before, prs_after }) => [days, prs_before, prs_after]), [[3, 7, 3]]);
      const said = D.warnings.join('\n'); assert.match(said, /Merged PRs, 3 days between 2026-10-10 and 2026-11-10: counted again, 7 are now 3: GitLab merge requests/); assert.match(said, /Merged PRs, 2 days .*: older count, can be too high/);
      assert.equal(D.months.find(m => m.month === '2026-10').older_pr_count_days, 1);
      const month = w.cli(['days', '--group', 'month']); assert.deepEqual(month.out.map(r => [r.period, r.merged_prs, r.older_pr_count_days ?? 0, r.older_count_days ?? 0]), [['2026-08', 2, 1, 0], ['2026-10', 12, 1, 0], ['2026-11', 1, 0, 0]]);
      assert.match(month.err, /older_pr_count_days can be too high/); assert.equal(w.cli(['days', '--by', 'tool']).out.some(r => r.older_pr_count_days), false);
      const again = w.scan(); assert.deepEqual(w.saved(), RIGHT, 'a second run changes nothing'); assert.deepEqual(again.saved_days.merged_prs.recounted, recounted);

      // the old numbers are readable, and one command puts them back until the person allows a recount again
      const copy = JSON.parse(fs.readFileSync(path.join(w.store, 'days-before-recount.json'))); assert.deepEqual(Object.fromEntries(copy.day.map(r => [r.day, r.prs]).sort()), Object.fromEntries(Object.entries(SAVED).sort()));
      assert.equal(w.cli(['days', 'restore']).out.restored_days, 3); assert.deepEqual(w.saved(), SAVED);
      const off = w.scan(); assert.deepEqual(w.saved(), SAVED, 'a run leaves the restored days alone, also inside 14 days'); assert.equal(off.saved_days.recount, 'off'); assert.deepEqual(off.saved_days.merged_prs.recounted, []);
      assert.deepEqual(w.marked(), ['2026-08-01', '2026-10-10', '2026-10-12', '2026-10-25', '2026-11-10']);
      w.cli(['days', 'recount']); w.scan(); assert.deepEqual(w.saved(), RIGHT, 'and corrects them again once allowed');
    } finally { w.cleanup(); } },
  'a source that does not answer changes nothing'() {
    const w = world({ spec: { glab: { [host]: { message: 'unavailable' } } } }); try {
      const D = w.scan(); assert.equal(D.git.coverage.prs, false); assert.deepEqual(w.saved(), SAVED); assert.equal(fs.existsSync(path.join(w.store, 'days-before-recount.json')), false);
      assert.deepEqual(w.marked(), ['2026-08-01', '2026-10-10', '2026-10-12', '2026-10-20', '2026-10-25', '2026-10-26', '2026-11-10'], 'every day near a merge request, and no other');
      w.setSpec({}); w.scan(); assert.deepEqual(w.saved(), RIGHT, 'the next complete run corrects them');
    } finally { w.cleanup(); } },
  'a run that stops halfway keeps both stores and the way back'() {
    const w = world(); try {
      w.sql("CREATE TRIGGER stop BEFORE INSERT ON meta WHEN NEW.k = 'recounted' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
      assert.match(w.cli(['--json', '--no-files', '--hosts', 'none', '--git', 'yes', '--ai', 'no'], 1).err, /disk full/);
      const h = JSON.parse(fs.readFileSync(path.join(w.store, 'history.json'))).days; assert.deepEqual(Object.fromEntries(Object.keys(DAYS).map(d => [d, h[d].prs])), SAVED, 'history.json waits for the database');
      w.sql('DROP TRIGGER stop'); w.scan(); assert.deepEqual(w.saved(), RIGHT); w.cli(['days', 'restore']); assert.deepEqual(w.saved(), SAVED); w.scan(); assert.deepEqual(w.saved(), SAVED);
    } finally { w.cleanup(); } },
  'a recent day only the database holds is put back in both stores'() {
    const w = world(); try {
      const f = path.join(w.store, 'history.json'), h = JSON.parse(fs.readFileSync(f)); delete h.days['2026-11-10']; fs.writeFileSync(f, JSON.stringify(h));
      w.scan(); assert.deepEqual(w.saved(), RIGHT); w.cli(['days', 'restore']); assert.deepEqual(w.saved(), SAVED); w.scan(); assert.deepEqual(w.saved(), SAVED);
    } finally { w.cleanup(); } },
  'a copy the released version wrote gains the merged PR counts'() {
    const w = world(); try {
      w.sql(`INSERT INTO meta VALUES ('recounted', '{"rows":{"day_provider":["2026-10-16|claude"],"day_model":[]},"kept":{"day_provider":[],"day_model":[]},"days":[]}')`);
      const f = path.join(w.store, 'days-before-recount.json'), day_provider = [{ day: '2026-10-16', provider: 'claude', api_usd: 5, output_tokens: 1, requests: 1, has_unpriced: null, rules_version: null }];
      fs.writeFileSync(f, JSON.stringify({ day_provider, day_model: [], history: { '2026-10-16': { out: 1, usd: 5, prs: 3, commits: 7 } } }));
      w.scan(); assert.deepEqual(w.saved(), RIGHT); assert.deepEqual(JSON.parse(fs.readFileSync(f)).day_provider, day_provider, 'what the copy held stays');
      w.cli(['days', 'restore']); assert.deepEqual(w.saved(), SAVED); assert.equal(w.cli(['days', '--since', '2026-10-16', '--until', '2026-10-16']).out[0].api_usd, 5);
    } finally { w.cleanup(); } },
  'a day before a GitHub account was first asked stays'() {
    const w = world({ meta: { 'gh_kind_from_ms:coder-old': Date.parse('2026-10-15T00:00Z') } }); try { w.scan(); assert.deepEqual(w.saved(), { ...RIGHT, '2026-10-10': 4 }); } finally { w.cleanup(); } },
  'a day after an account or a forge was last asked stays'() {
    for (const k of ['gh_kind_fetched_ms:coder-old', 'forge_fetched_ms:gitlab:gone.example.test']) { const w = world({ meta: { [k]: Date.parse('2026-10-15T00:00Z') } }); try { w.scan(); assert.deepEqual(w.saved(), { ...RIGHT, '2026-10-25': 1 }, k); assert.ok(w.marked().includes('2026-10-25'), k); } finally { w.cleanup(); } } },
  'a day the database holds as 0 keeps the mark of the count in history.json'() {
    const w = world(); try { w.sql("UPDATE day SET prs = 0 WHERE day = '2026-10-12'"); w.scan(); assert.deepEqual(w.saved(), RIGHT); assert.deepEqual(w.marked(), ['2026-08-01', '2026-10-12']); w.scan(); assert.deepEqual(w.marked(), ['2026-08-01', '2026-10-12'], 'and on the next run'); } finally { w.cleanup(); } },
  'a day that only gained merged PRs is no recount'() {
    const mrs = [[1, '2026-11-10T14:00Z', null], [2, '2026-11-10T15:00Z', null]], w = world({ days: { '2026-11-10': [1, ...mrs], '2026-10-20': [1, ...mrs.map(([n, t]) => [n + 2, t.replace('11-10', '10-20'), null])] } }); try {
      const D = w.scan(); assert.deepEqual(w.saved(), { '2026-11-10': 2, '2026-10-20': 2 }); assert.deepEqual(D.saved_days.merged_prs, { older: [], recounted: [] }); assert.equal(D.saved_days.copy ?? null, null);
      assert.equal(fs.existsSync(path.join(w.store, 'days-before-recount.json')), false); assert.match(w.cli(['days', 'restore'], 2).err, /nothing to go back to/); assert.deepEqual(w.marked(), []);
    } finally { w.cleanup(); } },
  'the local day decides'() {
    const w = world({ tz: 'Pacific/Auckland', days: { '2026-10-11': [4, ...DAYS['2026-10-10'].slice(1)] } }); try { w.scan(); assert.deepEqual(w.saved(), { '2026-10-11': 2 }); } finally { w.cleanup(); } },
  'without GitLab nothing is doubtful'() {
    const w = world({ days: { '2026-10-16': [3], '2026-08-01': [9] } }); try { const D = w.scan(); assert.deepEqual(D.saved_days.merged_prs, { older: [], recounted: [] }); assert.deepEqual(w.marked(), []); assert.deepEqual(w.saved(), { '2026-10-16': 3, '2026-08-01': 9 }); } finally { w.cleanup(); } },
};
let failed = 0; for (const [name, run] of Object.entries(cases)) try { run(); console.log(`days-merged-prs-repair: ${name}: PASS`); } catch (e) { failed++; console.error(`${name}: ${e.stack}`); }
assert.equal(failed, 0);
