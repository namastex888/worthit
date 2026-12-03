import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { openWeekly } from '../../../src/weekly.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const oldSchema = `
  CREATE TABLE day_provider(day TEXT, provider TEXT, api_usd REAL, output_tokens INTEGER, requests INTEGER, PRIMARY KEY(day, provider));
  CREATE TABLE day_model(day TEXT, model TEXT, provider TEXT, output_tokens INTEGER, api_usd REAL, PRIMARY KEY(day, model, provider));
  CREATE TABLE plan_value(day TEXT, provider TEXT, plan TEXT, usd_per_full_week INTEGER, times_plan_price INTEGER, stretches INTEGER, proof TEXT, PRIMARY KEY(day, provider));
  CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE pr_kind(key TEXT PRIMARY KEY, merged_ms INTEGER, kind TEXT);
  CREATE VIEW month AS SELECT substr(day, 1, 7) AS month, provider, ROUND(SUM(api_usd)) AS api_usd,
    SUM(output_tokens) AS output_tokens, SUM(requests) AS requests, COUNT(DISTINCT day) AS days FROM day_provider GROUP BY 1, 2;
  INSERT INTO day_provider(day, provider, api_usd, output_tokens, requests) VALUES('2026-11-13','claude',123,9,1);
  INSERT INTO day_model(day, model, provider, output_tokens, api_usd) VALUES('2026-11-13','unlisted-model','claude',9,123);
  INSERT INTO plan_value(day, provider, plan, usd_per_full_week, times_plan_price, stretches, proof)
    VALUES('2026-11-07','claude','Claude Ultra',10,1,1,'measured');
  INSERT INTO pr_kind(key, merged_ms, kind) VALUES('fixture-1',1794484800000,'feat'),('fixture-2',1794571200000,'fix');
