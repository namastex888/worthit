// #185: GitHub search answers rate_limited. Fewer search requests per run, one bounded wait when GitHub names
// the reset (Retry-After, or x-ratelimit-reset with x-ratelimit-remaining 0), one retry, then today's rate_limited behaviour.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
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
// cap: a per-case WORTHIT_TEST_WAIT_CAP_MS, to put a deadline exactly on the (shortened) cap
// more: extra environment for this run (the colour variables of case 14)
const run = (store, limit, search = {}, extra = [], cap = null, more = {}) => {
  for (const f of ['search-count', 'fault-count']) fs.rmSync(path.join(tmp, f), { force: true });
  const before = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean).length : 0;
  const started = performance.now();
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--days', '7', '--hosts', 'none', '--git', 'yes', '--ai', 'no'], {
    cwd: tmp, env: { ...env, WORTHIT_HOME: store, FIXTURE_LIMIT: JSON.stringify(limit), FIXTURE_SEARCH: JSON.stringify(search), FIXTURE_EXTRA: JSON.stringify(extra), ...(cap ? { WORTHIT_TEST_WAIT_CAP_MS: String(cap) } : {}), ...more }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 60000,
  });
  assert.equal(r.status, 0, r.stderr || r.error || r.stdout);
  const calls = fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean).slice(before).map(JSON.parse);
  const searches = calls.filter(c => c.command === 'gh' && c.args.includes('search/issues')).length;
  const stderr = r.stderr.split('\n').map(l => l.replace(/^\r\x1b\[K/, '')).filter(Boolean);
  const data = JSON.parse(r.stdout), gh = data.git.coverage.sources.filter(s => s.source.startsWith('gh:'));
  const result = { calls, searches, waits: stderr.filter(l => WAIT.test(l)), stderr, data, gh, secs: (performance.now() - started) / 1000 };
  console.log(`  ${JSON.stringify({ ...limit, ...search })}: ${searches} gh api search invocations, waits ${JSON.stringify(result.waits)}, gh ${JSON.stringify(gh.map(s => s.reason ?? 'answered'))}`);
  return result;
};
// what the store kept: the account's history mark and whether a pull request row is there
const stored = (store, account, key) => {
  const db = new DatabaseSync(path.join(store, 'worthit.db'), { readOnly: true });
  try {
    const mark = k => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? null;
    return { from: mark('gh_kind_from_ms:' + account), at: mark('gh_kind_fetched_ms:' + account), has: !!db.prepare('SELECT 1 FROM pr_kind WHERE key = ?').get(key) };
  } finally { db.close(); }
};
const failures = [];
// each case reports on its own, so one run shows every case's result; the fixture fails if any case did
const step = (name, fn) => {
  try { fn(); console.log(`  PASS ${name}`); } catch (e) { failures.push(name); console.log(`  FAIL ${name}: ${e.message.split('\n')[0]}`); }
};
const NOW = Date.parse('2026-11-14T12:00:00Z'), DAY = 86400000;
const classOnly = lines => { for (const l of lines) assert.doesNotMatch(l, /coder-|example-lab|project-|github\.com|box-/, `stderr names an account, host or repository: ${l}`); };

