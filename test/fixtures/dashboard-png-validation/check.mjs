// F9 regression: dashboard PNG renders to scratch and validates exit status, freshness, and PNG structure before overwriting destination.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { installChromeStub, fixturePng } from '../../support/chrome-stub.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, bin, env } = isolated;
const chromeStub = installChromeStub(bin);
const chromeTrace = path.join(tmp, 'chrome-trace.jsonl');
Object.assign(env, {
  NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`,
  PYTHONPATH: support,
  WORTHIT_TEST_CHROME: chromeStub,
  FIXTURE_CHROME_TRACE: chromeTrace,
});

try {
  // Failing/stale modes must leave pre-existing stale PNG untouched and never claim write in audit or stdout.
  for (const mode of ['none', 'invalid', 'truncated', 'broken-exit2', 'short-exit2', 'filter-exit2', 'crc-exit2', 'old', 'signal']) {
    const outDir = path.join(tmp, 'out-' + mode);
    fs.mkdirSync(outDir);
    const stalePath = path.join(outDir, '2026-11-14-worthit.png');
    fs.writeFileSync(stalePath, 'STALE_NOT_A_PNG');
    fs.utimesSync(stalePath, 1, 1);

    const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--hosts', 'none', '--git', 'no', '--ai', 'no'], {
      cwd: outDir, input: '',
      env: { ...env, COLUMNS: '120', LINES: '40', WORTHIT_HOME: path.join(tmp, 'store-' + mode), FIXTURE_CHROME_MODE: mode },
      encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
    });
    assert.equal(r.status, 0, `${mode}: ${r.stderr}`);
    assert.equal(fs.readFileSync(stalePath, 'utf8'), 'STALE_NOT_A_PNG', `${mode}: stale destination PNG must remain untouched`);
    assert.doesNotMatch(r.stdout, /2026-11-14-worthit\.png/, `${mode}: stdout must not claim stale PNG was saved`);
    const audit = fs.readFileSync(path.join(outDir, '2026-11-14-worthit-audit.log'), 'utf8');
    assert.doesNotMatch(audit, /write\s+\.\/2026-11-14-worthit\.png/, `${mode}: audit log must not claim write for failed/stale PNG`);
    assert.match(audit, /dashboard PNG not written:/, `${mode}: audit log discloses why PNG was not written`);
  }

  // Healthy exit0 mode replaces stale file with fresh valid PNG and logs write. So does exit2: the PNG is valid, only Chrome's
  // end was not (#243).
  let writtenBytes;
  for (const okMode of ['exit0', 'exit2']) {
  const okDir = path.join(tmp, 'out-' + okMode);
  fs.mkdirSync(okDir);
  const okPng = path.join(okDir, '2026-11-14-worthit.png');
  fs.writeFileSync(okPng, 'STALE_NOT_A_PNG');
  fs.utimesSync(okPng, 1, 1);

  const okRes = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--hosts', 'none', '--git', 'no', '--ai', 'no'], {
    cwd: okDir, input: '',
    env: { ...env, COLUMNS: '120', LINES: '40', WORTHIT_HOME: path.join(tmp, 'store-' + okMode), FIXTURE_CHROME_MODE: okMode },
    encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.match(okRes.stdout, /2026-11-14-worthit\.png/);
  const okAudit = fs.readFileSync(path.join(okDir, '2026-11-14-worthit-audit.log'), 'utf8');
  assert.match(okAudit, /write\s+\.\/2026-11-14-worthit\.png/);
  writtenBytes = fs.readFileSync(okPng); assert.deepEqual(writtenBytes, fixturePng(), okMode);
  }

  // Validate exported validPng helper directly.
  const { validPng } = await import('../../../src/card.mjs');
  assert.equal(typeof validPng, 'function');
  assert.equal(validPng(writtenBytes), true);
  assert.equal(validPng(fixturePng(800, 600)), true);
  assert.equal(validPng(fixturePng(800, 600), 1600, 900), false);
  assert.equal(validPng(Buffer.from('not a PNG')), false);
  assert.equal(validPng(writtenBytes.subarray(0, writtenBytes.length - 15)), false);

  console.log('dashboard-png-validation: PASS');
} finally {
  isolated.cleanup();
}