`;
function scenario(name, check, { unpriced = true } = {}) {
  test(name, t => {
    const { tmp, home, env, python, cleanup } = isolatedEnvironment();
    t.after(cleanup);
    env.NODE_OPTIONS = '--import=' + path.join(root, 'test/support/clock.mjs');
    env.PYTHONPATH = path.join(root, 'test/support');
    const setup = spawnSync(python, [path.join(root, 'test/support/materialize.py'), path.join(root, 'test/sources/box-a'), home], { env });
    assert.equal(setup.status, 0);
    if (unpriced) {
      const log = path.join(home, '.claude/projects/example/usage.jsonl');
      const unlisted = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => {
        const row = JSON.parse(line);
        row.message.model = 'unlisted-model';
        row.message.usage.input_tokens = row.message.usage.output_tokens;
        row.message.usage.output_tokens = 0;
        return JSON.stringify(row);
      });
      fs.writeFileSync(log, unlisted.join('\n') + '\n');
    }
    const seed = path.join(tmp, 'seed.db'), seedDb = new DatabaseSync(seed);
    seedDb.exec(oldSchema);
    seedDb.close();
    fs.mkdirSync(env.WORTHIT_HOME);
    const file = path.join(env.WORTHIT_HOME, 'worthit.db');
    fs.copyFileSync(seed, file);
    const db = new DatabaseSync(file);
    t.after(() => db.close());
    const cli = (...args) => spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args, '--hosts', 'none', '--git', 'no', '--ai', 'no', '--no-files'], { cwd: tmp, env, encoding: 'utf8' });
    const scan = () => { const r = cli('--json'); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
    check({ db, cli, scan, home, store: env.WORTHIT_HOME });
  });
}
scenario('upgrade a copy of a pre-flag store', ({db, scan}) => {
  const oldView = db.prepare("SELECT sql FROM sqlite_schema WHERE type='view' AND name='month'").get().sql;
  assert.doesNotMatch(oldView, /has_unpriced/i);
  const pullRequests = db.prepare('SELECT key, merged_ms, kind FROM pr_kind ORDER BY key').all();
  const d = scan();
  const plan = d.plans.find(p => p.key === 'claude');
  assert.equal(plan.proof, 'measured');
  assert.deepEqual(plan.not_compared, ['invalid_baseline']);
  assert.equal(plan.change_vs_last_week_pct, null);
  assert.equal(db.prepare("SELECT v FROM meta WHERE k='store_schema_version'").get()?.v, '1');
  for (const table of ['day_provider','day_model','plan_value','month'])
    assert.ok(db.prepare('PRAGMA table_info(' + table + ')').all().some(c => c.name === 'has_unpriced'), table);
  assert.match(db.prepare("SELECT sql FROM sqlite_schema WHERE type='view' AND name='month'").get().sql, /MAX\(has_unpriced\) AS has_unpriced/i);
  assert.deepEqual(db.prepare('SELECT key, merged_ms, kind FROM pr_kind ORDER BY key').all(), pullRequests);
}, { unpriced: false });
scenario('retain unknown pricing and dollars across rescans', ({db, scan}) => {
  scan();
  const plan = scan().plans.find(p => p.key === 'claude');
  assert.ok(plan.not_compared.includes('invalid_baseline'), 'migrated NULL pricing still invalidates the baseline');
  assert.equal(plan.change_vs_last_week_pct, null);
  for (const table of ['day_provider','day_model']) {
    const row = db.prepare("SELECT * FROM " + table + " WHERE day='2026-11-13' AND provider='claude'").get();
    assert.equal(row.has_unpriced, null);
    assert.equal(row.api_usd, 123);
  }
});
scenario('preserve and disclose a newer version', ({db, cli, scan, store}) => {
  scan();
  const weekly = openWeekly(store);
  assert.equal(weekly.prepare('PRAGMA busy_timeout').get().timeout, 5000);
  weekly.close();
  db.exec(`UPDATE meta SET v='2' WHERE k='store_schema_version';
    DROP VIEW month;
    CREATE VIEW month AS SELECT substr(day,1,7) AS month, provider, ROUND(SUM(api_usd)) AS api_usd,
      SUM(output_tokens) AS output_tokens, SUM(requests) AS requests, COUNT(DISTINCT day) AS days,
      MAX(has_unpriced) AS has_unpriced, 2 AS future_column FROM day_provider GROUP BY 1,2;`);
  const schema = db.prepare('PRAGMA schema_version').get().schema_version;
  const r = cli('--json');
  assert.equal(r.status, 0);
  assert.match(r.stderr, /newer store schema/i);
  assert.ok(JSON.parse(r.stdout).warnings.some(w => /newer store schema/i.test(w)));
  const w = cli('weekly', '--allow-partial');
  assert.equal(w.status, 0);
  assert.match(w.stderr, /newer store schema/i);
  assert.equal(JSON.parse(w.stdout).warnings, undefined);
  assert.equal(db.prepare("SELECT v FROM meta WHERE k='store_schema_version'").get().v, '2');
  assert.equal(db.prepare('SELECT future_column FROM month LIMIT 1').get().future_column, 2);
  assert.equal(db.prepare('PRAGMA schema_version').get().schema_version, schema, 'future schema was never rewritten');
});
scenario('failed migration rolls back and exits one', ({db, cli}) => {
  db.exec("CREATE TRIGGER refuse_version BEFORE INSERT ON meta WHEN NEW.k='store_schema_version' BEGIN SELECT RAISE(ABORT,'fixture'); END");
  const r = cli('--json');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.ok(!db.prepare('PRAGMA table_info(day_provider)').all().some(c => c.name === 'has_unpriced'));
});
function claudeLedger(store) {
  return fs.readFileSync(path.join(store, 'weeks/ledger.jsonl'), 'utf8').split('\n')
    .filter(Boolean).map(line => JSON.parse(line)).filter(row => row.provider === 'claude');
}
scenario('a meter with only unpriced usage is a zero-dollar floor', ({scan, store}) => {
  const data = scan();
  assert.equal(data.months.find(m => m.key === 'claude').has_unpriced, 1);
  assert.equal(data.unpriced_models_output_tokens['unlisted-model'], 0);
  const plan = data.plans.find(p => p.key === 'claude');
  assert.equal(plan.proof, 'floor');
  assert.equal(plan.has_unpriced, true);
  assert.equal(plan.usd_per_full_week, 0);
  assert.ok(plan.not_compared.includes('unpriced_model'));
  assert.ok(claudeLedger(store).some(row => row.usd_per_full_week === 0 && row.has_unpriced === true));
});
scenario('a finished meter stint without usage contributes no allowance or ledger row', ({scan, home, store}) => {
  fs.writeFileSync(path.join(home, '.claude/projects/example/usage.jsonl'), '');
  const data = scan();
  const report = JSON.parse(fs.readFileSync(path.join(store, 'weeks/2026-11-14/report.json'), 'utf8'));
  assert.ok(report.claude_stints.some(stint => stint.capped && stint.quality === 'clean' &&
    stint.usd_per_full_week === 0 && stint.measured.requests === 0 && stint.measured.has_unpriced === false));
  assert.ok(!data.plans.some(plan => plan.key === 'claude'));
  assert.deepEqual(claudeLedger(store), []);
}, { unpriced: false });
