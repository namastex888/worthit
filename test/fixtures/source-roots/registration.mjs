// B-only cases use A's existing synthetic harness; no reader or materializer fork.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceRootsHarness, repository, readJSON, writeJSON, output } from '../../support/source-roots.mjs';

export function noFreshUsageReads(h, home = h.home) {
  const roots = [h.manifest.root, ...['.claude', '.claude.json', '.codex', '.gemini', '.meter'].map(name => path.join(home, name))];
  const touches = h.rows().filter(row => ['scanner', 'collector'].includes(row.actor) && roots.some(root => row.path === root || row.path.startsWith(root + path.sep)));
  assert.equal(touches.length, 0, 'matched machines perform no default/root/raw-config content reads or path probes');
  assert.equal(h.forbidden(h.rows()).length, 0);
}
const invoke = (h, args, expected = 0) => {
  const result = h.cli(['hosts', 'roots', ...args]);
  assert.equal(result.status, expected, 'offline root command exit');
  assert.ok(!result.stdout.includes(h.manifest.root) && !result.stderr.includes(h.manifest.root));
  return result;
};
const transport = h => fs.existsSync(path.join(h.base, 'transport.jsonl')) ? fs.readFileSync(path.join(h.base, 'transport.jsonl'), 'utf8') : '';
const specFile = h => { const file = path.join(h.base, 'registration.json'); writeJSON(file, h.spec); return file; };
const withHarness = (name, run) => {
  const h = sourceRootsHarness(name);
  try { run(h); } finally { h.cleanup(); }
};

export function legacyStoreMigration(h) {
  const result = h.evaluate(`
    import path from 'node:path';
    import {DatabaseSync} from 'node:sqlite';
    const file=path.join(process.env.WORTHIT_HOME,'worthit.db');
    let db=new DatabaseSync(file);
    db.exec('CREATE TABLE plan_value(day TEXT,provider TEXT,plan TEXT,usd_per_full_week INTEGER,times_plan_price INTEGER,stretches INTEGER,proof TEXT,PRIMARY KEY(day,provider))');
    db.prepare('INSERT INTO plan_value VALUES(?,?,?,?,?,?,?)').run('2026-11-07','claude','Claude Ultra',10,2,3,'measured');
    const beforeColumns=db.prepare('PRAGMA table_info(plan_value)').all().map(row=>row.name);
    const before=db.prepare('SELECT * FROM plan_value').get();
    db.close();
    const {buildData}=await import(${JSON.stringify(pathToFileURL(path.join(repository, 'src/collect.mjs')).href)});
    const w={usd_per_full_week:20,meter_start_pct:0,meter_end_pct:100,hours:1,measured:{api_usd:20,output_tokens:10,cached_input_tokens:0,model_mix_by_usd:{}}};
    const report={activity:[],this_week:{claude:w},prices:{plan_usd_per_week:{claude:5}},claude_stints:[],codex_weeks:[],google_weeks:[]};
    const data=buildData(report,null,{days:21,hosts:[]},{counts:{claude:1},hosts:[{alias:'synthetic-remote',ok:true}],source_roots:[]});
    db=new DatabaseSync(file,{readOnly:true});
    const afterColumns=db.prepare('PRAGMA table_info(plan_value)').all().map(row=>row.name);
    const oldRow=db.prepare('SELECT * FROM plan_value WHERE day=?').get('2026-11-07');
    const newRow=db.prepare('SELECT * FROM plan_value WHERE day=?').get('2026-11-14');
    db.close();
    console.log(JSON.stringify({beforeColumns,before,afterColumns,oldRow,newRow,source_roots:data.source_roots}));
  `);
  const oldColumns = ['day', 'provider', 'plan', 'usd_per_full_week', 'times_plan_price', 'stretches', 'proof'];
  assert.deepEqual(result.beforeColumns, oldColumns, 'an actual unmigrated seven-column store exists before the first B invocation');
  assert.deepEqual(result.afterColumns, [...oldColumns, 'has_unpriced', 'source_roots'], 'B adds the nullable coverage column');
  assert.deepEqual(result.oldRow, { ...result.before, has_unpriced: null, source_roots: null }, 'all old values survive; old coverage remains NULL/unknown, never []');
  assert.equal(result.newRow.day, '2026-11-14');
  assert.equal(result.newRow.source_roots, '[]', 'new default-only observation persists an explicit empty array');
  assert.deepEqual(result.source_roots, []);
}

