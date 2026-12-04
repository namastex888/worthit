// Issue #173: an Antigravity conversation's workspace folder comes from conversation_summaries.db
// (workspace_uris, a JSON list of file:// URIs). Usage of a conversation with a folder gets the
// folder's project; a conversation without one stays no_folder_read. All data is synthetic.
// PR #186 review: the folder never crosses SSH, the live database is never opened or locked,
// an unavailable summaries database is a classified project-attribution warning (never a scan error),
// a malformed or undecodable row never stops a root, and branchless Antigravity project usage never
// erases a delivery lead.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';
import { buildProjects } from '../../../src/projects.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, bin, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const jsonl = (f, rows) => write(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const sum = (rows, k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
// Every case runs, so a red run names each one that fails.
let failures = 0;
const test = (name, fn) => { try { fn(); console.log('case ' + name + ': PASS'); } catch (e) { failures++; console.error('case ' + name + ': FAIL: ' + e.message.split('\n')[0]); } };
const transcript = (base, sid) => path.join(base, 'brain', sid, '.system_generated/logs/transcript.jsonl');
const step = (hour, output) => ({ created_at: `2026-11-13T${hour}:30:00Z`, model: 'gemini-4-carbon', input_tokens: 100, output_tokens: output });
const listing = dir => fs.readdirSync(dir).sort();
const bytes = f => fs.readFileSync(f).toString('base64');

// The workspace folder carries a marker that must never leave the scanner: not on stderr, not in an audit log.
const marker = 'wt-private-marker-5b1e';
const checkout = name => {
  const folder = path.join(tmp, marker, name, 'acme app');
  write(path.join(folder, '.git/config'), '[remote "origin"]\n url = https://github.com/acme/app-api.git\n');
  return folder;
};
const folder = checkout('local');
const uri = f => JSON.stringify([pathToFileURL(f).href]);

// One scanner run in its own synthetic home.
const scan = (scanHome, extra = {}) => {
  const r = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
    cwd: tmp, env: { ...env, HOME: scanHome, WORTHIT_PROGRESS: '1', ...extra }, encoding: 'utf8', maxBuffer: 16 << 20,
  });
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  return { s, stderr: r.stderr, stdout: r.stdout, rows: sid => s.buckets.filter(b => b.provider === 'antigravity' && b.session === sid) };
};
const leftovers = () => fs.readdirSync(tmp).filter(n => n.startsWith('worthit-agy-'));
const noWarning = r => assert.equal(r.s.stats.project_attribution_warnings, undefined, 'a readable summaries copy gives no project-attribution warning');

