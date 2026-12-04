// F4 regression: gh watermarks must always include the username (even at index 0) and migrate unsuffixed keys only when gh_kind_owner matches.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const sources = path.join(root, 'test/sources');
const isolated = isolatedEnvironment(), { tmp, home, bin, python, env } = isolated;
const trace = path.join(tmp, 'commands.jsonl');
Object.assign(env, {
  NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`,
  PYTHONPATH: support,
  FIXTURE_MACHINE: 'box-a',
  FIXTURE_TMP: tmp,
  FIXTURE_PYTHON: python,
  FIXTURE_TRACE: trace,
  FIXTURE_SOURCES: sources,
});

const quote = v => "'" + v.replaceAll("'", "'\\''") + "'";
const runCli = (args, store, accounts) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], {
    cwd: tmp,
    env: { ...env, WORTHIT_HOME: store, FIXTURE_ACCOUNTS: JSON.stringify(accounts) },
    encoding: 'utf8',
    maxBuffer: 16 << 20,
    timeout: 30000,
  });
  assert.equal(r.status, 0, r.stderr || r.error || r.stdout);
  return JSON.parse(r.stdout);
};

try {
  const mat = spawnSync(python, [path.join(support, 'materialize.py'), path.join(sources, 'box-a'), home], { env, encoding: 'utf8' });
  assert.equal(mat.status, 0, mat.stderr);
  for (const command of ['gh', 'usagemeter']) {
    fs.writeFileSync(path.join(bin, command), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(support, 'commands.mjs'))} ${command} "$@"\n`, { mode: 0o755 });
  }

  // 1. Active account switch on the SAME store: coder-a -> coder-b.
  const store1 = path.join(tmp, 'store-switch');
  const r1 = runCli(['--json', '--no-files', '--days', '21', '--hosts', 'none', '--git', 'yes', '--ai', 'no'], store1, ['coder-a']);
  assert.equal(r1.git.merged_prs, 1, 'coder-a run1 finds its 1 PR in current 7d window');
  assert.equal(r1.git.sources.github, 2, 'coder-a run1 finds its 2 PRs in 14d window');

  const db1 = new DatabaseSync(path.join(store1, 'worthit.db'), { readOnly: true });
  const metaKeys1 = db1.prepare('SELECT k FROM meta').all().map(r => r.k);
  db1.close();
  assert.ok(metaKeys1.includes('gh_kind_from_ms:coder-a'), 'index-0 account must use suffixed gh_kind_from_ms:coder-a');
  assert.ok(metaKeys1.includes('gh_kind_fetched_ms:coder-a'), 'index-0 account must use suffixed gh_kind_fetched_ms:coder-a');
  assert.ok(!metaKeys1.includes('gh_kind_from_ms'), 'must not write unsuffixed gh_kind_from_ms');

  const traceOffset = fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).length;
  const r2 = runCli(['--json', '--no-files', '--days', '21', '--hosts', 'none', '--git', 'yes', '--ai', 'no'], store1, ['coder-b']);
  assert.equal(r2.git.coverage.prs, true);
  assert.equal(r2.git.merged_prs, 3, 'switching to coder-b must backfill coder-b PRs (1 coder-a + 2 coder-b in 7d = 3)');
  assert.equal(r2.git.sources.github, 5, 'switching to coder-b must backfill all 3 coder-b PRs (2 + 3 = 5 in 14d)');

  const queries2 = fs.readFileSync(trace, 'utf8').trim().split('\n').slice(traceOffset).filter(Boolean).map(JSON.parse)
    .filter(c => c.command === 'gh' && c.args[0] === 'api');
  assert.ok(queries2.some(c => c.args.some(a => a.includes('author:coder-b') && a.includes('..2026-10-31T12:00:00Z'))), 'coder-b queried earlier history window');

  // 2. Real legacy origin/dev store (unsuffixed keys only, no recorded owner):
  // must NOT be trusted for coder-b, must backfill coder-b, write suffixed keys, remove obsolete unsuffixed keys,
  // and use the migrated scoped watermark on subsequent runs (only 1 incremental query).
  const nowMs = Date.parse('2026-11-14T12:00:00Z');
  const storeLegacy = path.join(tmp, 'store-legacy-upgrade');
  fs.mkdirSync(storeLegacy, { recursive: true });
  const db2 = new DatabaseSync(path.join(storeLegacy, 'worthit.db'));
  db2.exec('CREATE TABLE pr_kind (key TEXT PRIMARY KEY, merged_ms INTEGER, kind TEXT); CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);');
  db2.prepare('INSERT INTO meta VALUES (?, ?)').run('gh_kind_from_ms', String(nowMs - 84 * 864e5));
  db2.prepare('INSERT INTO meta VALUES (?, ?)').run('gh_kind_fetched_ms', String(nowMs));
  db2.close();
  const rLegacyB = runCli(['--json', '--no-files', '--days', '21', '--hosts', 'none', '--git', 'yes', '--ai', 'no'], storeLegacy, ['coder-b']);
  assert.equal(rLegacyB.git.merged_prs, 2, 'unowned legacy watermark must not drop coder-b 7d PRs');
  assert.equal(rLegacyB.git.sources.github, 3, 'unowned legacy watermark must not drop coder-b 14d PRs');

  const db2After = new DatabaseSync(path.join(storeLegacy, 'worthit.db'), { readOnly: true });
  const metaKeys2 = db2After.prepare('SELECT k FROM meta').all().map(r => r.k);
  db2After.close();
  assert.ok(metaKeys2.includes('gh_kind_from_ms:coder-b'), 'migrated store writes gh_kind_from_ms:coder-b');
  assert.ok(metaKeys2.includes('gh_kind_fetched_ms:coder-b'), 'migrated store writes gh_kind_fetched_ms:coder-b');
  assert.ok(!metaKeys2.includes('gh_kind_from_ms') && !metaKeys2.includes('gh_kind_fetched_ms'), 'obsolete unsuffixed keys are cleaned up after migration');

  const traceOffset2 = fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).length;
  runCli(['--json', '--no-files', '--days', '21', '--hosts', 'none', '--git', 'yes', '--ai', 'no'], storeLegacy, ['coder-b']);
  const queriesAfterMigration = fs.readFileSync(trace, 'utf8').trim().split('\n').slice(traceOffset2).filter(Boolean).map(JSON.parse)
    .filter(c => c.command === 'gh' && c.args.includes('search/issues'));
  assert.equal(queriesAfterMigration.length, 1, 'migrated scoped watermark makes subsequent runs incremental (1 search query)');
  assert.ok(queriesAfterMigration[0].args.some(a => a.includes('2026-11-13T12:00:00Z..2026-11-14T12:00:00Z')));

  // 3. Multi-author isolation: reversing account order keeps each author's scoped watermark incremental with 1 query each.
  const traceOffset3 = fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).length;
  runCli(['--json', '--no-files', '--days', '21', '--hosts', 'none', '--git', 'yes', '--ai', 'no'], store1, ['coder-b', 'coder-a']);
  const queriesReversed = fs.readFileSync(trace, 'utf8').trim().split('\n').slice(traceOffset3).filter(Boolean).map(JSON.parse)
    .filter(c => c.command === 'gh' && c.args.includes('search/issues'));
  assert.equal(queriesReversed.length, 2, 'both already-backfilled authors do 1 incremental search query each regardless of order');
  assert.ok(queriesReversed.some(c => c.args.some(a => a.includes('author:coder-a'))));
  assert.ok(queriesReversed.some(c => c.args.some(a => a.includes('author:coder-b'))));

  console.log('gh-multi-account-watermark: PASS');
} finally {
  isolated.cleanup();
}