export function offlineRemoteIdentity() {
  withHarness('b-offline-remote-identity', h => {
    const file = specFile(h), savedFile = path.join(h.store, 'run-keep/synthetic-remote.json');
    const legacy = { host: 'synthetic-physical-remote', generated_at: h.env.FIXTURE_NOW, since: '2026-11-01T00:00:00Z',
      days: 21, stats: {}, errors: [], accounts: {}, buckets: [], meters: [], events: [], sessions: [], meter_usage: [], meter_readings: [], meter_fields: [] };
    writeJSON(savedFile, legacy);
    const refused = invoke(h, ['add', 'synthetic-remote', '--file', file], 2);
    assert.match(refused.stderr, /scan synthetic-remote once before adding a root/);
    assert.equal(transport(h), '', 'legacy host strings never trigger an add-time SSH probe');
    assert.equal(fs.existsSync(path.join(h.store, 'source-roots.key')), false, 'refused add does not invent a key or retrofit identity');
    assert.deepEqual(readJSON(savedFile), legacy);

    const normal = h.collect(['synthetic-remote']);
    assert.equal(output(normal.scans['local.json']), 10, 'default-only local behavior is unchanged');
    assert.ok(!fs.readFileSync(path.join(h.store, 'fixture-audit.log'), 'utf8').includes('source-root identity preflight:'), 'M2 default-only scans perform no identity probes');
    assert.ok(transport(h).trim().split('\n').map(JSON.parse).every(call => !call.identity_probe));
    const saved = readJSON(savedFile);
    assert.match(saved.machine_id, /^[a-f0-9]{64}$/, 'only an ordinary answering scan establishes remote identity');
    const before = transport(h);
    invoke(h, ['add', 'synthetic-remote', '--file', file]);
    const root = JSON.parse(invoke(h, ['synthetic-remote']).stdout)[0];
    invoke(h, ['select', 'synthetic-remote', root.id, 'off']);
    invoke(h, ['select', 'synthetic-remote', root.id, 'on']);
    assert.equal(transport(h), before, 'add/list/select stay offline after identity is established');
    assert.equal(readJSON(path.join(h.store, 'source-roots.json')).machines['synthetic-remote'].machine_id, saved.machine_id);

    h.clearTrace();
    const matched = h.collect(['synthetic-remote', 'synthetic-alias']);
    assert.equal(matched.info.local_saved_only, false, 'an unrelated physical machine is not globally frozen');
    assert.equal(output(matched.scans['local.json']), 10);
    assert.ok(matched.info.hosts.every(row => row.files === 0), 'both aliases of the declared physical machine withhold fresh defaults');
    const probes = transport(h).slice(before.length).trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.equal(probes.length, 2, 'selected aliases use identity-only scan preflight');
    const key = fs.readFileSync(path.join(h.store, 'source-roots.key'));
    assert.equal(key.length, 32);
    for (const call of probes) {
      const input = Buffer.from(call.input, 'base64').toString('utf8');
      assert.ok(input.includes('gethostname') && input.includes('geteuid'));
      assert.ok(!input.includes('token_semantics') && !input.includes(h.manifest.root));
      assert.ok(!input.includes(key.toString('hex')));
      assert.equal(call.keyInEnvironment, false);
    }
    noFreshUsageReads(h, path.join(h.base, 'remote-home'));

    const settings = path.join(h.store, 'source-roots.json'), bytes = fs.readFileSync(settings);
    const keyFile = path.join(h.store, 'source-roots.key');
    fs.renameSync(keyFile, keyFile + '.held');
    try { invoke(h, ['synthetic-remote'], 2); assert.deepEqual(fs.readFileSync(settings), bytes); }
    finally { fs.renameSync(keyFile + '.held', keyFile); }
  });
}

export function aliasAndMeterPolicy() {
  withHarness('b-alias-meter-policy', h => {
    const first = h.collect(), local = first.scans['local.json'];
    // A prior saved alias observation of this physical machine is synthetic store
    // evidence, not a host-name retrofit at add time or a C content-reader call.
    writeJSON(path.join(h.store, 'run-keep/synthetic-remote.json'), local);
    invoke(h, ['add', 'synthetic-remote', '--file', specFile(h)]);
    assert.equal(transport(h), '', 'registration uses the saved machine_id without connecting');
    fs.writeFileSync(path.join(h.bin, 'usagemeter'), '#!/bin/sh\n: > "$SOURCE_ROOT_BASE/meter-called"\nexit 77\n', { mode: 0o755 });
    h.clearTrace();
    const result = h.evaluate(`
      import {sourceRootPolicy} from ${JSON.stringify(pathToFileURL(path.join(repository, 'src/source-roots.mjs')).href)};
      import {git,scan,AUDIT} from ${JSON.stringify(pathToFileURL(path.join(repository, 'src/collect.mjs')).href)};
      const hosts=['synthetic-remote','synthetic-alias'];
      const rootPolicy=sourceRootPolicy(process.env.WORTHIT_HOME,hosts);
      const pending=git({hosts,rootPolicy},()=>{});
      await scan({days:21,hosts,fresh:true,rootPolicy},()=>{});
      const answer=await pending;
      console.log(JSON.stringify({withheld:[...rootPolicy.withheld],unknown:[...rootPolicy.unknown],probes:rootPolicy.probes,answer,audit:AUDIT}));
    `);
    assert.ok(result.withheld.includes('local'), 'a declaration through another alias suppresses the matching local meter lane');
    assert.ok(result.withheld.includes('synthetic-remote'));
    assert.ok(result.withheld.includes('synthetic-alias'), 'a changed declared identity also withholds peers sharing that current identity');
    assert.ok(result.unknown.includes('synthetic-remote') && result.unknown.includes('synthetic-alias'));
    assert.equal(fs.existsSync(path.join(h.base, 'meter-called')), false, 'fresh meter sync never starts before/alongside the policy');
    assert.ok(!result.audit.some(line => /GET .*meter-lane|sync --no-publish|git -C /.test(line)));
    assert.ok(result.answer.coverage.sources.some(source => source.source === 'usagemeter' && source.answered === false), 'withheld meter lane retains truthful existing source coverage');
    const audited = result.audit.filter(line => line.includes('source-root identity preflight:'));
    assert.deepEqual(result.probes.map(probe => probe.machine), ['local', 'synthetic-remote', 'synthetic-alias'], 'M2 probes only local plus selected aliases');
    assert.equal(audited.length, 3, 'M2 one audit entry per actual probe, shared git/scan policy never duplicates lines');
    for (const target of ['local python3 -', 'ssh synthetic-remote "python3 -"', 'ssh synthetic-alias "python3 -"']) {
      assert.equal(audited.filter(line => line.includes('source-root identity preflight: ' + target + ' (')).length, 1);
    }
    const actual = transport(h).trim().split('\n').map(JSON.parse);
    assert.equal(actual.length, 2, 'M2 sharing the policy launches each selected SSH probe once');
    assert.ok(actual.every(call => call.identity_probe));
    noFreshUsageReads(h);
  });
}
