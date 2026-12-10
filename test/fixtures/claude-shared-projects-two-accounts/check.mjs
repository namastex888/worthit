import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const isolated = isolatedEnvironment();
const { tmp, home, python, env } = isolated;
const cachedEnv = { ...env, PYTHONPATH: path.join(root, 'test/support') };
delete cachedEnv.WORTHIT_NO_CACHE;
const uncachedEnv = { ...cachedEnv, WORTHIT_NO_CACHE: '1' };
const firstHome = path.join(home, '.claude');
const secondHome = path.join(home, '.claude-2');
const projects = path.join(firstHome, 'projects');
const timestamp = '2026-11-13T08:30:00Z';

function login(dir, accountUuid, organizationUuid) {
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid, organizationUuid } }));
}

function scan(scanEnv) {
  const result = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
    cwd: tmp, env: scanEnv, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(data.errors, []);
  return data;
}

function expectShared(data, account, context) {
  assert.deepEqual(data.buckets.map(b => [b.session, b.account, b.login, b.requests]).sort(), [
    ['shared-a', account, account, 1],
    ['shared-b', account, account, 1],
  ], context);
  assert.deepEqual(data.sessions.map(s => [s.id, s.account]).sort(), [['shared-a', account], ['shared-b', account]], context);
  assert.deepEqual(data.events.map(e => [e.session, e.account]), [['shared-a', account]], context);
}

try {
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(secondHome);
  fs.symlinkSync(projects, path.join(secondHome, 'projects'), 'dir');
  for (const sessionId of ['shared-a', 'shared-b']) {
    const rows = [{
      sessionId, requestId: `request-${sessionId}`, timestamp, type: 'assistant',
      message: { model: 'claude-opus-4-6', usage: { input_tokens: 10, output_tokens: 5 } },
    }];
    if (sessionId === 'shared-a') rows.push({
      sessionId, timestamp, uuid: 'cap-a', isApiErrorMessage: true, error: 'rate_limit',
      quotaLimits: { rateLimitType: 'seven_day', resetsAt: 1794736800 },
    });
    fs.writeFileSync(path.join(projects, `${sessionId}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  }

  login(firstHome, 'fixture-account-a', 'fixture-org-a');
  login(secondHome, 'fixture-account-a', 'fixture-org-b');
  const same = scan(cachedEnv);
  const [first, second] = same.accounts.claude_current_login;
  assert.match(first.account, /^acct-[0-9a-f]{10}$/);
  assert.equal(first.account, second.account);
  assert.notEqual(first.org, second.org);
  expectShared(same, first.account, 'same account keeps its tag even with different orgs');

  const db = new DatabaseSync(path.join(env.WORTHIT_HOME, 'scan-cache.db'), { readOnly: true });
  try {
    const rows = db.prepare('SELECT account FROM claude_identity').all();
    assert.deepEqual(rows.map(row => row.account), [first.account, first.account]);
  } finally { db.close(); }

  login(secondHome, 'fixture-account-b', 'fixture-org-b');
  const changed = scan(cachedEnv);
  assert.notEqual(changed.accounts.claude_current_login[1].account, first.account);
  assert.equal(changed.stats.cache_hits, 2);
  expectShared(changed, 'unattributed', 'different accounts override saved first-home tags');
  expectShared(scan({ ...cachedEnv, WORTHIT_HOME: path.join(tmp, 'empty-store') }), 'unattributed', 'different accounts in a fresh store');
  expectShared(scan(uncachedEnv), 'unattributed', 'different accounts with the cache disabled');

  login(firstHome);
  expectShared(scan(uncachedEnv), changed.accounts.claude_current_login[1].account, 'a logged-out first home supplies no competing account');
  expectShared(scan(cachedEnv), 'unattributed', 'logging out cannot restore an invalidated first-home tag');
} finally { isolated.cleanup(); }
