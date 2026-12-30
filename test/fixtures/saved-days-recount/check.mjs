// RFC 0009 (#208, #266): saved days from before a counting fix are marked and not compared; a day whose logs are all
// still there is recounted after a copy was made; a day that lost logs keeps its numbers; one command goes back.
// Everything is synthetic: real CLI runs over made-up logs in an isolated home, then an old store is written by hand.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { blocks, strip } from '../../../src/draw.mjs';
import { RULES, RULES_VERSION } from '../../../src/saved-days.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), support = path.join(root, 'test/support');
const read = f => JSON.parse(fs.readFileSync(f, 'utf8')), json = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.011, `${what}: ${a} is not ${b}`);

// One world per case: logs, a first run with the current code, then the store as an older worthit would have left it.
function world() {
  const iso = isolatedEnvironment(), store = path.join(iso.tmp, 'store');
  Object.assign(iso.env, { WORTHIT_HOME: store, NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });
  const cli = (args, extra = {}, status = 0) => {
    const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: iso.tmp, env: { ...iso.env, ...extra }, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 });
    assert.equal(r.status, status, `${args.join(' ')}\n${r.stderr || r.stdout}`);
    return status ? r.stderr : JSON.parse(r.stdout);
  };
  const lines = (f, rows) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
  const codexFile = (day, id = 'a') => path.join(iso.env.CODEX_HOME, `sessions/${day.replaceAll('-', '/')}/rollout-${day}-${id}.jsonl`);
  const codex = (day, id = 'a', hour = '12', model = 'gpt-6.1-sol', input = 100000, writes = 90000) => { const u = { input_tokens: input, cached_input_tokens: 0, cache_write_input_tokens: writes, output_tokens: 10000, reasoning_output_tokens: 0, total_tokens: input + 10000 };
    lines(codexFile(day, id), [{ timestamp: `${day}T${hour}:00:00Z`, type: 'session_meta', payload: { id: day + id } }, { timestamp: `${day}T${hour}:00:00Z`, type: 'turn_context', payload: { model } },
      { timestamp: `${day}T${hour}:00:01Z`, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: u, last_token_usage: u } } }]); };
  const claude = (day, model, id = model, output = 20000) => lines(path.join(iso.env.CLAUDE_CONFIG_DIR, `projects/p/${day}-${id}.jsonl`), [{ type: 'assistant', timestamp: `${day}T12:00:00Z`, sessionId: day + id, requestId: day + id, message: { id: day + id, model, usage: { input_tokens: 0, output_tokens: output } } }]);
  const db = fn => { const d = new DatabaseSync(path.join(store, 'worthit.db')); try { return fn(d); } finally { d.close(); } };
  const row = (day, provider) => db(d => { const r = d.prepare('SELECT * FROM day_provider WHERE day = ? AND provider = ?').get(day, provider); return r && { ...r }; });
  const scan = (extra, more = [], status = 0) => cli(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none', ...more], extra, status);
  const oldKeep = () => { const f = path.join(store, 'run-keep/local.json'), k = read(f); delete k.rules_version; delete k.compared_from; json(f, k); };      // as an older worthit writes it
  // What a store from before the fixes looks like: no stamps, Codex dollars with every cache write counted twice
  // (90K more input at $2 per million), and bridged alex usage still in the Claude Code rows.
  const age = () => {
    const history = read(path.join(store, 'history.json')), keep = path.join(store, 'run-keep/local.json'), saved = read(keep);
    db(d => {
      d.exec("UPDATE day_provider SET rules_version = NULL; UPDATE day_model SET rules_version = NULL; UPDATE day_provider SET api_usd = api_usd + 0.18 * requests WHERE provider = 'codex'; UPDATE day_model SET api_usd = api_usd + 0.18 WHERE provider = 'codex'");
      for (const a of d.prepare("SELECT * FROM day_provider WHERE provider = 'alex'").all()) d.prepare("UPDATE day_provider SET output_tokens = output_tokens + ?, requests = requests + ?, has_unpriced = NULL WHERE day = ? AND provider = 'claude'").run(a.output_tokens, a.requests, a.day);
      for (const a of d.prepare("SELECT * FROM day_model WHERE provider = 'alex'").all()) d.prepare("INSERT INTO day_model (day, model, provider, output_tokens, api_usd) VALUES (?, ?, 'claude', ?, 0)").run(a.day, a.model, a.output_tokens);
      // A day long outside the scan window, in the same old state.
      d.exec("INSERT INTO day_provider (day, provider, api_usd, output_tokens, requests) VALUES ('2026-09-20', 'codex', 700, 5000000, 90)");
    });
    for (const [day, h] of Object.entries(history.days)) h.usd = Math.round(db(d => d.prepare('SELECT SUM(api_usd) AS u FROM day_provider WHERE day = ?').get(day).u) + 5) ;
    history.days['2026-09-20'] = { out: 5000000, usd: 700, prs: 0, commits: 0 };
    json(path.join(store, 'history.json'), history);
    delete saved.rules_version; delete saved.compared_from; json(keep, saved);
  };
  return { ...iso, store, oldKeep, cli, codex, codexFile, claude, db, row, scan, age, history: () => read(path.join(store, 'history.json')).days, copy: path.join(store, 'days-before-recount.json') };
}
const TRUE_USD = 0.1 * 0.2 + 0.09 * 2.5 + 0.01 * 10;      // 10K ordinary input, 90K cache write, 10K output