try {
  const agy = path.join(home, '.gemini/antigravity-cli');
  jsonl(transcript(agy, 'conv-with-folder'), [step('10', 300000), step('11', 200000)]);
  jsonl(transcript(agy, 'conv-no-folder'), [step('12', 100000)]);
  jsonl(transcript(agy, 'conv-no-row'), [step('12', 50000)]);
  writeAgySummaries(agy, [['conv-with-folder', uri(folder)], ['conv-no-folder', '[]']]);
  assert.ok(pathToFileURL(folder).href.includes('%20'), 'the synthetic URI is percent-encoded');
  const db = path.join(agy, 'conversation_summaries.db');

  test('per-conversation project, path-free progress', () => {
    const before = { list: listing(agy), db: bytes(db) };
    const r = scan(home);
    assert.deepEqual(r.s.errors, []);
    noWarning(r);
    assert.equal(r.rows('conv-with-folder').length, 2);
    for (const b of r.rows('conv-with-folder')) {
      assert.equal(b.project, 'github.com/acme/app-api', 'a conversation with a folder gets that folder\'s project');
      assert.equal(b.project_why, null);
      assert.equal(b.branch, null, 'the branch is never inferred from the folder');
    }
    assert.equal(sum(r.rows('conv-with-folder'), 'output'), 500000);
    for (const sid of ['conv-no-folder', 'conv-no-row']) {
      assert.equal(r.rows(sid).length, 1);
      assert.equal(r.rows(sid)[0].project, null);
      assert.equal(r.rows(sid)[0].project_why, 'no_folder_read', 'an empty list or an absent row stays no_folder_read');
    }
    // The database is named by a fixed tool-relative label, never by its absolute path.
    assert.match(r.stderr, /\tantigravity\t0\t0\t~\/\.gemini\/antigravity-cli\/conversation_summaries\.db\n/);
    assert.ok(!r.stderr.includes(db), 'the absolute summaries path never reaches stderr');
    // Repository metadata reads for an Antigravity folder are reported without a path.
    const repo = r.stderr.split('\n').filter(l => l.split('\t')[1] === 'repository');
    assert.ok(repo.length >= 1, 'repository metadata reads are still reported');
    for (const l of repo) assert.ok(!l.includes('/' + marker) && !l.includes(tmp), `repository metadata line is path-free: ${l}`);
    for (const secret of [marker, 'fixture-secret', folder, 'acme%20app']) {
      assert.ok(!r.stdout.includes(secret), `scan output must not carry ${secret}`);
      assert.ok(!r.stderr.includes(secret), `scan stderr must not carry ${secret}`);
    }
    // The live database is never written next to, and its bytes stay the same; no copy is left behind.
    assert.deepEqual(listing(agy), before.list);
    assert.equal(bytes(db), before.db);
    assert.deepEqual(leftovers(), []);
  });

  test('local run: project row and audit log', () => {
    const out = path.join(tmp, 'out'); fs.mkdirSync(out);
    const run = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
      cwd: out, env, encoding: 'utf8', maxBuffer: 16 << 20,
    });
    assert.equal(run.status, 0, run.stderr);
    const d = JSON.parse(run.stdout);
    const row = d.projects.rows.find(p => p.project === 'github.com/acme/app-api');
    assert.ok(row, 'Antigravity usage gets a project row');
    assert.equal(row.output_tokens, 500000);
    assert.ok(row.api_value_usd > 0);
    assert.ok(d.projects.no_repository.why_usd.no_folder_read > 0, 'the folderless conversation stays under no_folder_read');
    const log = fs.readFileSync(d.audit_log, 'utf8');
    assert.match(log, /  read\s+~\/\.gemini\/antigravity-cli\/conversation_summaries\.db/, 'audit log records the summaries database read');
    assert.match(log, /\(repository metadata\)/, 'audit log records the repository metadata reads');
    assert.ok(!log.includes(marker), 'audit log carries no workspace path');
  });

  test('remote run: nothing private crosses SSH', () => {
    const remoteHome = path.join(tmp, 'remote-home'), remoteAgy = path.join(remoteHome, '.gemini/antigravity');
    const remoteFolder = checkout('remote');
    jsonl(transcript(remoteAgy, 'conv-remote'), [step('11', 250000)]);
    writeAgySummaries(remoteAgy, [['conv-remote', uri(remoteFolder)]]);
    const stderrFile = path.join(tmp, 'remote-stderr.txt');
    const localHome = path.join(tmp, 'local-home'); fs.mkdirSync(path.join(localHome, '.ssh'), { recursive: true });
    fs.writeFileSync(path.join(localHome, '.ssh/config'), 'Host box-b\n  HostName box-b.invalid\n');
    fs.writeFileSync(path.join(bin, 'ssh'), `#!${process.execPath}
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
let script = '';
process.stdin.on('data', c => { script += c; });
process.stdin.on('end', () => {
  const r = spawnSync(${JSON.stringify(python)}, ['-', '21'], {
    input: script, encoding: 'utf8', maxBuffer: 16 << 20,
    env: { ...process.env, WORTHIT_PROGRESS: '1', FIXTURE_MACHINE: 'box-b', HOME: ${JSON.stringify(remoteHome)}, WORTHIT_HOME: ${JSON.stringify(path.join(tmp, 'remote-store'))} },
  });
  fs.writeFileSync(${JSON.stringify(stderrFile)}, r.stderr || '');
  process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || ''); process.exit(r.status ?? 1);
});`, { mode: 0o755 });
    const out = path.join(tmp, 'out-remote'); fs.mkdirSync(out);
    const run = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], {
      cwd: out, env: { ...env, HOME: localHome, CLAUDE_CONFIG_DIR: path.join(localHome, '.claude'), CODEX_HOME: path.join(localHome, '.codex'), METER_STATE_DIR: path.join(localHome, '.meter'), WORTHIT_HOME: path.join(tmp, 'store-remote') },
      encoding: 'utf8', maxBuffer: 16 << 20,
    });
    assert.equal(run.status, 0, run.stderr);
    const d = JSON.parse(run.stdout);
    assert.equal(d.projects.rows.find(p => p.project === 'github.com/acme/app-api')?.output_tokens, 250000, 'the remote conversation resolves on its own machine');
    const remoteStderr = fs.readFileSync(stderrFile, 'utf8');
    assert.match(remoteStderr, /~\/\.gemini\/antigravity\/conversation_summaries\.db/);
    assert.match(remoteStderr, /\trepository\t/, 'the remote scanner still reports its metadata reads');
    for (const secret of [marker, remoteFolder, path.join(remoteAgy, 'conversation_summaries.db')]) assert.ok(!remoteStderr.includes(secret), `remote stderr must not carry ${secret}`);
    const log = fs.readFileSync(d.audit_log, 'utf8');
    assert.ok(log.includes('box-b:~/.gemini/antigravity/conversation_summaries.db'), 'the remote audit names the database by its label');
    assert.ok(!log.includes(marker), 'the remote audit carries no workspace path');
  });

  test('a locked live database is never waited on', () => {
    const lockHome = path.join(tmp, 'home-lock'), base = path.join(lockHome, '.gemini/antigravity-cli');
    jsonl(transcript(base, 'conv-lock'), [step('10', 1000)]);
    writeAgySummaries(base, [['conv-lock', uri(folder)]]);
    const writer = new DatabaseSync(path.join(base, 'conversation_summaries.db'));
    writer.exec('BEGIN EXCLUSIVE');
    const before = listing(base);
    try {
      const started = Date.now();
      const r = scan(lockHome);
      assert.deepEqual(r.s.errors, [], 'reading a private copy takes no lock on the original');
      noWarning(r);
      assert.equal(r.rows('conv-lock')[0].project, 'github.com/acme/app-api');
      assert.ok(Date.now() - started < 8000, 'the scanner does not wait on the writer');
      assert.deepEqual(listing(base), before, 'nothing is written next to the live database');
    } finally { writer.exec('ROLLBACK'); writer.close(); }
    assert.deepEqual(leftovers(), []);
  });

  test('WAL sidecars are copied, never touched', () => {
    const walHome = path.join(tmp, 'home-wal'), base = path.join(walHome, '.gemini/antigravity-cli');
    jsonl(transcript(base, 'conv-wal'), [step('10', 1000)]);
    writeAgySummaries(base, []);
    const writer = new DatabaseSync(path.join(base, 'conversation_summaries.db'));
    try {
      writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
      writer.prepare('INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)').run('conv-wal', uri(folder));
      const before = Object.fromEntries(listing(base).map(n => [n, fs.statSync(path.join(base, n)).isFile() ? bytes(path.join(base, n)) : null]));
      assert.ok(before['conversation_summaries.db-wal'] && 'conversation_summaries.db-shm' in before, 'the writer keeps WAL sidecars');
      const r = scan(walHome);
      assert.deepEqual(r.s.errors, []);
      noWarning(r);
      assert.equal(r.rows('conv-wal')[0].project, 'github.com/acme/app-api', 'rows still in the WAL are read from the copy');
      const after = Object.fromEntries(listing(base).map(n => [n, fs.statSync(path.join(base, n)).isFile() ? bytes(path.join(base, n)) : null]));
      assert.deepEqual(after, before, 'the database and its sidecars are unchanged');
    } finally { writer.close(); }
    assert.deepEqual(leftovers(), []);
  });

  // Each case: a root with a recent transcript and a summaries file in a given state.
  const errorCase = (name, setup) => {
    const caseHome = path.join(tmp, 'home-' + name), base = path.join(caseHome, '.gemini/antigravity-cli');
    jsonl(transcript(base, 'conv-x'), [step('10', 7000)]);
    setup(base, path.join(base, 'conversation_summaries.db'));
    const r = scan(caseHome);
    assert.equal(r.rows('conv-x').length, 1, 'transcript usage is still counted');
    assert.equal(r.rows('conv-x')[0].output, 7000);
    assert.equal(r.rows('conv-x')[0].project_why, 'no_folder_read');
    assert.deepEqual(leftovers(), []);
    // The summaries database is not a usage source: never a scan error, only a project-attribution warning.
    assert.deepEqual(r.s.errors, [], 'an unavailable summaries database is not a scan error');
    assert.equal(r.s.error_count, 0);
    const db = path.join(base, 'conversation_summaries.db');
    assert.ok(!r.stdout.includes(db) && !r.stderr.includes(db), 'the warning carries no path');
    return r.s.stats.project_attribution_warnings;
  };
  const noTable = (_, f) => { const d = new DatabaseSync(f); d.exec('CREATE TABLE other (x text)'); d.close(); };
  test('absent summaries file is a missing_file project warning', () => {
    assert.deepEqual(errorCase('absent', () => {}), { missing_file: 1 });
  });
  test('missing table is a missing_table project warning', () => {
    assert.deepEqual(errorCase('no-table', noTable), { missing_table: 1 });
  });
  test('unknown layout is an unknown_layout project warning', () => {
    assert.deepEqual(errorCase('no-column', (_, f) => { const d = new DatabaseSync(f); d.exec('CREATE TABLE conversation_summaries (conversation_id text, title text)'); d.close(); }), { unknown_layout: 1 });
  });
  test('corrupt file is a read_failed project warning', () => {
    assert.deepEqual(errorCase('corrupt', (_, f) => fs.writeFileSync(f, 'not a database '.repeat(512))), { read_failed: 1 });
  });

  test('malformed rows are skipped one by one, later roots still read', () => {
    const caseHome = path.join(tmp, 'home-malformed');
    const cli = path.join(caseHome, '.gemini/antigravity-cli'), ide = path.join(caseHome, '.gemini/antigravity');
    const bad = { 'conv-deep': '['.repeat(100000) + ']'.repeat(100000), 'conv-broken': '["file:///x"', 'conv-object': '{"a": 1}',
      'conv-numbers': '[1, null, {"u": "file:///x"}]', 'conv-remote-uri': '["file://elsewhere/x", "https://example.invalid/x"]', 'conv-nul': JSON.stringify(['file:///x%00y']) };
    for (const sid of [...Object.keys(bad), 'conv-good']) jsonl(transcript(cli, sid), [step('10', 1000)]);
    jsonl(transcript(ide, 'conv-ide'), [step('11', 2000)]);
    jsonl(transcript(cli, 'conv-bad-utf8'), [step('10', 1000)]);
    writeAgySummaries(cli, Object.entries(bad));
    // TEXT cells that are not UTF-8 (in either column), stored before the valid row.
    const raw = new DatabaseSync(path.join(cli, 'conversation_summaries.db'));
    const hex = s => Buffer.from(s, 'latin1').toString('hex');
    raw.exec(`INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES ('conv-bad-utf8', CAST(X'${hex('["file:///x\xff"]')}' AS TEXT))`);
    raw.exec(`INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (CAST(X'${hex('conv-\xfe')}' AS TEXT), '${uri(folder).replace(/'/g, "''")}')`);
    raw.close();
    writeAgySummaries(cli, [['conv-good', uri(folder)]]);
    writeAgySummaries(ide, [['conv-ide', uri(folder)]]);
    const r = scan(caseHome);
    assert.deepEqual(r.s.errors, [], 'a malformed row is not a scan error and never abandons the reader');
    noWarning(r);
    assert.equal(r.rows('conv-good')[0].project, 'github.com/acme/app-api', 'a good row after malformed ones still resolves');
    assert.equal(r.rows('conv-ide')[0].project, 'github.com/acme/app-api', 'the later root is still read');
    for (const sid of [...Object.keys(bad), 'conv-bad-utf8']) {
      assert.equal(r.rows(sid).length, 1, `${sid} usage is still counted`);
      assert.equal(r.rows(sid)[0].project_why, 'no_folder_read', `${sid} stays no_folder_read`);
    }
    assert.deepEqual(leftovers(), []);
  });

  test('branchless Antigravity project usage keeps both delivery leads', () => {
    const project = 'github.com/acme/app-api', sha = n => n.toString(16).padStart(40, '0');
    const start = Date.parse('2026-11-07T12:00:00Z'), end = Date.parse('2026-11-14T12:00:00Z');
    const record = n => ({ key: `${project}#${n}`, project, host: 'github.com', forge: 'github', number: n, title: 'feat: synthetic feature', branch: `feat/item-${n}`,
      same_repository: true, head_sha: sha(n), opened_at: '2026-11-08T12:00:00Z', merged_ms: Date.parse('2026-11-13T23:30:00Z'), commits: [{ sha: sha(n) }],
      completeness: { metadata: true, commits: true, parents: true, diffs: true }, reasons: [], base_ancestors: [sha(999)],
      lineage: [{ sha: sha(n), parents: [sha(999)], committed_at: '2026-11-08T12:00:00Z', files_complete: true, files: [{ path: 'src/app.mjs', old_path: 'src/app.mjs' }] }] });
    const records = [record(1), record(2)];
    const g = { coverage: { prs: true }, prs: records.map(r => r.merged_ms), project_prs: records.map(({ key, merged_ms }) => ({ key, merged_ms })), delivery_evidence: records };
    const usage = (provider, model, branch, usd, extra = {}) => ({ hour: '2026-11-12T12', provider, model, project, project_why: null, branch, cost_complete: true, output: 100, requests: 1, usd, ...extra });
    const linked = [usage('codex', 'model-a', 'feat/item-1', 20), usage('claude', 'model-b', 'feat/item-2', 30)];
    const agyRow = usage('antigravity', 'gemini-4-carbon', null, 50);
    const now = buildProjects([...linked, agyRow], g, true, start, end);
    // v0.56.0: the same conversation had no project and was covered as no_folder_read.
    const before = buildProjects([...linked, { ...agyRow, project: null, project_why: 'no_folder_read' }], g, true, start, end);
    assert.deepEqual(now.delivery, before.delivery, 'delivery output is exactly what it was before the folder was read');
    const lead = n => now.delivery.deliveries.find(d => d.root === `${project}#${n}`);
    assert.equal(lead(1).lead_model, 'model-a'); assert.equal(lead(1).lead_api_value_usd, 20); assert.equal(lead(1).lead_share_pct, 100);
    assert.equal(lead(2).lead_model, 'model-b'); assert.equal(lead(2).lead_api_value_usd, 30); assert.equal(lead(2).lead_share_pct, 100);
    for (const n of [1, 2]) {
      assert.ok(!lead(n).cost_reasons.includes('unlinked_usage'), 'the branchless row adds no unlinked_usage');
      assert.ok(lead(n).cost_reasons.includes('project_usage_incomplete'), 'the delivery cost stays a usage-only floor');
    }
    assert.equal(now.delivery.models.find(m => m.model === 'model-a').usd_per_pr_led, 20);
    assert.equal(now.delivery.models.find(m => m.model === 'model-b').usd_per_pr_led, 30);
    assert.equal(now.delivery.coverage.unlinked.by_reason.no_repository.api_value_usd, 50);
    assert.equal(now.delivery.coverage.unlinked.by_reason.missing_branch, undefined);
    // Project stats still gain the folder attribution.
    assert.equal(now.rows.find(r => r.project === project).api_value_usd, 100);
    assert.equal(now.no_repository.api_value_usd, 0);
    assert.equal(before.rows.find(r => r.project === project).api_value_usd, 50);
  });

  // An otherwise complete run (measured Claude meter, priced usage in both weeks, Claude and Codex
  // delivery leads) with the summaries database unavailable: only project attribution may change.
  test('unavailable summaries leave proof, pricing, weekly safety and leads unchanged', () => {
    const stub = path.join(root, 'test/fixtures/delivery-pipeline/forge-stub.mjs');
    const pinHome = path.join(tmp, 'home-pin'), meterDir = path.join(pinHome, '.meter'), trace = path.join(tmp, 'pin-trace.jsonl');
    const pinBin = path.join(tmp, 'pin-bin'); fs.mkdirSync(pinBin, { recursive: true });
    for (const name of ['gh', 'glab', 'usagemeter']) { write(path.join(pinBin, name), `#!/bin/sh\nexec '${process.execPath}' '${stub}' '${name}' "$@"\n`); fs.chmodSync(path.join(pinBin, name), 0o755); }
    fs.mkdirSync(meterDir, { recursive: true });
    const meterDb = new DatabaseSync(path.join(meterDir, 'meter.db'));
    meterDb.exec('CREATE TABLE pr(repo TEXT,pr INTEGER,merged_ms INTEGER); CREATE TABLE cwd_repo(repo TEXT,cwd TEXT,checked_ms INTEGER)'); meterDb.close();
    const branch = 'feat/example', reset = Date.parse('2026-11-21T12:00:00Z') / 1000;
    const claudeCwd = path.join(pinHome, 'web-client');
    write(path.join(claudeCwd, '.git/config'), '[remote "origin"]\n url = https://forge.example/acme/web-client.git\n');
    const claudeMsg = (ts, id, output, extra = {}) => ({ timestamp: ts, sessionId: 's1', requestId: 'r-' + id, ...extra, message: { id: 'm-' + id, model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: output } } });
    jsonl(path.join(pinHome, '.claude/projects/p1/s1.jsonl'), [
      claudeMsg('2026-11-12T10:30:00Z', 'prev', 200000),
      claudeMsg('2026-11-19T12:00:00Z', 'pr', 100000, { cwd: claudeCwd, gitBranch: branch }),
      claudeMsg('2026-11-20T08:30:00Z', 'now', 500000),
    ]);
    const reading = (ts, session, pct) => ({ ts, session, account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: pct, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } });
    jsonl(path.join(pinHome, '.worthit/claude-limits.jsonl'), [reading('2026-11-20T04:00:00Z', 's1', 0), reading('2026-11-20T04:01:00Z', 's2', 0),
      reading('2026-11-20T04:02:00Z', 's3', 0), reading('2026-11-20T08:00:00Z', 's1', 50), reading('2026-11-20T12:00:00Z', 's2', 100)]);
    const tokens = { input_tokens: 200000, cached_input_tokens: 100000, cache_write_input_tokens: 40000, output_tokens: 69000, total_tokens: 269000 };
    jsonl(path.join(pinHome, '.codex/sessions/synthetic-codex.jsonl'), [
      { timestamp: '2026-11-19T12:00:00Z', type: 'session_meta', payload: { id: 'synthetic-codex', cwd: path.join(pinHome, 'app-api'), git: { branch, repository_url: 'https://github.com/acme/app-api.git' } } },
      { timestamp: '2026-11-19T12:00:00Z', type: 'turn_context', payload: { model: 'gpt-6.2-sol' } },
      { timestamp: '2026-11-19T12:00:00Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: tokens, last_token_usage: tokens } } },
    ]);
    const agyBase = path.join(pinHome, '.gemini/antigravity-cli'), agyDb = path.join(agyBase, 'conversation_summaries.db');
    jsonl(transcript(agyBase, 'conv-pin'), [{ ...step('10', 40000), created_at: '2026-11-20T10:30:00Z' }]);
    const pinEnv = { ...env, PATH: pinBin + path.delimiter + env.PATH, HOME: pinHome, CLAUDE_CONFIG_DIR: path.join(pinHome, '.claude'), CODEX_HOME: path.join(pinHome, '.codex'),
      METER_STATE_DIR: meterDir, FIXTURE_NOW: '2026-11-21T12:00:00Z', FIXTURE_TRACE: trace };
    const runs = {};
    for (const [name, setup] of [['control', () => writeAgySummaries(agyBase, [])], ['no-table', () => noTable(null, agyDb)], ['absent', () => {}]]) {
      fs.rmSync(agyDb, { force: true });
      setup();
      const out = path.join(tmp, 'out-pin-' + name); fs.mkdirSync(out);
      const runEnv = { ...pinEnv, WORTHIT_HOME: path.join(tmp, 'store-pin-' + name) };
      const cli = args => spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: out, env: runEnv, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 90000 });
      const main = cli(['--json', '--ai', 'no', '--hosts', 'none']);
      assert.equal(main.status, 0, `${name}: ${main.stderr}`);
      const weekly = cli(['weekly', '--hosts', 'none', '--no-files']);
      assert.ok(weekly.stdout, `${name} weekly printed no JSON: ${weekly.stderr}`);
      const d = JSON.parse(main.stdout);
      runs[name] = { d, w: JSON.parse(weekly.stdout), weeklyStatus: weekly.status, log: fs.readFileSync(d.audit_log, 'utf8') };
    }
    const view = ({ d, w, weeklyStatus }) => ({
      plans: d.plans.map(p => ({ key: p.key, proof: p.proof, has_unpriced: p.has_unpriced, usd_per_full_week: p.usd_per_full_week })),
      scan_errors: d.scan_errors, unpriced: d.unpriced_models_output_tokens,
      totals: { output_tokens_change_pct: d.totals.output_tokens_change_pct, api_value_change_pct: d.totals.api_value_change_pct, api_value_usd: d.totals.api_value_usd },
      git: { merged_prs: d.git.merged_prs, usd_per_merged_pr: d.git.usd_per_merged_pr },
      leads: d.projects.delivery.deliveries.map(x => ({ root: x.root, lead_model: x.lead_model, lead_api_value_usd: x.lead_api_value_usd })).sort((a, b) => a.root.localeCompare(b.root)),
      weekly: { status: weeklyStatus, safe_to_post: w.safe_to_post, reasons: w.reasons, scan_errors: w.scan_errors, plans: w.plans.map(p => ({ plan: p.plan, proof: p.proof, has_unpriced: p.has_unpriced })) },
    });
    const control = view(runs.control);
    // The control must be complete, so equal values cannot be two nulls.
    assert.equal(control.plans.find(p => p.key === 'claude').proof, 'measured', 'control: the Claude plan is measured');
    assert.deepEqual(control.scan_errors, []);
    assert.notEqual(control.totals.output_tokens_change_pct, null, 'control: tokens are compared week to week');
    assert.notEqual(control.totals.api_value_change_pct, null, 'control: API value is compared week to week');
    assert.notEqual(control.git.usd_per_merged_pr, null, 'control: a delivery has a cost');
    assert.deepEqual(control.leads.map(l => l.lead_model).sort(), ['claude-sonnet-5-5', 'gpt-6.2-sol'], 'control: Claude and Codex each lead a delivery');
    assert.equal(control.weekly.safe_to_post, true, 'control: the weekly checkpoint is safe');
    assert.ok(!runs.control.d.warnings.some(w => w.includes('Antigravity project attribution')));
    for (const [name, kind] of [['no-table', 'missing_table'], ['absent', 'missing_file']]) {
      assert.deepEqual(view(runs[name]), control, `${name}: usage proof, pricing, totals, weekly safety and leads are unchanged`);
      const note = `this machine: Antigravity project attribution only, conversation summaries unavailable (${kind}, 1)`;
      assert.ok(runs[name].d.warnings.includes(note), `${name}: warnings disclose the class and count: ${JSON.stringify(runs[name].d.warnings)}`);
      assert.ok(runs[name].log.includes(note), `${name}: the audit log discloses the class and count`);
      assert.ok(!runs[name].log.includes(agyBase) && !runs[name].d.warnings.join('\n').includes(agyBase), `${name}: the warning is path-free`);
      assert.ok(runs[name].d.projects.no_repository.why_usd.no_folder_read > 0, `${name}: the conversation stays no_folder_read`);
    }
    assert.ok(!fs.readFileSync(trace, 'utf8').includes('unexpected'), 'the forge stub saw only expected requests');
  });

  if (failures) { console.error(`antigravity-project-folder: ${failures} case(s) failed`); process.exitCode = 1; }
  else console.log('antigravity-project-folder: PASS');
} finally {
  isolated.cleanup();
}
