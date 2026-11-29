// F1 regression: local/remote/run-keep scan JSON validation and fail-closed Python checks.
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

const seedLocalClaude = (baseHome) => {
  const reset = 1794657600;
  writeJsonl(path.join(baseHome, '.claude/projects/p1/s1.jsonl'), [
    { timestamp: '2026-11-13T08:30:00Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 5000000 } } },
  ]);
  writeJsonl(path.join(baseHome, '.worthit/claude-limits.jsonl'), [
    { ts: '2026-11-13T04:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:01:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:02:00Z', session: 's3', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T08:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 50, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T12:00:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 100, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
  ]);
};

const makeValidScan = (host, outTokens = 100000) => ({
  host,
  generated_at: '2026-11-14T12:00:00Z',
  days: 21,
  since: '2026-10-24T12:00:00',
  accounts: {},
  stats: { claude_messages: outTokens ? 1 : 0 },
  errors: [],
  buckets: outTokens ? [{
    provider: 'claude', account: 'acct-1', model: 'claude-sonnet-5-5', effort: '',
    hour: '2026-11-13T10', session: 'remote-s1', login: 'acct-1', project: null,
    project_why: 'outside_a_repository', branch: null,
    input_uncached: 0, cache_write: 0, cache_read: 0, output: outTokens, requests: 1,
  }] : [],
  meters: [],
  events: [],
  sessions: outTokens ? [{ provider: 'claude', id: 'remote-s1', first: '2026-11-13T10:00:00Z', last: '2026-11-13T10:00:00Z', tokens: outTokens }] : [],
  meter_readings: [],
  meter_usage: [],
  meter_fields: ['ts', 'session', 'label', 'model', 'week_pct', 'week_reset', 'five_h_pct', 'five_h_reset'],
});

try {
  seedLocalClaude(home);
  fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
  fs.writeFileSync(path.join(home, '.ssh/config'), 'Host box-b\n  HostName box-b.invalid\n');

  const fakeSsh = `#!${process.execPath}
import fs from 'node:fs';
process.stdin.resume();
process.stdin.on('end', () => {
  const mode = process.env.FIXTURE_SSH_MODE || 'valid';
  if (mode === 'offline') process.exit(255);
  if (mode === 'valid') process.stdout.write(fs.readFileSync(process.env.FIXTURE_REMOTE_SCAN, 'utf8'));
  else if (mode === 'truncated') process.stdout.write(fs.readFileSync(process.env.FIXTURE_REMOTE_SCAN, 'utf8').slice(0, 130));
  else if (mode === 'empty_obj') process.stdout.write('{}');
  else if (mode === 'motd') process.stdout.write('Welcome to box-b\\n' + fs.readFileSync(process.env.FIXTURE_REMOTE_SCAN, 'utf8'));
  else if (mode === 'empty_valid') process.stdout.write(fs.readFileSync(process.env.FIXTURE_EMPTY_SCAN, 'utf8'));
});`;
  fs.writeFileSync(path.join(bin, 'ssh'), fakeSsh, { mode: 0o755 });

  const remoteScanFile = path.join(tmp, 'remote-valid.json');
  const emptyScanFile = path.join(tmp, 'remote-empty.json');
  fs.writeFileSync(remoteScanFile, JSON.stringify(makeValidScan('box-b', 200000)));
  fs.writeFileSync(emptyScanFile, JSON.stringify(makeValidScan('box-b', 0)));

  const invoke = (args, extraEnv = {}) => spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], {
    cwd: tmp, env: { ...env, FIXTURE_REMOTE_SCAN: remoteScanFile, FIXTURE_EMPTY_SCAN: emptyScanFile, ...extraEnv },
    encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });

  // 1. Seed a valid run-keep/box-b.json with an answering run.
  const store1 = path.join(tmp, 'store1');
  const baseRun = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], { WORTHIT_HOME: store1, FIXTURE_SSH_MODE: 'valid' });
  assert.equal(baseRun.status, 0, baseRun.stderr);
  const keepBoxB = path.join(store1, 'run-keep/box-b.json');
  const savedBytesBefore = fs.readFileSync(keepBoxB);
  assert.ok(savedBytesBefore.length > 200);

  // 2. Truncated SSH JSON (exit 0, >2 bytes) must NOT overwrite run-keep/box-b.json, must mark box-b missing, floor proof, and exit 3 on weekly.
  const truncJson = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], { WORTHIT_HOME: store1, FIXTURE_SSH_MODE: 'truncated' });
  assert.equal(truncJson.status, 0, truncJson.stderr);
  const truncData = JSON.parse(truncJson.stdout);
  assert.deepEqual(fs.readFileSync(keepBoxB), savedBytesBefore, 'truncated SSH output must preserve run-keep/box-b.json');
  assert.ok(truncData.machines_missing.some(m => m.machine === 'box-b' && m.saved_scan_at), 'box-b marked missing with saved_scan_at');
  assert.equal(truncData.plans.find(p => p.key === 'claude').proof, 'floor', 'truncated SSH scan demotes plan to floor');

  const truncWeekly = invoke(['weekly', '--hosts', 'box-b', '--no-files'], { WORTHIT_HOME: store1, FIXTURE_SSH_MODE: 'truncated' });
  assert.equal(truncWeekly.status, 3, `weekly must exit 3 on truncated SSH scan (got ${truncWeekly.status}): ${truncWeekly.stderr}`);
  const truncWeeklyJson = JSON.parse(truncWeekly.stdout);
  assert.equal(truncWeeklyJson.safe_to_post, false);
  assert.deepEqual(fs.readFileSync(keepBoxB), savedBytesBefore);

  // 3. No prior run-keep: truncated, `{}` (missing required fields), and MOTD-prefixed stdout must all fail closed.
  for (const mode of ['truncated', 'empty_obj', 'motd']) {
    const store = path.join(tmp, 'cold-' + mode);
    const r = invoke(['weekly', '--hosts', 'box-b', '--no-files'], { WORTHIT_HOME: store, FIXTURE_SSH_MODE: mode });
    assert.equal(r.status, 3, `${mode}: weekly must exit 3 without run-keep (got ${r.status})`);
    const w = JSON.parse(r.stdout);
    assert.equal(w.safe_to_post, false, `${mode}: safe_to_post must be false`);
    assert.ok(w.machines_missing.some(m => m.machine === 'box-b' && m.saved_scan_at === null), `${mode}: box-b missing with null saved_scan_at`);
    assert.equal(w.plans.find(p => p.plan === 'Claude Ultra').proof, 'floor', `${mode}: claude plan must be floor`);
    assert.ok(!fs.existsSync(path.join(store, 'run-keep/box-b.json')), `${mode}: invalid scan must not persist to run-keep`);
  }

  // 4. Corrupt run-keep/box-b.json on disk when SSH is offline must NOT be copied to runDir or mark box-b answered.
  const storeCorruptKeep = path.join(tmp, 'corrupt-keep');
  fs.mkdirSync(path.join(storeCorruptKeep, 'run-keep'), { recursive: true });
  fs.writeFileSync(path.join(storeCorruptKeep, 'run-keep/box-b.json'), '{"host":"box-b"');
  const offlineWeekly = invoke(['weekly', '--hosts', 'box-b', '--no-files'], { WORTHIT_HOME: storeCorruptKeep, FIXTURE_SSH_MODE: 'offline' });
  assert.equal(offlineWeekly.status, 3, `corrupt run-keep + offline ssh must exit 3 (got ${offlineWeekly.status})`);
  const offlineData = JSON.parse(offlineWeekly.stdout);
  assert.equal(offlineData.safe_to_post, false);
  assert.ok(offlineData.machines_missing.some(m => m.machine === 'box-b' && m.saved_scan_at === null));

  // 5. Corrupt local scan (exit 0) must fail closed (exit 1) and preserve run-keep/local.json.
  const localKeep = path.join(store1, 'run-keep/local.json');
  const localBytesBefore = fs.readFileSync(localKeep);
  const badPy = path.join(tmp, 'bad-py-bin');
  fs.mkdirSync(badPy, { recursive: true });
  for (const name of fs.readdirSync(bin)) fs.symlinkSync(path.join(bin, name), path.join(badPy, name));
  fs.unlinkSync(path.join(badPy, 'python3'));
  fs.writeFileSync(path.join(badPy, 'python3'), `#!${process.execPath}
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args[0]?.endsWith('extract_usage.py')) { process.stdout.write('{"host":"local"'); process.exit(0); }
const r = spawnSync(${JSON.stringify(python)}, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);`, { mode: 0o755 });
  const badLocal = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
    WORTHIT_HOME: store1, PATH: badPy,
  });
  assert.equal(badLocal.status, 1, `corrupt local JSON must exit 1 (got ${badLocal.status})`);
  assert.equal(badLocal.stdout, '');
  assert.deepEqual(fs.readFileSync(localKeep), localBytesBefore, 'corrupt local JSON must preserve run-keep/local.json');

  // 6. WORTHIT_REUSE must not copy corrupt run-keep/*.json into runDir.
  const reuseStore = path.join(tmp, 'reuse-store');
  fs.cpSync(store1, reuseStore, { recursive: true });
  fs.writeFileSync(path.join(reuseStore, 'run-keep/box-b.json'), '{broken');
  const reused = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], {
    WORTHIT_HOME: reuseStore, WORTHIT_REUSE: '1', FIXTURE_SSH_MODE: 'valid',
  });
  assert.equal(reused.status, 0, reused.stderr);
  assert.equal(JSON.parse(reused.stdout).machines, 2);

  // 7. Direct Python core/merge_scans.py & core/weekly.py fail closed on invalid-shape JSON, while valid empty SSH scan succeeds.
  const pyRun = path.join(tmp, 'py-run'), pyKeep = path.join(tmp, 'py-keep'), pyOut = path.join(tmp, 'py-out');
  fs.mkdirSync(pyRun); fs.mkdirSync(pyKeep);
  fs.writeFileSync(path.join(pyRun, 'local.json'), fs.readFileSync(localKeep));
  fs.writeFileSync(path.join(pyRun, 'box-b.json'), '{}');
  const mFail = spawnSync(python, [path.join(root, 'core/merge_scans.py'), pyRun, pyKeep], { cwd: root, env, encoding: 'utf8' });
  assert.notEqual(mFail.status, 0, 'merge_scans.py must fail closed on {}');
  assert.ok(mFail.stderr.includes('box-b.json'));
  const wFail = spawnSync(python, [path.join(root, 'core/weekly.py'), pyRun], { cwd: root, env: { ...env, WORTHIT_OUT: pyOut }, encoding: 'utf8' });
  assert.notEqual(wFail.status, 0, 'weekly.py must fail closed on {}');
  assert.ok(wFail.stderr.includes('box-b.json'));

  const validEmptyStore = path.join(tmp, 'valid-empty-store');
  const validEmpty = invoke(['weekly', '--hosts', 'box-b', '--no-files'], { WORTHIT_HOME: validEmptyStore, FIXTURE_SSH_MODE: 'empty_valid' });
  assert.equal(validEmpty.status, 0, validEmpty.stderr);
  assert.equal(JSON.parse(validEmpty.stdout).safe_to_post, true);
  assert.equal(JSON.parse(validEmpty.stdout).plans.find(p => p.plan === 'Claude Ultra').proof, 'measured');

  console.log('scan-json-validation: PASS');
} finally {
  isolated.cleanup();
}
