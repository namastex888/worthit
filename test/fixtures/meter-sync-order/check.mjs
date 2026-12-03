// F2-CLI regression: usagemeter sync (git) completes and closes meter.db before local extract_usage.py (scan) runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, bin, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

try {
  const reset = 1794657600;
  writeJsonl(path.join(home, '.claude/projects/p1/s1.jsonl'), [
    { timestamp: '2026-11-13T08:30:00Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 500000 } } },
  ]);
  writeJsonl(path.join(home, '.worthit/claude-limits.jsonl'), [
    { ts: '2026-11-13T04:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:01:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:02:00Z', session: 's3', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T08:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 50, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T12:00:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 100, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
  ]);

  // Empty meter.db prior to usagemeter sync.
  fs.mkdirSync(env.METER_STATE_DIR, { recursive: true });
  const meterDb = path.join(env.METER_STATE_DIR, 'meter.db');
  const initRes = spawnSync(python, ['-c', `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.execute("CREATE TABLE usage(id TEXT, hour_ms INTEGER, harness TEXT, model TEXT, input_uncached INTEGER, cache_read INTEGER, cache_write_5m INTEGER, cache_write_1h INTEGER, output INTEGER, reasoning INTEGER, events INTEGER, reported_usd REAL)")
c.execute("CREATE TABLE pr(repo TEXT, pr INTEGER, merged_ms INTEGER)")
c.execute("CREATE TABLE cwd_repo(repo TEXT, cwd TEXT, checked_ms INTEGER)")
c.commit(); c.close()`, meterDb], { encoding: 'utf8' });
  assert.equal(initRes.status, 0, initRes.stderr);

  // Stub usagemeter: holds BEGIN EXCLUSIVE for 1.5s, inserts an omp row, commits, and logs sync_end.
  const usagemeterStub = path.join(bin, 'usagemeter');
  fs.writeFileSync(usagemeterStub, `#!${python}
import calendar, json, os, sqlite3, sys, time
cmd = sys.argv[1] if len(sys.argv) > 1 else ''
trace = os.environ['FIXTURE_SYNC_TRACE']
mode = os.environ.get('FIXTURE_METER_MODE', 'ok')
if cmd == 'sync':
    if mode == 'fail':
        with open(trace, 'a') as fh:
            fh.write(json.dumps({'event': 'sync_end', 'ns': time.time_ns()}) + '\\n')
        sys.exit(1)
    conn = sqlite3.connect(os.environ['FIXTURE_METER_DB'])
    conn.execute('BEGIN EXCLUSIVE')
    time.sleep(1.5)
    hour_ms = calendar.timegm((2026, 11, 13, 15, 0, 0, 0, 0, 0)) * 1000
    conn.execute("INSERT INTO usage VALUES('omp-1', ?, 'omp', 'gpt-6.1-sol', 1000, 0, 0, 0, 500000, 0, 1, 5.0)", (hour_ms,))
    conn.commit()
    conn.close()
    with open(trace, 'a') as fh:
        fh.write(json.dumps({'event': 'sync_end', 'ns': time.time_ns()}) + '\\n')
    sys.exit(0)
if cmd == 'status':
    if mode == 'fail':
        sys.exit(1)
    print(json.dumps({'version': '3.130.1', 'state_dir': os.environ['METER_STATE_DIR'], 'pending_bytes': 0, 'pending_files': 0}))
    sys.exit(0)
sys.exit(1)
`, { mode: 0o755 });

  // Wrap python3 in bin/ to record extract_usage.py start time before exec.
  const wrapPy = path.join(tmp, 'wrap-python3.py');
  fs.writeFileSync(wrapPy, `import json, os, sys, time
if len(sys.argv) > 1 and sys.argv[1].endswith('extract_usage.py'):
    with open(os.environ['FIXTURE_SYNC_TRACE'], 'a') as fh:
        fh.write(json.dumps({'event': 'python_start', 'ns': time.time_ns()}) + '\\n')
os.execv(${JSON.stringify(python)}, [${JSON.stringify(python)}, *sys.argv[1:]])
`);
  for (const name of ['python3', 'python']) {
    const target = path.join(bin, name);
    fs.unlinkSync(target);
    fs.writeFileSync(target, `#!/bin/sh\nexec '${python}' '${wrapPy}' "$@"\n`, { mode: 0o755 });
  }

  // Case 1: --json mode runs usagemeter sync before local extract_usage.py.
  const trace1 = path.join(tmp, 'trace1.jsonl');
  const r1 = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--git', 'yes', '--ai', 'no', '--hosts', 'none'], {
    cwd: tmp, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store-1'), FIXTURE_SYNC_TRACE: trace1, FIXTURE_METER_DB: meterDb },
    encoding: 'utf8', maxBuffer: 16 << 20, timeout: 45000,
  });
  assert.equal(r1.status, 0, r1.stderr);
  const D1 = JSON.parse(r1.stdout);
  const ev1 = fs.readFileSync(trace1, 'utf8').trim().split('\n').map(JSON.parse);
  const syncEnd1 = ev1.find(e => e.event === 'sync_end')?.ns;
  const pyStart1 = ev1.find(e => e.event === 'python_start')?.ns;
  assert.ok(syncEnd1 && pyStart1, 'both sync_end and python_start recorded in --json mode');
  assert.ok(syncEnd1 <= pyStart1, `expected sync_end (${syncEnd1}) <= python_start (${pyStart1}) in --json mode`);
  assert.deepEqual(D1.scan_errors, [], 'no SQLite lock errors');
  assert.equal(D1.plans.find(p => p.key === 'claude').proof, 'measured');
  const ompTool = D1.tools.find(t => t.key === 'omp');
  assert.ok(ompTool && ompTool.output === 500000 && ompTool.usd === 5, `expected omp tool usage from post-sync meter.db, got ${JSON.stringify(ompTool)}`);

  // Case 2: TUI mode also waits for usagemeter sync before running local extract_usage.py.
  const trace2 = path.join(tmp, 'trace2.jsonl');
  const r2 = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--no-files', '--git', 'yes', '--ai', 'no', '--hosts', 'none'], {
    cwd: tmp, input: '', env: { ...env, COLUMNS: '120', LINES: '40', WORTHIT_HOME: path.join(tmp, 'store-2'), FIXTURE_SYNC_TRACE: trace2, FIXTURE_METER_DB: meterDb },
    encoding: 'utf8', maxBuffer: 16 << 20, timeout: 45000,
  });
  assert.equal(r2.status, 0, r2.stderr);
  const ev2 = fs.readFileSync(trace2, 'utf8').trim().split('\n').map(JSON.parse);
  const syncEnd2 = ev2.find(e => e.event === 'sync_end')?.ns;
  const pyStart2 = ev2.find(e => e.event === 'python_start')?.ns;
  assert.ok(syncEnd2 && pyStart2, 'both sync_end and python_start recorded in TUI mode');
  assert.ok(syncEnd2 <= pyStart2, `expected sync_end (${syncEnd2}) <= python_start (${pyStart2}) in TUI mode`);

  // Case 3: When usagemeter fails, scan() must still resolve without deadlocking.
  const trace3 = path.join(tmp, 'trace3.jsonl');
  const r3 = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--git', 'yes', '--ai', 'no', '--hosts', 'none'], {
    cwd: tmp, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store-3'), FIXTURE_SYNC_TRACE: trace3, FIXTURE_METER_DB: meterDb, FIXTURE_METER_MODE: 'fail' },
    encoding: 'utf8', maxBuffer: 16 << 20, timeout: 45000,
  });
  assert.equal(r3.status, 0, r3.stderr);
  const D3 = JSON.parse(r3.stdout);
  assert.equal(D3.git.coverage.prs, false, 'failed meter marks PR coverage false without deadlocking scan');

  console.log('meter-sync-order: PASS');
} finally {
  isolated.cleanup();
}
