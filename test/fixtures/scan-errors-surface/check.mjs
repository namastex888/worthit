// F2 regression: internal extract_usage.py errors propagate to Node, demote proof to floor, and fail weekly safe_to_post (exit 3).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

const seedLocalClaude = (baseHome) => {
  const reset = 1794657600;
  writeJsonl(path.join(baseHome, '.claude/projects/p1/s1.jsonl'), [
    { timestamp: '2026-11-13T08:30:00Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 500000 } } },
  ]);
  writeJsonl(path.join(baseHome, '.worthit/claude-limits.jsonl'), [
    { ts: '2026-11-13T04:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:01:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:02:00Z', session: 's3', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T08:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 50, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T12:00:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 100, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
  ]);
};

const invoke = (args, extraEnv = {}, cwd = tmp) => spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], {
  cwd, env: { ...env, ...extraEnv }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 45000,
});

const blockedFiles = [];
try {
  seedLocalClaude(home);

  // Control: healthy scan is measured & safe_to_post: true.
  const controlWeekly = invoke(['weekly', '--hosts', 'none', '--no-files'], { WORTHIT_HOME: path.join(tmp, 'store-ok') });
  assert.equal(controlWeekly.status, 0, controlWeekly.stderr);
  assert.equal(JSON.parse(controlWeekly.stdout).safe_to_post, true);
  assert.equal(JSON.parse(controlWeekly.stdout).plans[0].proof, 'measured');

  // Case A: Unreadable Claude .jsonl alongside valid stint (skip chmod check only if root).
  if (!process.getuid || process.getuid() !== 0) {
    const unreadable = path.join(home, '.claude/projects/p1/unreadable.jsonl');
    fs.writeFileSync(unreadable, '{"timestamp":"2026-11-13T10:30:00Z"}\n');
    fs.chmodSync(unreadable, 0o000);
    blockedFiles.push(unreadable);

    const outDir = path.join(tmp, 'audit-out'); fs.mkdirSync(outDir);
    const runA = invoke(['--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], { WORTHIT_HOME: path.join(tmp, 'store-a') }, outDir);
    assert.equal(runA.status, 0, runA.stderr);
    const dataA = JSON.parse(runA.stdout);
    assert.equal(dataA.plans.find(p => p.key === 'claude').proof, 'floor', 'scan error must force floor proof');
    assert.ok(Array.isArray(dataA.scan_errors) && dataA.scan_errors.length > 0, 'scan_errors must be populated');
    assert.ok(dataA.scan_errors[0].errors.some(e => e.includes('unreadable.jsonl')), 'scan_errors names unreadable file');
    assert.ok(Array.isArray(dataA.warnings) && dataA.warnings.some(w => /scan error/i.test(w)), 'warnings discloses scan error');
    const auditText = fs.readFileSync(dataA.audit_log, 'utf8');
    assert.match(auditText, /scan error.*unreadable\.jsonl/);

    const weeklyA = invoke(['weekly', '--hosts', 'none', '--no-files'], { WORTHIT_HOME: path.join(tmp, 'store-a') });
    assert.equal(weeklyA.status, 3, `weekly must exit 3 on scan errors (got ${weeklyA.status})`);
    const wDataA = JSON.parse(weeklyA.stdout);
    assert.equal(wDataA.safe_to_post, false);
    assert.equal(wDataA.plans.find(p => p.plan === 'Claude Ultra').proof, 'floor');

    fs.chmodSync(unreadable, 0o644);
    fs.unlinkSync(unreadable);
    blockedFiles.pop();
  }

  // Case B: Corrupt meter.db, corrupt Antigravity conversations DB, and unreadable Antigravity log.
  const homeB = path.join(tmp, 'home-b');
  seedLocalClaude(homeB);
  fs.mkdirSync(path.join(homeB, '.meter'), { recursive: true });
  fs.writeFileSync(path.join(homeB, '.meter/meter.db'), 'not-a-sqlite-db');
  const agyBase = path.join(homeB, '.gemini/antigravity');
  fs.mkdirSync(path.join(agyBase, 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(agyBase, 'conversations/c1.db'), 'not-a-sqlite-db');
  fs.mkdirSync(path.join(agyBase, 'log'), { recursive: true });
  const agyLog = path.join(agyBase, 'log/agent.log');
  fs.writeFileSync(agyLog, 'I1113 10:00:00 applyAuthResult: email=dev@example.com\n');
  if (!process.getuid || process.getuid() !== 0) {
    fs.chmodSync(agyLog, 0o000);
    blockedFiles.push(agyLog);
  }
  const envB = {
    ...env,
    HOME: homeB,
    CLAUDE_CONFIG_DIR: path.join(homeB, '.claude'),
    METER_STATE_DIR: path.join(homeB, '.meter'),
    WORTHIT_HOME: path.join(tmp, 'store-b'),
  };
  const scanB = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: root, env: envB, encoding: 'utf8' });
  assert.equal(scanB.status, 0, scanB.stderr);
  const resB = JSON.parse(scanB.stdout);
  assert.ok(resB.errors.some(e => e.includes('meter store')), 'extract_usage records meter.db error');
  assert.ok(resB.errors.some(e => e.includes('agy db')), 'extract_usage records agy_gen_rows error');
  if (!process.getuid || process.getuid() !== 0) {
    assert.ok(resB.errors.some(e => e.includes('agy log')), 'extract_usage records agy log OSError');
  }
  assert.ok(resB.error_count >= resB.errors.length);

  const weeklyB = invoke(['weekly', '--hosts', 'none', '--no-files'], envB);
  assert.equal(weeklyB.status, 3, `weekly must exit 3 when meter.db/agy fails (got ${weeklyB.status})`);
  assert.equal(JSON.parse(weeklyB.stdout).safe_to_post, false);
  if (blockedFiles.includes(agyLog)) { fs.chmodSync(agyLog, 0o644); blockedFiles.pop(); }

  // Case B2: Active EXCLUSIVE lock on meter.db held past timeout surfaces lock error cleanly.
  const homeLock = path.join(tmp, 'home-lock');
  seedLocalClaude(homeLock);
  fs.mkdirSync(path.join(homeLock, '.meter'), { recursive: true });
  const lockDb = path.join(homeLock, '.meter/meter.db');
  const initDb = spawnSync(python, ['-c', `import sqlite3,sys
c=sqlite3.connect(sys.argv[1]);c.execute("CREATE TABLE usage(id TEXT, hour_ms INTEGER, harness TEXT, model TEXT, input_uncached INTEGER, cache_read INTEGER, cache_write_5m INTEGER, cache_write_1h INTEGER, output INTEGER, reasoning INTEGER, events INTEGER, reported_usd REAL)");c.commit();c.close()`, lockDb], { encoding: 'utf8' });
  assert.equal(initDb.status, 0, initDb.stderr);
  const locker = spawn(python, ['-c', `import sqlite3,sys,time
c=sqlite3.connect(sys.argv[1], isolation_level=None);c.execute("BEGIN EXCLUSIVE");print("LOCKED", flush=True);time.sleep(15)`, lockDb], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => {
    locker.stdout.once('data', d => String(d).includes('LOCKED') ? res() : rej(new Error(String(d))));
    locker.once('exit', code => rej(new Error('locker exited early: ' + code)));
  });
  try {
    const lockScan = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
      cwd: root, env: { ...env, HOME: homeLock, CLAUDE_CONFIG_DIR: path.join(homeLock, '.claude'), METER_STATE_DIR: path.join(homeLock, '.meter'), WORTHIT_HOME: path.join(tmp, 'store-lock') },
      encoding: 'utf8', timeout: 30000,
    });
    assert.equal(lockScan.status, 0, lockScan.stderr);
    const lockRes = JSON.parse(lockScan.stdout);
    assert.ok(lockRes.errors.some(e => /meter store.*locked/i.test(e)), `expected lock error in ${JSON.stringify(lockRes.errors)}`);
  } finally {
    locker.kill('SIGKILL');
  }

  // Case B3: Unwritable scan-cache.db disables cache non-fatally (stats.cache_error, errors: []).
  const badCacheStore = path.join(tmp, 'bad-cache-store');
  fs.mkdirSync(path.join(badCacheStore, 'scan-cache.db'), { recursive: true });
  const cacheEnv = { ...env, WORTHIT_HOME: badCacheStore };
  delete cacheEnv.WORTHIT_NO_CACHE;
  const cacheScan = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: root, env: cacheEnv, encoding: 'utf8' });
  assert.equal(cacheScan.status, 0, cacheScan.stderr);
  const cacheRes = JSON.parse(cacheScan.stdout);
  assert.deepEqual(cacheRes.errors, [], 'unwritable scan-cache.db must not poison errors[]');
  assert.ok(cacheRes.stats.cache_error, 'unwritable scan-cache.db records stats.cache_error');

  // Case C: >5 errors are NOT truncated to [:5] in weekly.py or buildData(), and error_count preserves >50 total.
  const homeMany = path.join(tmp, 'home-many');
  seedLocalClaude(homeMany);
  if (!process.getuid || process.getuid() !== 0) {
    for (let i = 0; i < 55; i++) {
      const f = path.join(homeMany, `.claude/projects/p1/bad-${i}.jsonl`);
      fs.writeFileSync(f, '{}\n');
      fs.chmodSync(f, 0o000);
      blockedFiles.push(f);
    }
    const envMany = { ...env, HOME: homeMany, CLAUDE_CONFIG_DIR: path.join(homeMany, '.claude'), METER_STATE_DIR: path.join(homeMany, '.meter'), WORTHIT_HOME: path.join(tmp, 'store-many') };
    const manyScan = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: root, env: envMany, encoding: 'utf8' });
    const manyRes = JSON.parse(manyScan.stdout);
    assert.equal(manyRes.errors.length, 50);
    assert.equal(manyRes.error_count, 55);
    const manyJson = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], envMany);
    assert.equal(manyJson.status, 0, manyJson.stderr);
    const manyData = JSON.parse(manyJson.stdout);
    assert.equal(manyData.scan_errors[0].errors.length, 50, 'weekly.py/collect.mjs must not truncate errors to 5');
    assert.equal(manyData.scan_errors[0].error_count, 55);
    for (const f of blockedFiles.splice(0)) fs.chmodSync(f, 0o644);
  }

  // Case D: Direct buildData() + prepareWeekly() with report.hosts error entry.
  const direct = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { buildData } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/collect.mjs')).href)};
    import { prepareWeekly } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/weekly.mjs')).href)};
    const prices = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root, 'core/prices.json'))}, 'utf8'));
    const w = { usd_per_full_week: 100, meter_start_pct: 0, meter_end_pct: 100, hours: 1, measured: { api_usd: 100, output_tokens: 1000, cached_input_tokens: 0, model_mix_by_usd: {} } };
    const report = { prices, hosts: { 'box-b': { ssh_alias: 'box-b', errors: ['e1','e2','e3','e4','e5','e6'], error_count: 6 } }, this_week: { claude: w }, activity: [], project_activity: [] };
    const g = { prs: [Date.now()], kinds: [[Date.now(), 'feat']], commits: [], repos: 1, src: { github: 1 }, coverage: { prs: true, commits: true, sources: [] } };
    const D = buildData(report, g, { days: 21 }, { counts: { claude: 1 }, hosts: [{ alias: 'box-b', ok: true }] });
    const W = prepareWeekly(D, null);
    console.log(JSON.stringify({ proof: D.plans[0].proof, usd_per_merged_pr: D.git.usd_per_merged_pr, proj_floor: D.projects.floor, scan_errors: D.scan_errors, safe_to_post: W.safe_to_post }));
  `], { cwd: root, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store-direct') }, encoding: 'utf8' });
  assert.equal(direct.status, 0, direct.stderr);
  const directRes = JSON.parse(direct.stdout);
  assert.equal(directRes.proof, 'floor');
  assert.equal(directRes.usd_per_merged_pr, null);
  assert.equal(directRes.proj_floor, true);
  assert.equal(directRes.scan_errors[0].errors.length, 6);
  assert.equal(directRes.safe_to_post, false);

  console.log('scan-errors-surface: PASS');
} finally {
  for (const f of blockedFiles) try { fs.chmodSync(f, 0o644); } catch {}
  isolated.cleanup();
}