const cases = {
  'a week that lost logs is a floor, also when newer usage is worth more (#329)'(w) {
    w.codex('2026-11-04'); w.codex('2026-11-10');
    const before = w.scan(); assert.notEqual(before.totals.api_value_change_pct, null, 'two whole weeks are compared');
    fs.rmSync(w.codexFile('2026-11-10')); w.codex('2026-11-10', 'b', '14'); w.codex('2026-11-10', 'c', '15');
    for (const run of ['the run that sees it', 'the next run']) { const D = w.scan();
      assert.deepEqual(D.machines_retained, [], run); assert.equal(D.totals.api_value_change_pct, null, run); assert.equal(D.totals.output_tokens_change_pct, null, run);
      assert.ok(D.warnings.some(x => /^this machine: earlier usage of 2026-11-10 codex is not in the logs any more \(this week is at least\)$/.test(x)), run); }
  },
  'whole days are recounted, others only marked, and restore goes back'(w) {
    for (const day of ['2026-11-04', '2026-11-05', '2026-11-10']) w.codex(day);
    w.codex('2026-11-05', 'b', '15'); w.claude('2026-11-10', 'claude-sonnet-5-5'); w.claude('2026-11-10', 'alex-large');
    w.scan(); const right = w.row('2026-11-04', 'codex');
    near(right.api_usd, TRUE_USD, 'the current rules'); assert.equal(right.rules_version, RULES_VERSION);
    w.age();
    const before = w.db(d => d.prepare('SELECT * FROM day_provider ORDER BY day, provider').all().map(r => ({ ...r }))), historyBefore = w.history();
    // 5 November loses one of its two logs before the next run; a new session on that day must not hide it.
    fs.rmSync(w.codexFile('2026-11-05', 'b')); w.codex('2026-11-05', 'c', '18'); w.codex('2026-11-05', 'd', '19');
    const D = w.scan();
    near(w.row('2026-11-04', 'codex').api_usd, TRUE_USD, '4 Nov is recounted'); assert.equal(w.row('2026-11-04', 'codex').rules_version, RULES_VERSION);
    near(w.row('2026-11-10', 'codex').api_usd, TRUE_USD, '10 Nov is recounted');
    assert.deepEqual([w.row('2026-11-10', 'claude').output_tokens, w.row('2026-11-10', 'claude').requests, w.row('2026-11-10', 'alex').output_tokens], [20000, 1, 20000], 'bridged usage is counted once, under alex');
    assert.equal(w.db(d => d.prepare("SELECT COUNT(*) AS n FROM day_model WHERE provider = 'claude' AND model LIKE 'alex%'").get().n), 0);
    const kept = before.find(r => r.day === '2026-11-05'), lost = w.row('2026-11-05', 'codex');
    assert.ok(lost.api_usd >= kept.api_usd && lost.output_tokens >= kept.output_tokens, 'a day that lost a log is never lowered'); assert.equal(lost.rules_version, null, 'it stays marked');
    assert.deepEqual([w.row('2026-09-20', 'codex').api_usd, w.row('2026-09-20', 'codex').rules_version], [700, null], 'a day without logs is only marked');
    assert.deepEqual([w.history()['2026-11-05'].usd >= historyBefore['2026-11-05'].usd, w.history()['2026-09-20'].usd], [true, 700]);

    assert.equal(w.history()['2026-11-04'].usd, 0, 'the history row follows its recounted day'); assert.ok(historyBefore['2026-11-04'].usd >= 5);

    // The report says which days, and why, in the JSON, on the screen and in `days`.
    const why = RULES.find(r => r.issue === 208).why;
    assert.deepEqual(D.saved_days.older, [{ tool: 'codex', why, days: 2, from: '2026-09-20', to: '2026-11-05' }]);
    assert.deepEqual(D.saved_days.recounted.map(x => [x.tool, x.days, x.from, x.to]), [['codex', 2, '2026-11-04', '2026-11-10'], ['claude', 1, '2026-11-10', '2026-11-10']]);
    const said = `Codex, 2 days between 2026-09-20 and 2026-11-05: older count, can be too high, not compared: ${why}.`;
    assert.ok(D.warnings.includes(said), JSON.stringify(D.warnings));
    const screen = blocks.Months(D).map(strip).join(' ').replace(/[│\s]+/g, ' ');
    assert.ok(screen.includes(said) && screen.includes('recounted from the logs') && screen.includes('worthit days restore'), screen); assert.match(screen, /~\$/);
    assert.equal(D.months.find(m => m.month === '2026-09').older_count_days, 1);
    assert.deepEqual(w.cli(['days', '--by', 'tool', '--group', 'month', '--tool', 'codex']).map(r => [r.period, r.older_count_days]), [['2026-09', 1], ['2026-11', 1]]);
    assert.deepEqual(w.cli(['days', '--since', '2026-11-04', '--until', '2026-11-04']).map(r => 'older_count_days' in r), [false]);

    // Another run: the lost log is still known, though the scan that showed it is gone.
    const again = w.scan(); assert.deepEqual(again.saved_days.older, D.saved_days.older); assert.deepEqual(again.saved_days.recounted, D.saved_days.recounted);
    assert.equal(w.row('2026-11-05', 'codex').api_usd, lost.api_usd);

    const copy = read(w.copy); assert.deepEqual(copy.day_provider.map(r => ({ ...r })).sort((a, b) => (a.day + a.provider < b.day + b.provider ? -1 : 1)), before, 'the copy holds every saved day as it was');
    assert.deepEqual(copy.history, historyBefore);
    const back = w.cli(['days', 'restore']); assert.equal(back.recount, 'off');
    for (const r of before.filter(r => r.day !== '2026-11-05')) assert.deepEqual(w.row(r.day, r.provider), r, `${r.day} ${r.provider} is back`);
    assert.equal(w.db(d => d.prepare("SELECT COUNT(*) AS n FROM day_model WHERE provider = 'claude' AND model LIKE 'alex%'").get().n), 1);
    for (const day of Object.keys(historyBefore)) assert.ok(w.history()[day].usd >= historyBefore[day].usd);
    const off = w.scan(); assert.deepEqual(w.row('2026-11-04', 'codex'), before.find(r => r.day === '2026-11-04'), 'later runs leave the days alone');
    assert.equal(off.saved_days.recount, 'off'); assert.equal(off.saved_days.older.find(x => x.tool === 'codex').days, 4); assert.deepEqual(off.saved_days.recounted, []);
    w.cli(['days', 'recount']); const on = w.scan(); near(w.row('2026-11-04', 'codex').api_usd, TRUE_USD, 'recounted again'); assert.deepEqual(on.saved_days.recounted.map(x => [x.tool, x.days, x.usd_before]), D.saved_days.recounted.map(x => [x.tool, x.days, x.usd_before]));
  },
  'a machine that did not answer stops every recount'(w) {
    w.codex('2026-11-04'); w.scan(); w.age(); const before = w.row('2026-11-04', 'codex');
    json(path.join(w.store, 'run-keep/box-b.json'), { ...read(path.join(w.store, 'run-keep/local.json')), host: 'box-b' });
    const D = w.scan(); assert.deepEqual(D.machines_left_out, ['box-b']);
    assert.deepEqual(w.row('2026-11-04', 'codex'), before); assert.equal(fs.existsSync(w.copy), false, 'nothing changed, so no copy');
    assert.equal(D.saved_days.older[0].days, 2);
  },
  'without a scan to compare with, only a day that adds up exactly is recounted'(w) {
    w.codex('2026-11-04'); w.codex('2026-11-05'); w.scan(); w.age(); const before = w.row('2026-11-05', 'codex');
    w.codex('2026-11-05', 'b', '15'); fs.rmSync(path.join(w.store, 'run-keep/local.json'));
    for (const run of [1, 2]) { w.scan(); near(w.row('2026-11-04', 'codex').api_usd, TRUE_USD, 'the logs give every saved number');
      const row = w.row('2026-11-05', 'codex'); assert.equal(row.rules_version, null, `run ${run}: another log on the day proves nothing about the ones before`); assert.ok(row.api_usd >= before.api_usd); }
    const from = () => read(path.join(w.store, 'run-keep/local.json')).compared_from, first = from(); assert.ok(first); w.scan(); assert.equal(from(), first, 'the scan remembers from when on it can be compared');
  },
  'a day that grew while a machine was missing is no proof later'(w) {
    w.codex('2026-11-04'); w.scan(); w.age(); const other = path.join(w.store, 'run-keep/box-b.json'), keep = path.join(w.store, 'run-keep/local.json');
    json(other, { ...read(keep), host: 'box-b' }); fs.rmSync(keep); fs.rmSync(w.codexFile('2026-11-04')); for (const id of ['c', 'd']) w.codex('2026-11-04', id, '18');
    w.scan(); assert.equal(w.row('2026-11-04', 'codex').output_tokens, 20000); fs.rmSync(other);
    for (const run of [1, 2]) { w.scan(); assert.equal(w.row('2026-11-04', 'codex').rules_version, null, `run ${run}: its first log is gone`); }
  },
  'a day whose Claude logs are gone keeps them, however much alex usage is left'(w) {
    w.claude('2026-11-10', 'claude-sonnet-5-5', 's', 400000); w.claude('2026-11-10', 'alex-large', 'a', 1000000); w.scan();
    w.db(d => d.exec('UPDATE day_provider SET rules_version = NULL; UPDATE day_model SET rules_version = NULL'));
    const before = w.row('2026-11-10', 'claude'), history = w.history()['2026-11-10'];
    fs.rmSync(path.join(w.env.CLAUDE_CONFIG_DIR, 'projects/p/2026-11-10-s.jsonl')); fs.rmSync(path.join(w.store, 'run-keep/local.json'));
    for (const run of [1, 2, 3]) { w.scan(); assert.deepEqual(w.row('2026-11-10', 'claude'), before, `run ${run}`); assert.deepEqual(w.history()['2026-11-10'], history); }
  },
  'a lost dear log is not hidden by a cheap one with the same tokens out'(w) {
    w.codex('2026-11-04', 'a', '10'); w.codex('2026-11-04', 'b', '12', 'gpt-6.1-sol', 250000, 0); w.scan(); w.age(); const before = w.row('2026-11-04', 'codex');
    fs.rmSync(w.codexFile('2026-11-04', 'b')); w.codex('2026-11-04', 'c', '14', 'gpt-6.1-sol', 1000, 0); fs.rmSync(path.join(w.store, 'run-keep/local.json'));
    for (const run of [1, 2, 3]) { w.scan(); assert.deepEqual(w.row('2026-11-04', 'codex'), before, `run ${run}`); }
  },
  'a longer look back recounts an older day on its first run, unless a log of it is gone'(w) {
    w.codex('2026-10-15'); w.codex('2026-10-16'); w.codex('2026-10-16', 'b', '15'); w.codex('2026-11-10'); w.scan({}, ['--days', '45']); w.age(); w.scan(); w.oldKeep();
    assert.equal(w.row('2026-10-15', 'codex').rules_version, null, 'a normal run does not reach it');
    const before = w.row('2026-10-16', 'codex'); fs.rmSync(w.codexFile('2026-10-16', 'b')); w.codex('2026-10-16', 'c', '18'); w.codex('2026-10-16', 'd', '19');
    for (const run of [1, 2]) { w.scan({}, ['--days', '45']); near(w.row('2026-10-15', 'codex').api_usd, TRUE_USD, `run ${run}`); const row = w.row('2026-10-16', 'codex'); assert.equal(row.rules_version, null); assert.ok(row.api_usd >= before.api_usd); }
  },
  'a run that stops halfway leaves the saved days agreeing with each other'(w) {
    w.codex('2026-11-04'); w.scan(); w.age(); const before = w.row('2026-11-04', 'codex'), history = w.history();
    w.db(d => d.exec("CREATE TRIGGER stop BEFORE INSERT ON meta WHEN NEW.k = 'recounted' BEGIN SELECT RAISE(ABORT, 'disk full'); END"));
    assert.match(w.scan({}, [], 1), /disk full/); assert.deepEqual(w.row('2026-11-04', 'codex'), before); assert.deepEqual(w.history()['2026-11-04'], history['2026-11-04']);
    assert.match(w.cli(['days', 'restore'], {}, 2), /nothing to go back to/);
    w.db(d => d.exec('DROP TRIGGER stop')); w.scan(); near(w.row('2026-11-04', 'codex').api_usd, TRUE_USD, 'the next run does it'); const right = w.history()['2026-11-04'];
    // Stopped after the database, before history.json: the next run finishes it, though that run may not recount.
    json(path.join(w.store, 'history.json'), { days: history }); w.db(d => { const m = JSON.parse(d.prepare("SELECT v FROM meta WHERE k = 'recounted'").get().v); d.prepare("UPDATE meta SET v = ? WHERE k = 'recounted'").run(JSON.stringify({ ...m, history: { '2026-11-04': { out: right.out, usd: right.usd } } })); });
    json(path.join(w.store, 'run-keep/box-b.json'), { ...read(path.join(w.store, 'run-keep/local.json')), host: 'box-b' }); w.scan();
    assert.deepEqual(w.history()['2026-11-04'], right); assert.equal('history' in JSON.parse(w.db(d => d.prepare("SELECT v FROM meta WHERE k = 'recounted'").get().v)), false);
  },
  'restore gives back each recounted row as it was last, and touches no other'(w) {
    w.codex('2026-11-04'); w.codex('2026-11-05'); w.claude('2026-11-06', 'claude-sonnet-5-5'); w.scan(); w.age();
    fs.rmSync(w.codexFile('2026-11-05')); w.scan();                                                         // 4 November is recounted, 5 November lost its log
    w.claude('2026-11-06', 'claude-nova-9'); w.scan(); const other = w.row('2026-11-06', 'claude'); assert.equal(other.has_unpriced, 1);
    w.db(d => d.exec("UPDATE day_provider SET api_usd = 0.53 WHERE day = '2026-11-05'")); w.codex('2026-11-05'); const f = path.join(w.store, 'run-keep/local.json'), k = read(f); delete k.lost_units; json(f, k);
    w.scan(); near(w.row('2026-11-05', 'codex').api_usd, TRUE_USD, '5 November is recounted later');
    w.cli(['days', 'restore']); assert.deepEqual(w.row('2026-11-06', 'claude'), other, 'a day that was never recounted'); near(w.row('2026-11-05', 'codex').api_usd, 0.53, 'as it was just before its recount'); near(w.row('2026-11-04', 'codex').api_usd, TRUE_USD + 0.18, '4 November');
    assert.match(w.cli(['days', 'restore'], {}, 2), /nothing to go back to/);
  },
  'each reason is the one that applied, with the number that changed'(w) {
    const [cache, moved] = [208, 266].map(i => RULES.find(r => r.issue === i).why), priced = 'every model used on those days has a price now';
    w.codex('2026-11-10', 's', '12', 'gpt-6.1-sol', 10000, 0); w.codex('2026-11-10', 'x', '13', 'alex-large', 10000, 0); w.codex('2026-11-04'); w.scan();
    w.db(d => d.exec("UPDATE day_provider SET rules_version = NULL WHERE provider = 'codex'; UPDATE day_provider SET output_tokens = 20000, requests = 2 WHERE day = '2026-11-10' AND provider = 'codex'; UPDATE day_provider SET has_unpriced = 1, api_usd = 0 WHERE day = '2026-11-04'")); w.oldKeep();
    const D = w.scan(), by = Object.fromEntries(D.saved_days.recounted.map(x => [x.from + x.why, x])); assert.deepEqual(Object.keys(by).sort(), ['2026-11-04' + cache, '2026-11-04' + priced, '2026-11-10' + moved].sort());
    assert.match(D.warnings.join('\n'), /on 2026-11-10: recounted from the logs, 20,000 output tokens is now 10,000 output tokens: requests answered by alex/); assert.match(D.warnings.join('\n'), /on 2026-11-04: recounted from the logs, \$0\.00 is now \$0\.3[45]: every model/);
  },
  'a UTC day that is older only in the view by model is named'(w) {
    const tz = { TZ: 'America/Sao_Paulo' }; for (const [day, id, hour] of [['2026-11-03', 'a', '15'], ['2026-11-03', 'b', '18'], ['2026-11-04', 'a', '15']]) w.codex(day, id, hour);
    w.scan(tz); w.db(d => d.exec('UPDATE day_provider SET rules_version = NULL, api_usd = api_usd + 0.18 * requests; UPDATE day_model SET rules_version = NULL')); w.oldKeep(); fs.rmSync(w.codexFile('2026-11-03', 'b'));
    const D = w.scan(tz); assert.equal(w.row('2026-11-04', 'codex').rules_version, RULES_VERSION);
    assert.deepEqual(D.saved_days.older.map(x => [x.from, x.to, x.view]), [['2026-11-03', '2026-11-03', undefined], ['2026-11-04', '2026-11-04', 'by_model']]); assert.match(D.warnings.join('\n'), /on 2026-11-04: older count in the view by model \(UTC days\)/);
  },
  'an older count is never called at least, and an older week never loses the record for lowest cost'(w) {
    w.codex('2026-11-04'); w.scan(); w.db(d => d.exec('UPDATE day_provider SET rules_version = NULL, has_unpriced = 1'));
    const said = args => spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'days', ...args], { cwd: w.tmp, env: w.env, encoding: 'utf8' }).stderr; assert.match(said([]), /older_count_days/); assert.doesNotMatch(said([]), /at least/);
    const history = { days: {} }; for (let i = 0; i < 14; i++) { const day = new Date(Date.UTC(2026, 9, 21 + i)).toISOString().slice(0, 10); history.days[day] = { out: 1000, usd: { 0: 500, 7: 300 }[i] || 0, prs: i % 7 ? 0 : 10, commits: 0 }; }
    const bests = stamp => { json(path.join(w.store, 'history.json'), history); w.db(d => d.exec(`DELETE FROM day_provider; DELETE FROM day_model; INSERT INTO day_provider (day, provider, api_usd, output_tokens, requests, has_unpriced, rules_version) VALUES ('2026-10-28', 'codex', 300, 1000, 1, 0, ${stamp}), ('2026-10-21', 'codex', 500, 1000, 1, 0, 2)`));
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { buildData } from ${JSON.stringify(path.join(root, 'src/collect.mjs'))}; const now = Date.parse('2026-11-14T12:00:00Z'), prs = Array.from({ length: 10 }, (_, i) => now - 1000 * (i + 1));
        const D = buildData({ prices: { plan_usd_per_week: { claude: 46, codex: 46, google: 58 } }, activity: [{ hour: '2026-11-10T12', provider: 'codex', output: 50000, requests: 1, usd: 200, has_unpriced: 0, unpriced_output: 0, cache_read: 0, input_uncached: 0 }], model_days: [], project_activity: [], this_week: {}, hosts: { local: {} }, history_since: '2026-10-24T12:00:00Z' },
          { coverage: { prs: true, commits: true, sources: [] }, prs, kinds: prs.map(t => [t, 'feat']), commits: [], repos: 1, src: { github: 10, meter: 0 }, project_prs: [], windowEnd: now }, { days: 21, hosts: [] }, { counts: {}, hosts: [], left_out: [], retained: [], retired: [], retirement: [], retirement_conflicts: [], source_roots: [] }); console.log(JSON.stringify(D.game.personal_bests));`], { cwd: w.tmp, env: w.env, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').at(-1)); };
    assert.ok(bests(2).includes('lowest cost per PR')); assert.ok(!bests('NULL').includes('lowest cost per PR'), 'the older week may have cost less');
  },
  'the unpriced mark goes only when every record of the day has a price'(w) {
    w.claude('2026-11-04', 'claude-sonnet-5-5'); w.claude('2026-11-05', 'claude-sonnet-5-5'); w.claude('2026-11-05', 'claude-nova-9');
    w.scan(); assert.equal(w.row('2026-11-05', 'claude').has_unpriced, 1);
    w.db(d => d.exec("UPDATE day_provider SET has_unpriced = 1, api_usd = 0 WHERE day = '2026-11-04'; UPDATE day_model SET has_unpriced = 1, api_usd = 0 WHERE day = '2026-11-04'"));
    const D = w.scan();
    assert.deepEqual([w.row('2026-11-04', 'claude').has_unpriced, w.row('2026-11-05', 'claude').has_unpriced], [0, 1]); near(w.row('2026-11-04', 'claude').api_usd, 0.2, 'priced now');
    assert.equal(w.db(d => d.prepare("SELECT has_unpriced AS f FROM day_model WHERE day = '2026-11-04'").get().f), 0);
    assert.match(D.warnings.join('\n'), /Claude Code, 1 day on 2026-11-04: recounted from the logs, \$0\.00 is now \$0\.20: every model used on those days has a price now/);
  },
  'a day that only grew is not called a correction'(w) {
    w.codex('2026-11-04'); w.scan(); w.db(d => d.exec("UPDATE day_provider SET rules_version = NULL, api_usd = api_usd / 2, output_tokens = 5000")); json(path.join(w.store, 'history.json'), { days: { '2026-11-04': { out: 5000, usd: 0, prs: 0, commits: 0 } } }); w.db(d => d.exec("UPDATE day_model SET rules_version = NULL")); w.oldKeep();
    const D = w.scan(); near(w.row('2026-11-04', 'codex').api_usd, TRUE_USD, 'the day is whole'); assert.equal(w.row('2026-11-04', 'codex').rules_version, RULES_VERSION);
    assert.deepEqual([D.saved_days.older, D.saved_days.recounted], [[], []]);
  },
  'logs that come back end the loss, logs that stay away do not'(w) {
    const units = () => read(path.join(w.store, 'run-keep/local.json')).lost_units, gone = D => /is not in the logs any more/.test(D.warnings.join('\n'));
    w.codex('2026-11-10', 'a'); w.codex('2026-11-10', 'b'); assert.equal(gone(w.scan()), false);
    const f = w.codexFile('2026-11-10', 'b'), text = fs.readFileSync(f); fs.rmSync(f); w.scan(); assert.deepEqual(units(), [{ day: '2026-11-10', provider: 'codex', whole: true }], 'the saved scan stands in, whole');
    w.scan(); assert.equal(units().length, 1, 'still away'); fs.writeFileSync(f, text); assert.equal(gone(w.scan()), false); assert.equal(units(), undefined, 'back, all of it');
    // Lost again, and this time new usage came in between: no scan holds both, so the loss stays although the log is back.
    fs.rmSync(f); w.codex('2026-11-10', 'c', '13', undefined, 5000, 5000); w.scan(); assert.equal(units()[0].whole, undefined); fs.writeFileSync(f, text); w.scan(); assert.equal(units().length, 1, 'not provable');
  },
  'a store with nothing wrong is left alone'(w) {
    w.codex('2026-11-04'); w.claude('2026-11-05', 'claude-sonnet-5-5'); w.scan(); const D = w.scan();
    assert.deepEqual(D.saved_days, { older: [], recounted: [], copy: null, recount: 'on' }); assert.equal(fs.existsSync(w.copy), false);
    assert.doesNotMatch(D.warnings.join('\n'), /older count|recounted/); assert.match(w.cli(['days', 'restore'], {}, 2), /nothing to go back to/);
  },
};
assert.equal(Number(/^RULES_VERSION = (\d+)$/m.exec(fs.readFileSync(path.join(root, 'core/extract_usage.py'), 'utf8'))[1]), RULES_VERSION, 'the extractor and rules.json agree');
assert.equal(Math.max(...RULES.map(r => r.version)), RULES_VERSION);
{ // omp and dsh usage has no session: an hour that lost usage is a lost day, also when another hour grew.
  const at = h => Date.parse(`2026-11-04T${h}:00:00Z`), row = (h, out) => [1, at(h), 'omp', 'some-model', 0, 0, 0, out, 0, 1, null], scan = rows => ({ since: '2026-10-25T00:00:00', buckets: [], meter_usage: rows });
  const iso = isolatedEnvironment(), lost = (a, b) => { const r = spawnSync(iso.python, ['-c', "import json, sys; sys.path.insert(0, sys.argv[1]); from merge_scans import lost_units; a, b = json.load(sys.stdin); print(json.dumps(sorted(lost_units(a, b))))", path.join(root, 'core')], { env: iso.env, input: JSON.stringify([a, b]), encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  try { assert.deepEqual(lost(scan([row(12, 100), row(13, 100)]), scan([row(12, 100), row(14, 900)])), [['2026-11-04', 'omp']]); assert.deepEqual(lost(scan([row(12, 100)]), scan([row(12, 150)])), []); } finally { iso.cleanup(); }
}
// Every case has its own home, so they run side by side: this file starts itself once per case, a few at a time.
const names = Object.keys(cases), only = process.argv[2];
if (only) { const w = world(); try { cases[only](w); console.log(`saved-days-recount: ${only}: PASS`); } catch (e) { console.error(`${only}: ${e.message}\n${String(e.stack).split('\n').filter(l => l.includes('check.mjs')).slice(0, 2).join('\n')}`); process.exitCode = 1; } finally { w.cleanup(); } }
else {
  const failed = [], queue = [...names], one = name => new Promise(done => { const c = spawn(process.execPath, [import.meta.filename, name], { stdio: ['ignore', 'inherit', 'pipe'] }); let err = ''; c.stderr.on('data', x => { err += x; }); c.on('close', code => { if (code !== 0) failed.push(err || `${name}: exit ${code}`); done(); }); });
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await one(queue.shift()); }));
  assert.equal(failed.length, 0, '\n' + failed.join('\n'));
}
