// F7 regression: failing/corrupt .jsonl.zst archives must fail zopen(), record errors, never poison scan-cache.db, and surface floor proof.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, bin, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });
delete env.WORTHIT_NO_CACHE;

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

const runExtractor = (extraEnv = {}) => {
  const r = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
    cwd: root, env: { ...env, WORTHIT_PROGRESS: '1', ...extraEnv }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return { out: JSON.parse(r.stdout), stderr: r.stderr };
};

const assertNotPoisoned = (label, extraEnv) => {
  const store = path.join(tmp, 'store-' + label);
  const badZst = path.join(home, '.claude/session-archive/bad.jsonl.zst');
  const r1 = runExtractor({ WORTHIT_HOME: store, ...extraEnv });
  assert.ok(r1.out.errors.some(e => e.provider === 'claude' && e.class === 'corrupt_archive'), `${label} run1 records corrupt zst error`);
  assert.ok(r1.out.error_count >= 1);

  const cacheDb = new DatabaseSync(path.join(store, 'scan-cache.db'), { readOnly: true });
  const cachedRow = cacheDb.prepare('SELECT path FROM files WHERE path LIKE ?').get('%bad.jsonl.zst');
  cacheDb.close();
  assert.equal(cachedRow, undefined, `${label} must NOT cache corrupt bad.jsonl.zst in scan-cache.db`);

  const r2 = runExtractor({ WORTHIT_HOME: store, ...extraEnv });
  assert.ok(!r2.stderr.split('\n').some(l => l.startsWith('@c\t') && l.includes('bad.jsonl.zst')), `${label} run2 must not emit @c cache hit for corrupt archive`);
  assert.ok(r2.out.errors.some(e => e.provider === 'claude' && e.class === 'corrupt_archive'), `${label} run2 still reports error`);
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

  const badZst = path.join(home, '.claude/session-archive/bad.jsonl.zst');
  fs.mkdirSync(path.dirname(badZst), { recursive: true });
  fs.writeFileSync(badZst, 'not-a-valid-zstd-frame\n');

  // 1. Default isolated env (no zstd binary -> compression.zstd path).
  assertNotPoisoned('compression-zstd', {});

  // 2. Failing zstd binary stub on PATH (tests Popen exit-code handling deterministically).
  const zstdBin = path.join(tmp, 'zstd-stub-bin');
  fs.mkdirSync(zstdBin, { recursive: true });
  for (const name of fs.readdirSync(bin)) fs.symlinkSync(path.join(bin, name), path.join(zstdBin, name));
  fs.writeFileSync(path.join(zstdBin, 'zstd'), `#!/bin/sh\necho "zstd: corrupt input" >&2\nexit 1\n`, { mode: 0o755 });
  assertNotPoisoned('zstd-stub', { PATH: zstdBin });

  // 3. Real zstd binary if installed on host.
  const realZstd = ['/opt/homebrew/bin/zstd', '/usr/bin/zstd', '/usr/local/bin/zstd'].find(p => fs.existsSync(p));
  if (realZstd) {
    const realBin = path.join(tmp, 'zstd-real-bin');
    fs.mkdirSync(realBin, { recursive: true });
    for (const name of fs.readdirSync(bin)) fs.symlinkSync(path.join(bin, name), path.join(realBin, name));
    fs.symlinkSync(realZstd, path.join(realBin, 'zstd'));
    assertNotPoisoned('zstd-real', { PATH: realBin });
  }

  // 4. Full CLI with zstd stub surfaces floor proof and scan_errors.
  const cliStore = path.join(tmp, 'cli-store');
  const cli = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
    cwd: tmp, env: { ...env, WORTHIT_HOME: cliStore, PATH: zstdBin }, encoding: 'utf8', maxBuffer: 16 << 20,
  });
  assert.equal(cli.status, 0, cli.stderr);
  const D = JSON.parse(cli.stdout);
  assert.equal(D.plans.find(p => p.key === 'claude').proof, 'floor');
  assert.ok(D.scan_errors.length > 0);

  console.log('corrupt-zst-archive: PASS');
} finally {
  isolated.cleanup();
}
