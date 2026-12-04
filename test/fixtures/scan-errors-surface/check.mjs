// F2 regression: internal extract_usage.py errors propagate to Node, demote proof to floor, and fail weekly safe_to_post (exit 3).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';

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
const blockedDirs = [];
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
    assert.deepEqual(dataA.machines_missing, [], 'H2: scan error machine must NOT be falsely listed in machines_missing');
    assert.ok(Array.isArray(dataA.scan_errors) && dataA.scan_errors.length > 0, 'scan_errors must be populated');
    assert.ok(dataA.scan_errors[0].errors.some(e => e.provider === 'claude' && e.class === 'permission_denied'), 'scan_errors names unreadable file');
    assert.ok(Array.isArray(dataA.warnings) && dataA.warnings.some(w => /scan error/i.test(w)), 'warnings discloses scan error');
    assert.ok(!JSON.stringify(dataA.scan_errors).includes('unreadable.jsonl'));
    const auditText = fs.readFileSync(dataA.audit_log, 'utf8');
    assert.match(auditText, /scan error.*permission_denied/);

    const weeklyA = invoke(['weekly', '--hosts', 'none', '--no-files'], { WORTHIT_HOME: path.join(tmp, 'store-a') });
    assert.equal(weeklyA.status, 3, `weekly must exit 3 on scan errors (got ${weeklyA.status})`);
    const wDataA = JSON.parse(weeklyA.stdout);
    assert.equal(wDataA.safe_to_post, false);
    assert.equal(wDataA.plans.find(p => p.plan === 'Claude Ultra').proof, 'floor');
    assert.deepEqual(wDataA.machines_missing, [], 'H2: weekly JSON must NOT falsely label scan-error machine as missing');
    assert.ok(Array.isArray(wDataA.scan_errors) && wDataA.scan_errors.length === 1, 'H2: weekly JSON surfaces scan_errors');
    assert.ok(wDataA.reasons.some(r => /scan error.*permission_denied/i.test(r)), 'H2: weekly reasons surfaces real scan error');
    assert.ok(!wDataA.reasons.some(r => /no fresh answer/i.test(r)), 'H2: weekly reasons must not misreport as no fresh answer');

    fs.chmodSync(unreadable, 0o644);
    fs.unlinkSync(unreadable);
    blockedFiles.pop();

    // Case A2 (H1): chmod 000 log subdirectory under ~/.claude/projects must record walk error, drop measured, and set safe_to_post: false.
    const lockedSub = path.join(home, '.claude/projects/locked-sub');
    writeJsonl(path.join(lockedSub, 'hidden.jsonl'), [
      { timestamp: '2026-11-13T11:00:00Z', sessionId: 's-hidden', requestId: 'r-hidden', message: { id: 'm-hidden', model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 999999 } } },
    ]);
    fs.chmodSync(lockedSub, 0o000);
    blockedDirs.push(lockedSub);

    const runDirErr = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], { WORTHIT_HOME: path.join(tmp, 'store-dir-err') });
    assert.equal(runDirErr.status, 0, runDirErr.stderr);
    const dataDirErr = JSON.parse(runDirErr.stdout);
    assert.equal(dataDirErr.plans.find(p => p.key === 'claude').proof, 'floor', 'H1: chmod 000 dir must drop proof from measured');
    assert.deepEqual(dataDirErr.machines_missing, [], 'H1+H2: chmod 000 dir must not mislabel machine missing');
    assert.ok(dataDirErr.scan_errors.some(e => e.errors.some(msg => msg.provider === 'claude' && msg.class === 'permission_denied')), 'H1: scan_errors records unreadable subdir');

    const weeklyDirErr = invoke(['weekly', '--hosts', 'none', '--no-files'], { WORTHIT_HOME: path.join(tmp, 'store-dir-err') });
    assert.equal(weeklyDirErr.status, 3, `H1: weekly must exit 3 on chmod 000 log dir (got ${weeklyDirErr.status})`);
    const wDirErr = JSON.parse(weeklyDirErr.stdout);
    assert.equal(wDirErr.safe_to_post, false, 'H1: chmod 000 log dir must set safe_to_post: false');
    assert.equal(wDirErr.plans.find(p => p.plan === 'Claude Ultra').proof, 'floor');
    assert.deepEqual(wDirErr.machines_missing, []);
    assert.ok(wDirErr.scan_errors.some(e => e.errors.some(msg => msg.provider === 'claude' && msg.class === 'permission_denied')), 'H1: weekly JSON includes subdir scan_errors');
    assert.ok(wDirErr.reasons.some(r => /scan error.*permission_denied/i.test(r)), 'H1: weekly reasons names unreadable subdir');

    fs.chmodSync(lockedSub, 0o700);
    fs.rmSync(lockedSub, { recursive: true, force: true });
    blockedDirs.pop();

    // Case A3: Unreadable config homes (~/.config chmod 000, locked parent of $CLAUDE_CONFIG_DIR, unreadable .claude.json)
    // must record scan errors, drop measured -> floor, exit 3, and set safe_to_post: false.
    const cfgDir = path.join(home, '.config');
    writeJsonl(path.join(cfgDir, 'claude-work/projects/p2/s2.jsonl'), [
      { timestamp: '2026-11-13T11:30:00Z', sessionId: 's-cfg', requestId: 'r-cfg', message: { id: 'm-cfg', model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 800000 } } },
    ]);
    fs.chmodSync(cfgDir, 0o000);
    blockedDirs.push(cfgDir);

    const runCfgErr = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], { WORTHIT_HOME: path.join(tmp, 'store-cfg-err') });
    assert.equal(runCfgErr.status, 0, runCfgErr.stderr);
    const dataCfgErr = JSON.parse(runCfgErr.stdout);
    assert.equal(dataCfgErr.plans.find(p => p.key === 'claude').proof, 'floor', 'chmod 000 ~/.config must drop proof from measured to floor');
    assert.ok(dataCfgErr.scan_errors.some(e => e.errors.some(msg => msg.provider === 'claude' && msg.class === 'permission_denied')), 'scan_errors records unreadable ~/.config');

    const weeklyCfgErr = invoke(['weekly', '--hosts', 'none', '--no-files'], { WORTHIT_HOME: path.join(tmp, 'store-cfg-err') });
    assert.equal(weeklyCfgErr.status, 3, `weekly must exit 3 on chmod 000 ~/.config (got ${weeklyCfgErr.status})`);
    const wCfgErr = JSON.parse(weeklyCfgErr.stdout);
    assert.equal(wCfgErr.safe_to_post, false, 'chmod 000 ~/.config must set safe_to_post: false');
    assert.equal(wCfgErr.plans.find(p => p.plan === 'Claude Ultra').proof, 'floor');
    assert.ok(wCfgErr.scan_errors.some(e => e.errors.some(msg => msg.provider === 'claude' && msg.class === 'permission_denied')), 'weekly scan_errors names unreadable ~/.config');

    fs.chmodSync(cfgDir, 0o700);
    fs.rmSync(cfgDir, { recursive: true, force: true });
    blockedDirs.pop();

    // Case A4: Locked parent directory of $CLAUDE_CONFIG_DIR and $CODEX_HOME must not be silently skipped by isdir().
    const lockedParent = path.join(tmp, 'locked-config-parent');
    fs.mkdirSync(path.join(lockedParent, 'claude-alt/projects/p3'), { recursive: true });
    fs.mkdirSync(path.join(lockedParent, 'codex-alt/sessions'), { recursive: true });
    fs.chmodSync(lockedParent, 0o000);
    blockedDirs.push(lockedParent);

    const envAltErr = {
      WORTHIT_HOME: path.join(tmp, 'store-alt-err'),
      CLAUDE_CONFIG_DIR: path.join(lockedParent, 'claude-alt'),
      CODEX_HOME: path.join(lockedParent, 'codex-alt'),
    };
    const weeklyAltErr = invoke(['weekly', '--hosts', 'none', '--no-files'], envAltErr);
    assert.equal(weeklyAltErr.status, 3, `weekly must exit 3 on inaccessible CLAUDE_CONFIG_DIR/CODEX_HOME (got ${weeklyAltErr.status})`);
    const wAltErr = JSON.parse(weeklyAltErr.stdout);
    assert.equal(wAltErr.safe_to_post, false, 'inaccessible CLAUDE_CONFIG_DIR/CODEX_HOME must set safe_to_post: false');
    assert.equal(wAltErr.plans.find(p => p.plan === 'Claude Ultra').proof, 'floor');
    assert.ok(wAltErr.scan_errors.some(e => e.errors.some(msg => msg.provider === 'claude' && msg.class === 'permission_denied')), 'scan_errors names inaccessible CLAUDE_CONFIG_DIR');
    assert.ok(wAltErr.scan_errors.some(e => e.errors.some(msg => msg.provider === 'codex' && msg.class === 'permission_denied')), 'scan_errors names inaccessible CODEX_HOME');

    fs.chmodSync(lockedParent, 0o700);
    fs.rmSync(lockedParent, { recursive: true, force: true });
    blockedDirs.pop();

    // Case A5: Unreadable ~/.claude/.claude.json must record a config error rather than silently returning None.
    const lockedCfgFile = path.join(home, '.claude/.claude.json');
    fs.writeFileSync(lockedCfgFile, JSON.stringify({ oauthAccount: { accountUuid: 'u1' } }));
    fs.chmodSync(lockedCfgFile, 0o000);
    blockedFiles.push(lockedCfgFile);

    const weeklyCfgFileErr = invoke(['weekly', '--hosts', 'none', '--no-files'], { WORTHIT_HOME: path.join(tmp, 'store-cfgfile-err') });
    assert.equal(weeklyCfgFileErr.status, 3, `weekly must exit 3 on unreadable .claude.json (got ${weeklyCfgFileErr.status})`);
    const wCfgFileErr = JSON.parse(weeklyCfgFileErr.stdout);
    assert.equal(wCfgFileErr.safe_to_post, false);
    assert.equal(wCfgFileErr.plans.find(p => p.plan === 'Claude Ultra').proof, 'floor');
    assert.ok(wCfgFileErr.scan_errors.some(e => e.errors.some(msg => msg.provider === 'claude' && msg.class === 'permission_denied')), 'scan_errors names unreadable .claude.json');

    fs.chmodSync(lockedCfgFile, 0o644);
    fs.unlinkSync(lockedCfgFile);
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
  assert.ok(resB.errors.some(e => e.provider === 'meter' && e.class === 'read_failed'), 'extract_usage records meter.db error');
  assert.ok(resB.errors.some(e => e.provider === 'antigravity' && e.class === 'read_failed'), 'extract_usage records agy_gen_rows error');
  if (!process.getuid || process.getuid() !== 0) {
    assert.ok(resB.errors.some(e => e.provider === 'antigravity' && e.class === 'permission_denied'), 'extract_usage records agy log OSError');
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
    assert.ok(lockRes.errors.some(e => e.provider === 'meter' && e.class === 'database_locked'), `expected lock error in ${JSON.stringify(lockRes.errors)}`);
  } finally {
    locker.kill('SIGKILL');
  }

  // Case B3: Unwritable scan-cache.db disables cache non-fatally (stats.cache_error surfaced in warnings/audit, errors: [], proof stays measured).
  const badCacheStore = path.join(tmp, 'bad-cache-store');
  fs.mkdirSync(path.join(badCacheStore, 'scan-cache.db'), { recursive: true });
  const cacheEnv = { ...env, WORTHIT_HOME: badCacheStore };
  delete cacheEnv.WORTHIT_NO_CACHE;
  const cacheScan = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: root, env: cacheEnv, encoding: 'utf8' });
  assert.equal(cacheScan.status, 0, cacheScan.stderr);
  const cacheRes = JSON.parse(cacheScan.stdout);
  assert.deepEqual(cacheRes.errors, [], 'unwritable scan-cache.db must not poison errors[]');
  assert.ok(cacheRes.stats.cache_error, 'unwritable scan-cache.db records stats.cache_error');
  const cacheOutDir = path.join(tmp, 'cache-audit-out'); fs.mkdirSync(cacheOutDir);
  const cacheCli = invoke(['--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], { ...cacheEnv, WORTHIT_NO_CACHE: '' }, cacheOutDir);
  assert.equal(cacheCli.status, 0, cacheCli.stderr);
  const cacheData = JSON.parse(cacheCli.stdout);
  assert.deepEqual(cacheData.scan_errors, [], 'cache error must not appear in scan_errors');
  assert.equal(cacheData.plans.find(p => p.key === 'claude').proof, 'measured', 'cache error must not downgrade measured proof');
  assert.ok(cacheData.warnings.some(w => /scan cache disabled/i.test(w)), 'stats.cache_error must surface in warnings');
  assert.match(fs.readFileSync(cacheData.audit_log, 'utf8'), /scan cache disabled/);

  // Case B4: Empty/unexpected SQLite meter.db without usage/pr/cwd_repo tables surfaces an error instead of silently skipping.
  const homeEmptyMeter = path.join(tmp, 'home-empty-meter');
  seedLocalClaude(homeEmptyMeter);
  fs.mkdirSync(path.join(homeEmptyMeter, '.meter'), { recursive: true });
  fs.writeFileSync(path.join(homeEmptyMeter, '.meter/meter.db'), '');
  const emptyMeterScan = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
    cwd: root,
    env: { ...env, HOME: homeEmptyMeter, CLAUDE_CONFIG_DIR: path.join(homeEmptyMeter, '.claude'), METER_STATE_DIR: path.join(homeEmptyMeter, '.meter'), WORTHIT_HOME: path.join(tmp, 'store-empty-meter') },
    encoding: 'utf8',
  });
  assert.equal(emptyMeterScan.status, 0, emptyMeterScan.stderr);
  const emptyMeterRes = JSON.parse(emptyMeterScan.stdout);
  assert.ok(emptyMeterRes.errors.some(e => e.provider === 'meter' && e.class === 'missing_table'), `empty meter.db must record error, got ${JSON.stringify(emptyMeterRes.errors)}`);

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
    assert.deepEqual(manyRes.errors, [{provider: 'claude', class: 'permission_denied', count: 55}]);
    assert.equal(manyRes.error_count, 55);
    const manyJson = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], envMany);
    assert.equal(manyJson.status, 0, manyJson.stderr);
    const manyData = JSON.parse(manyJson.stdout);
    assert.deepEqual(manyData.scan_errors[0].errors, manyRes.errors);
    assert.equal(manyData.scan_errors[0].error_count, 55);
    for (const f of blockedFiles.splice(0)) fs.chmodSync(f, 0o644);
  }

  // Case D (H2): Direct buildData() + prepareWeekly() + draw.mjs with report.hosts error entry.
  const direct = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { buildData } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/collect.mjs')).href)};
    import { prepareWeekly } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/weekly.mjs')).href)};
    import { blocks, machineNotes, strip } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/draw.mjs')).href)};
    const prices = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root, 'core/prices.json'))}, 'utf8'));
    const w = { usd_per_full_week: 100, meter_start_pct: 0, meter_end_pct: 100, hours: 1, measured: { api_usd: 100, output_tokens: 1000, cached_input_tokens: 0, model_mix_by_usd: {} } };
    const report = { prices, hosts: { 'box-b': { ssh_alias: 'box-b', errors: ['walk /logs/locked: permission denied','e2','e3','e4','e5','e6'], error_count: 6 } }, this_week: { claude: w }, activity: [], project_activity: [] };
    const g = { prs: [Date.now()], kinds: [[Date.now(), 'feat']], commits: [], repos: 1, src: { github: 1 }, coverage: { prs: true, commits: true, sources: [] } };
    const D = buildData(report, g, { days: 21 }, { counts: { claude: 1 }, hosts: [{ alias: 'box-b', ok: true }] });
    const W = prepareWeekly(D, null);
    const notes = machineNotes(D);
    const rendered = blocks.PlanRanking(D).map(strip).join(' ');
    console.log(JSON.stringify({ proof: D.plans[0].proof, usd_per_merged_pr: D.git.usd_per_merged_pr, proj_floor: D.projects.floor, machines_missing: D.machines_missing, scan_errors: D.scan_errors, weekly_missing: W.machines_missing, weekly_scan_errors: W.scan_errors, weekly_reasons: W.reasons, safe_to_post: W.safe_to_post, notes, rendered }));
  `], { cwd: root, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store-direct') }, encoding: 'utf8' });
  assert.equal(direct.status, 0, direct.stderr);
  const directRes = JSON.parse(direct.stdout);
  assert.equal(directRes.proof, 'floor');
  assert.equal(directRes.usd_per_merged_pr, null);
  assert.equal(directRes.proj_floor, true);
  assert.deepEqual(directRes.machines_missing, [], 'H2: remote scan error must not appear in machines_missing');
  assert.equal(directRes.scan_errors[0].errors[0].count, 6);
  assert.deepEqual(directRes.weekly_missing, [], 'H2: weekly JSON machines_missing stays empty');
  assert.equal(directRes.weekly_scan_errors[0].errors[0].count, 6, 'H2: weekly JSON includes scan_errors');
  assert.ok(directRes.weekly_reasons.some(r => /box-b: scan error \(6\): unknown read_failed 6/.test(r)), 'H2: weekly reasons shows real scan error');
  assert.ok(!directRes.weekly_reasons.some(r => /no fresh answer/i.test(r)), 'H2: weekly reasons does not say no fresh answer');
  assert.equal(directRes.safe_to_post, false);
  assert.ok(directRes.notes.some(n => /box-b: scan error \(6\): unknown read_failed 6/.test(n)), 'H2: machineNotes shows real scan error');
  assert.ok(!directRes.notes.some(n => /no answer, not counted/i.test(n)), 'H2: machineNotes must not say no answer, not counted');
  assert.match(directRes.rendered, /box-b: scan error \(6\)/, 'H2: PlanRanking renders scan error');
  assert.doesNotMatch(directRes.rendered, /no answer, not counted/i, 'H2: PlanRanking must not render false no answer');

  // Case E1 (W1): Valid JSONC ~/.gemini/settings.json (line/block comments, URL in string, trailing commas)
  // must parse cleanly with 0 errors, extract default model, and stay measured / exit 0 / safe_to_post: true.
  const homeJsonc = path.join(tmp, 'home-jsonc');
  seedLocalClaude(homeJsonc);
  fs.mkdirSync(path.join(homeJsonc, '.gemini'), { recursive: true });
  fs.writeFileSync(path.join(homeJsonc, '.gemini/settings.json'), [
    '{',
    '  // line comment',
    '  /* block comment',
    '     across lines */',
    '  "homepage": "https://example.com",',
    '  "note": "/* keep */ // keep, }",',
    '  "model": {',
    '    "name": "gemini-2.5-pro", // trailing comma + inline comment',
    '  },',
    '}',
    '',
  ].join('\n'));
  const envJsonc = {
    ...env,
    HOME: homeJsonc,
    CLAUDE_CONFIG_DIR: path.join(homeJsonc, '.claude'),
    METER_STATE_DIR: path.join(homeJsonc, '.meter'),
    WORTHIT_HOME: path.join(tmp, 'store-jsonc'),
  };
  const scanJsonc = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: root, env: envJsonc, encoding: 'utf8' });
  assert.equal(scanJsonc.status, 0, scanJsonc.stderr);
  const resJsonc = JSON.parse(scanJsonc.stdout);
  assert.deepEqual(resJsonc.errors, [], `W1: valid JSONC settings.json must record 0 errors, got ${JSON.stringify(resJsonc.errors)}`);
  assert.equal(resJsonc.error_count, 0);
  assert.equal(resJsonc.accounts.antigravity.settings_model, 'gemini-2.5-pro', 'W1: extracts default model from JSONC settings.json');
  const weeklyJsonc = invoke(['weekly', '--hosts', 'none', '--no-files'], envJsonc);
  assert.equal(weeklyJsonc.status, 0, `W1: weekly must exit 0 on commented settings.json (got ${weeklyJsonc.status}): ${weeklyJsonc.stderr}`);
  const wJsonc = JSON.parse(weeklyJsonc.stdout);
  assert.equal(wJsonc.safe_to_post, true, 'W1: commented settings.json must stay safe_to_post: true');
  assert.equal(wJsonc.plans.find(p => p.plan === 'Claude Ultra').proof, 'measured', 'W1: commented settings.json must stay measured');

  // Case E2 (Mutant-E pin): Genuinely truncated/corrupt JSON settings file must still record ValueError scan error,
  // drop proof to floor, exit 3, and set safe_to_post: false.
  const homeCorruptCfg = path.join(tmp, 'home-corrupt-cfg');
  seedLocalClaude(homeCorruptCfg);
  fs.mkdirSync(path.join(homeCorruptCfg, '.gemini'), { recursive: true });
  fs.writeFileSync(path.join(homeCorruptCfg, '.gemini/settings.json'), '{"model":');
  const envCorruptCfg = {
    ...env,
    HOME: homeCorruptCfg,
    CLAUDE_CONFIG_DIR: path.join(homeCorruptCfg, '.claude'),
    METER_STATE_DIR: path.join(homeCorruptCfg, '.meter'),
    WORTHIT_HOME: path.join(tmp, 'store-corrupt-cfg'),
  };
  const optionalConfig = invoke(['--json', '--hosts', 'none', '--git', 'no', '--ai', 'no', '--no-files'], envCorruptCfg);
  assert.equal(optionalConfig.status, 0, optionalConfig.stderr);
  const optionalRun = JSON.parse(optionalConfig.stdout);
  assert.deepEqual(optionalRun.scan_errors, []);
  assert.ok(optionalRun.warnings.some(w => w.includes('optional Antigravity configuration (invalid_config, 1)')));
  function requireSettingsModel(base) {
    writeAgySummaries(path.join(base, '.gemini/antigravity'));
    const dir = path.join(base, '.gemini/antigravity/brain/example/.system_generated/logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'transcript.jsonl'), JSON.stringify({
      created_at: '2026-11-13T11:30:00Z', input_tokens: 1, output_tokens: 1,
    }) + '\n');
  }
  requireSettingsModel(homeCorruptCfg);
  const scanCorruptCfg = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: root, env: envCorruptCfg, encoding: 'utf8' });
  assert.equal(scanCorruptCfg.status, 0, scanCorruptCfg.stderr);
  const resCorruptCfg = JSON.parse(scanCorruptCfg.stdout);
  assert.ok(resCorruptCfg.errors.some(e => e.provider === 'antigravity' && e.class === 'invalid_config'),
    `corrupt settings.json must record ValueError scan error, got ${JSON.stringify(resCorruptCfg.errors)}`);
  const weeklyCorruptCfg = invoke(['weekly', '--hosts', 'none', '--no-files'], envCorruptCfg);
  assert.equal(weeklyCorruptCfg.status, 3, `weekly must exit 3 on corrupt settings.json (got ${weeklyCorruptCfg.status})`);
  const wCorruptCfg = JSON.parse(weeklyCorruptCfg.stdout);
  assert.equal(wCorruptCfg.safe_to_post, false);
  assert.equal(wCorruptCfg.plans.find(p => p.plan === 'Claude Ultra').proof, 'measured');
  assert.ok(wCorruptCfg.scan_errors.some(e => e.errors.some(msg => msg.provider === 'antigravity' && msg.class === 'invalid_config')), 'weekly scan_errors names corrupt settings.json');

  // Case E3 (W1 EACCES): Unreadable ~/.gemini/settings.json still records OSError scan error, floor, exit 3, safe_to_post: false.
  if (!process.getuid || process.getuid() !== 0) {
    requireSettingsModel(homeJsonc);
    const lockedGeminiCfg = path.join(homeJsonc, '.gemini/settings.json');
    fs.chmodSync(lockedGeminiCfg, 0o000);
    blockedFiles.push(lockedGeminiCfg);
    const weeklyLockedGemini = invoke(['weekly', '--hosts', 'none', '--no-files'], { ...envJsonc, WORTHIT_HOME: path.join(tmp, 'store-locked-gemini') });
    assert.equal(weeklyLockedGemini.status, 3, `weekly must exit 3 on unreadable ~/.gemini/settings.json (got ${weeklyLockedGemini.status})`);
    const wLockedGemini = JSON.parse(weeklyLockedGemini.stdout);
    assert.equal(wLockedGemini.safe_to_post, false);
    assert.equal(wLockedGemini.plans.find(p => p.plan === 'Claude Ultra').proof, 'measured');
    assert.ok(wLockedGemini.scan_errors.some(e => e.errors.some(msg => msg.provider === 'antigravity' && msg.class === 'permission_denied')), 'scan_errors names unreadable settings.json');
    fs.chmodSync(lockedGeminiCfg, 0o644);
    blockedFiles.pop();
  }

  console.log('scan-errors-surface: PASS');
} finally {
  for (const d of blockedDirs) try { fs.chmodSync(d, 0o700); } catch {}
  for (const f of blockedFiles) try { fs.chmodSync(f, 0o644); } catch {}
  isolated.cleanup();
}