try {
  const mat = spawnSync(python, [path.join(support, 'materialize.py'), path.join(sources, 'box-a'), home], { env, encoding: 'utf8' });
  assert.equal(mat.status, 0, mat.stderr);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(folder, 'gh.mjs'))} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'usagemeter'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(support, 'commands.mjs'))} usagemeter "$@"\n`, { mode: 0o755 });

  // Counts below are `gh api` invocations (one per searched range; a stub answer can hold several pages).
  // 1. Request count. An empty store with two accounts asks each account twice (the last 14 days, then the
  //    earlier 10 weeks in one range), not in 12 weekly slices each (24 requests before #185).
  const full = path.join(tmp, 'store-full');
  let counted = null;
  step('1 empty store: 2 ranges per account, then 1 with a watermark', () => {
    const r1 = run(full, {});
    assert.equal(r1.searches, 4, 'an empty store asks 2 search ranges per account, not 12 weekly slices');
    assert.equal(r1.waits.length, 0);
    assert.equal(r1.data.git.coverage.prs, true);
    counted = r1.data.git.merged_prs;
    // The same day again: one incremental range per account.
    assert.equal(run(full, {}).searches, 2, 'a run with a watermark asks 1 range per account');
  });

  // 2. One rate-limited answer with Retry-After and a reset that does not bind: wait once (named on stderr, class
  //    only), ask once more, answer.
  step('2 Retry-After 1 s, reset not binding: one wait, one retry, answered', () => {
    const r2 = run(path.join(tmp, 'store-retry'), { after: 3, retryAfter: '1', resetIn: 0 });
    assert.equal(r2.searches, 5, '4 ranges plus one retry');
    assert.deepEqual(r2.waits, ['worthit: git source rate_limited: waiting 1s once, then asking again']);
    assert.ok(r2.secs >= 1, 'the wait really happened');
    classOnly(r2.stderr);
    assert.ok(r2.gh.every(s => s.answered), 'the retry answered');
    assert.equal(r2.data.git.coverage.prs, true);
    assert.equal(r2.data.git.merged_prs, counted);
  });

  // 3. GitHub keeps answering 403: one wait per run in all (not one per account), one retry, then today's
  //    behaviour: rate_limited for each account, stored PRs still count, comparisons dropped (partial PR count).
  step('3 repeated 403: one wait per run, stored PRs count, no comparison', () => {
    const r3 = run(full, { after: 0, always: true, retryAfter: '1', resetIn: 0 });
    assert.equal(r3.searches, 3, 'first account: ask + one retry; second account: ask once, no second wait');
    assert.equal(r3.waits.length, 1, 'a single wait per run');
    classOnly(r3.stderr);
    assert.deepEqual(r3.gh.map(s => s.reason), ['rate_limited', 'rate_limited']);
    assert.equal(r3.stderr.filter(l => l === 'worthit: git source did not answer (rate_limited)').length, 2);
    assert.equal(r3.data.git.coverage.prs, false);
    assert.equal(r3.data.git.merged_prs, counted, 'stored PRs still count');
    assert.equal(r3.data.git.usd_per_pr_change_pct, null, 'per-PR cost is not compared on a partial PR count');
  });

  // 4. The reset is past the cap (x-ratelimit-reset 120 s away, no Retry-After): no wait, no retry.
  step('4 reset past the cap: no wait, no retry', () => {
    const r4 = run(path.join(tmp, 'store-cap'), { after: 0, always: true, resetIn: 120 });
    assert.equal(r4.searches, 2, 'one request per account, no retry');
    assert.equal(r4.waits.length, 0, 'a reset beyond the cap is not waited for');
    assert.deepEqual(r4.gh.map(s => s.reason), ['rate_limited', 'rate_limited']);
    assert.equal(r4.data.git.coverage.prs, false);
  });

  // 5. Rate limit with x-ratelimit-reset inside the cap and no Retry-After: wait until the reset, then answer.
  step('5 reset inside the cap, no Retry-After: wait, answered', () => {
    const r5 = run(path.join(tmp, 'store-reset'), { after: 0, resetIn: 0 });
    assert.equal(r5.searches, 5);
    assert.equal(r5.waits.length, 1);
    assert.ok(r5.gh.every(s => s.answered));
  });

  // 6. F2: an exhausted bucket (remaining 0) waits for the later of Retry-After and its reset. Retry-After 1 s with
  //    the reset 120 s away is past the cap: no wait, no retry, rate_limited.
  step('6 Retry-After 1 s but reset 120 s away: no wait, rate_limited', () => {
    const r6 = run(path.join(tmp, 'store-later-reset'), { after: 0, retryAfter: '1', resetIn: 120 });
    assert.equal(r6.waits.length, 0, 'the reset, not Retry-After, sets the wait');
    assert.equal(r6.searches, 3, 'first account: one ask, no retry; second account: 2 ranges');
    assert.deepEqual(r6.gh.map(s => s.reason ?? 'answered'), ['rate_limited', 'answered']);
    assert.equal(r6.data.git.coverage.prs, false);
  });

  // 7. F3: the one retry after a rate-limit wait fails another way (HTTP 500, timeout): the reason stays rate_limited.
  for (const then of ['500', 'timeout']) step(`7 retry after the wait answers ${then}: rate_limited`, () => {
    const r7 = run(path.join(tmp, 'store-then-' + then), { after: 0, retryAfter: '1', resetIn: 0, then });
    assert.equal(r7.waits.length, 1);
    assert.equal(r7.searches, 4, 'first account: ask + one retry; second account: 2 ranges');
    classOnly(r7.stderr);
    assert.deepEqual(r7.gh.map(s => s.reason ?? 'answered'), ['rate_limited', 'answered']);
    assert.equal(r7.data.git.coverage.prs, false);
  });

  // F2 (second review): x-ratelimit-reset sets a wait only when x-ratelimit-remaining is 0, and the cap is compared
  //    with the deadline itself, before the second the sleep adds past a reset. Both cases set their own cap.
  // 6b. A secondary limit (429, remaining 29, no Retry-After) with a reset 2 s away: no wait (GitHub asks for at least
  //    a minute, past the cap), rate_limited, even under a 3 s cap.
  step('6b 429 with remaining 29, no Retry-After, reset 2 s away: no wait, rate_limited', () => {
    const r = run(path.join(tmp, 'store-secondary'), { after: 0, status: 429, remaining: 29, resetIn: 2 }, {}, [], 3000);
    assert.equal(r.waits.length, 0, 'a reset with requests left does not set a wait');
    assert.equal(r.searches, 3, 'first account: one ask, no retry; second account: 2 ranges');
    classOnly(r.stderr);
    assert.deepEqual(r.gh.map(s => s.reason ?? 'answered'), ['rate_limited', 'answered']);
    assert.equal(r.data.git.coverage.prs, false);
  });
  // 6c. An exhausted bucket whose reset is exactly the cap away (1 s here, the 60 s cap shortened): wait, answered.
  step('6c remaining 0, reset exactly at the cap: wait, answered', () => {
    const r = run(path.join(tmp, 'store-at-cap'), { after: 0, resetIn: 1 }, {}, [], 1000);
    assert.deepEqual(r.waits, ['worthit: git source rate_limited: waiting 2s once, then asking again'], 'the sleep adds a second past the reset');
    assert.equal(r.searches, 5, '4 ranges plus one retry');
    assert.ok(r.gh.every(s => s.answered));
    assert.equal(r.data.git.coverage.prs, true);
  });

  // F1: a search answered 200 is complete only when its unique rows reach total_count and no page says
  // incomplete_results. Pages hold one row each here, so every answer with rows is a multipage answer.
  const target = { author: 'coder-a', number: 1 }, key = 'github.com/example-lab/project-a#1';
  // 8. Short once: the 14-day range misses a row, its halves answer in full. Covered, nothing lost.
  step('8 short read once: the range is split and the halves answer', () => {
    const r8 = run(path.join(tmp, 'store-short-once'), {}, { pageSize: 1, fault: 'drop', target, once: true });
    assert.ok(r8.gh.every(s => s.answered));
    assert.equal(r8.data.git.coverage.prs, true);
    assert.equal(r8.data.git.merged_prs, counted, 'the row the short answer left out is counted');
    assert.equal(r8.searches, 6, 'first account: 14 days, its 2 halves, history; second account: 2 ranges');
  });
  // 9-11. The fault holds at every width: split down to a day, then read_failed (short, incomplete) or page_limit
  //    (more than 1,000 results). Not covered, no watermark, and the newer half that fails stops the older one.
  for (const [fault, reason] of [['drop', 'read_failed'], ['incomplete', 'read_failed'], ['capped', 'page_limit']]) step(`9 ${fault} at every width: ${reason}, no watermark`, () => {
    const store = path.join(tmp, 'store-' + fault), r = run(store, {}, { pageSize: 1, fault, target });
    assert.deepEqual(r.gh.map(s => s.reason ?? 'answered'), [reason, 'answered']);
    assert.equal(r.data.git.coverage.prs, false);
    assert.equal(r.searches, 8, 'first account: 6 narrowing ranges, no older half after a failed newer one; second account: 2');
    const s = stored(store, 'coder-a', key);
    assert.equal(s.at, null, 'the recent mark does not move over a short range');
    assert.equal(s.from, null, 'the history mark does not move over a short range');
  });
  // 12. The short range is in the history: the recent mark moves, the history mark stays at the recent range's
  //    start, and the next run asks the history again and keeps the row.
  step('12 short history range: the mark stays and the next run recovers the row', () => {
    const old = [{ author: 'coder-a', repo: 'project-a', number: 3, merged_at: '2026-10-20T12:00:00Z', title: 'fix: example older repair' }];
    const store = path.join(tmp, 'store-history'), hkey = 'github.com/example-lab/project-a#3';
    const r = run(store, {}, { pageSize: 1, fault: 'drop', target: { author: 'coder-a', number: 3 } }, old);
    assert.deepEqual(r.gh.map(s => s.reason ?? 'answered'), ['read_failed', 'answered']);
    let s = stored(store, 'coder-a', hkey);
    assert.equal(Number(s.at), NOW, 'the recent range answered');
    assert.equal(Number(s.from), NOW - 14 * DAY, 'the history mark does not cross the short range');
    assert.equal(s.has, false);
    run(store, {}, {}, old);
    s = stored(store, 'coder-a', hkey);
    assert.equal(s.has, true, 'the next run asks the history again and keeps the row');
    assert.equal(Number(s.from), NOW - 84 * DAY);
  });

  // 13. F1 (second review): every page carries exactly one #page line with exactly three fields. A second page with
  //    no #page line (its rows still match the first page's total) or a #page line with a fourth field is
  //    read_failed, not split: no other range for that account, neither watermark moves.
  for (const meta of ['missing-second', 'extra']) step(`13 #page line ${meta}: read_failed, no split, no watermark`, () => {
    const store = path.join(tmp, 'store-meta-' + meta), r = run(store, {}, { pageSize: 1, meta, target });
    assert.deepEqual(r.gh.map(s => s.reason ?? 'answered'), ['read_failed', 'answered']);
    assert.equal(r.data.git.coverage.prs, false);
    assert.equal(r.searches, 3, 'first account: the 14-day range once, no halves, no history; second account: 2');
    const s = stored(store, 'coder-a', key);
    assert.equal(s.at, null, 'the recent mark does not move');
    assert.equal(s.from, null, 'the history mark does not move');
  });

  // 14. F1 (third review): gh colours header names on a pipe when CLICOLOR_FORCE is set, and a coloured name ends
  //    the header block, losing the reset. Every gh child gets plain output (NO_COLOR=1, CLICOLOR=0, CLICOLOR_FORCE=0,
  //    no GH_FORCE_TTY): a 429 with remaining 0 and the reset exactly at the (shortened) cap waits once and retries.
  step('14 CLICOLOR_FORCE=1 and GH_FORCE_TTY=1: gh gets plain output, reset at the cap waits once and retries', () => {
    const r = run(path.join(tmp, 'store-colour-env'), { after: 0, status: 429, resetIn: 1 }, {}, [], 1000, { CLICOLOR_FORCE: '1', GH_FORCE_TTY: '1' });
    const gh = r.calls.filter(c => c.command === 'gh');
    assert.ok(gh.some(c => c.args[0] === 'auth') && gh.some(c => c.args.includes('search/issues')), 'auth discovery and the searches ran');
    for (const c of gh) assert.deepEqual(c.env, { NO_COLOR: '1', CLICOLOR: '0', CLICOLOR_FORCE: '0' }, `gh ${c.args.slice(0, 2).join(' ')} gets plain output`);
    assert.deepEqual(r.waits, ['worthit: git source rate_limited: waiting 2s once, then asking again']);
    assert.equal(r.searches, 5, '4 ranges plus one retry');
    assert.ok(r.gh.every(s => s.answered));
    assert.equal(r.data.git.coverage.prs, true);
  });
  // 14b. The header parser reads coloured header names even when colour reaches it anyway (FIXTURE_COLOR=always).
  step('14b header names coloured whatever the env says: reset at the cap waits once and retries', () => {
    const r = run(path.join(tmp, 'store-colour-always'), { after: 0, status: 429, resetIn: 1 }, {}, [], 1000, { FIXTURE_COLOR: 'always' });
    assert.deepEqual(r.waits, ['worthit: git source rate_limited: waiting 2s once, then asking again']);
    assert.equal(r.searches, 5, '4 ranges plus one retry');
    assert.ok(r.gh.every(s => s.answered));
    assert.equal(r.data.git.coverage.prs, true);
  });

  assert.deepEqual(failures, [], 'failed cases');
  console.log('gh-search-rate-limit: PASS');
} finally {
  isolated.cleanup();
}
