// #185: GitHub search answers rate_limited. Fewer search requests per run, one bounded wait when GitHub names
// the reset (Retry-After or x-ratelimit-reset), one retry, then today's rate_limited behaviour.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';

const folder = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(folder, '../../..');
const support = path.join(root, 'test/support'), sources = path.join(root, 'test/sources');
const isolated = isolatedEnvironment(), { tmp, home, bin, python, env } = isolated;
const trace = path.join(tmp, 'commands.jsonl');
Object.assign(env, {
  NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support, FIXTURE_MACHINE: 'box-a', FIXTURE_TMP: tmp,
  FIXTURE_PYTHON: python, FIXTURE_TRACE: trace, FIXTURE_SOURCES: sources, FIXTURE_ACCOUNTS: JSON.stringify(['coder-a', 'coder-b']),
  WORTHIT_TEST_WAIT_CAP_MS: '1500',   // the 60 s cap, shortened so the fixture never sleeps long
});
const quote = v => "'" + v.replaceAll("'", "'\\''") + "'";
const WAIT = /^worthit: git source rate_limited: waiting (\d+)s once, then asking again$/;
const run = (store, limit) => {
  fs.rmSync(path.join(tmp, 'search-count'), { force: true });
  const before = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean).length : 0;
  const started = performance.now();
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--days', '7', '--hosts', 'none', '--git', 'yes', '--ai', 'no'], {
    cwd: tmp, env: { ...env, WORTHIT_HOME: store, FIXTURE_LIMIT: JSON.stringify(limit) }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 60000,
  });
  assert.equal(r.status, 0, r.stderr || r.error || r.stdout);
  const calls = fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean).slice(before).map(JSON.parse);
  const searches = calls.filter(c => c.command === 'gh' && c.args.includes('search/issues')).length;
  const stderr = r.stderr.split('\n').map(l => l.replace(/^\r\x1b\[K/, '')).filter(Boolean);
  const data = JSON.parse(r.stdout), gh = data.git.coverage.sources.filter(s => s.source.startsWith('gh:'));
  const result = { searches, waits: stderr.filter(l => WAIT.test(l)), stderr, data, gh, secs: (performance.now() - started) / 1000 };
  console.log(`  ${JSON.stringify(limit)}: ${searches} search requests, waits ${JSON.stringify(result.waits)}, gh ${JSON.stringify(gh.map(s => s.reason ?? 'answered'))}`);
  return result;
};
const classOnly = lines => { for (const l of lines) assert.doesNotMatch(l, /coder-|example-lab|project-|github\.com|box-/, `stderr names an account, host or repository: ${l}`); };

try {
  const mat = spawnSync(python, [path.join(support, 'materialize.py'), path.join(sources, 'box-a'), home], { env, encoding: 'utf8' });
  assert.equal(mat.status, 0, mat.stderr);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(folder, 'gh.mjs'))} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'usagemeter'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(support, 'commands.mjs'))} usagemeter "$@"\n`, { mode: 0o755 });

  // 1. Request count. An empty store with two accounts asks each account twice (the last 14 days, then the
  //    earlier 10 weeks in one range), not in 12 weekly slices each (24 requests before #185).
  const full = path.join(tmp, 'store-full');
  const r1 = run(full, {});
  assert.equal(r1.searches, 4, 'an empty store asks 2 search ranges per account, not 12 weekly slices');
  assert.equal(r1.waits.length, 0);
  assert.equal(r1.data.git.coverage.prs, true);
  const counted = r1.data.git.merged_prs;
  // The same day again: one incremental range per account.
  assert.equal(run(full, {}).searches, 2, 'a run with a watermark asks 1 range per account');

  // 2. One rate-limited answer with Retry-After: wait once (named on stderr, class only), ask once more, answer.
  const r2 = run(path.join(tmp, 'store-retry'), { after: 3, retryAfter: '1' });
  assert.equal(r2.searches, 5, '4 ranges plus one retry');
  assert.deepEqual(r2.waits, ['worthit: git source rate_limited: waiting 1s once, then asking again']);
  assert.ok(r2.secs >= 1, 'the wait really happened');
  classOnly(r2.stderr);
  assert.ok(r2.gh.every(s => s.answered), 'the retry answered');
  assert.equal(r2.data.git.coverage.prs, true);
  assert.equal(r2.data.git.merged_prs, counted);

  // 3. GitHub keeps answering 403: one wait per run in all (not one per account), one retry, then today's
  //    behaviour: rate_limited for each account, stored PRs still count, comparisons dropped (partial PR count).
  const r3 = run(full, { after: 0, always: true, retryAfter: '1' });
  assert.equal(r3.searches, 3, 'first account: ask + one retry; second account: ask once, no second wait');
  assert.equal(r3.waits.length, 1, 'a single wait per run');
  classOnly(r3.stderr);
  assert.deepEqual(r3.gh.map(s => s.reason), ['rate_limited', 'rate_limited']);
  assert.equal(r3.stderr.filter(l => l === 'worthit: git source did not answer (rate_limited)').length, 2);
  assert.equal(r3.data.git.coverage.prs, false);
  assert.equal(r3.data.git.merged_prs, counted, 'stored PRs still count');
  assert.equal(r3.data.git.usd_per_pr_change_pct, null, 'per-PR cost is not compared on a partial PR count');

  // 4. The reset is past the cap (x-ratelimit-reset 120 s away, no Retry-After): no wait, no retry.
  const r4 = run(path.join(tmp, 'store-cap'), { after: 0, always: true, resetIn: 120 });
  assert.equal(r4.searches, 2, 'one request per account, no retry');
  assert.equal(r4.waits.length, 0, 'a reset beyond the cap is not waited for');
  assert.ok(r4.secs < 1.5, 'no sleep');
  assert.deepEqual(r4.gh.map(s => s.reason), ['rate_limited', 'rate_limited']);
  assert.equal(r4.data.git.coverage.prs, false);

  // 5. Rate limit with x-ratelimit-reset inside the cap and no Retry-After: wait until the reset, then answer.
  const r5 = run(path.join(tmp, 'store-reset'), { after: 0, resetIn: 0 });
  assert.equal(r5.searches, 5);
  assert.equal(r5.waits.length, 1);
  assert.ok(r5.gh.every(s => s.answered));

  console.log('gh-search-rate-limit: PASS');
} finally {
  isolated.cleanup();
}
