import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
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

function transcript(sessionId, append = false) {
  const rows = [{
    sessionId, requestId: `request-${sessionId}-${append ? 2 : 1}`, timestamp, type: 'assistant',
    message: { model: 'claude-opus-4-6', usage: { input_tokens: 10, output_tokens: 5 } },
  }];
  if (sessionId === 'shared-a') rows.push({
    sessionId, timestamp, uuid: 'cap-a', isApiErrorMessage: true, error: 'rate_limit',
    quotaLimits: { rateLimitType: 'seven_day', resetsAt: 1794736800 },
  });
  const file = path.join(projects, `${sessionId}.jsonl`);
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: append ? 'a' : 'w' });
  return file;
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

function expectTranscript(data, session, account, requests = 1) {
  assert.deepEqual(data.buckets.filter(b => b.session === session).map(b => [b.account, b.login, b.requests]),
    [[account, account, requests]], session);
  assert.equal(data.sessions.find(s => s.id === session)?.account, account, session);
}

let db;
try {
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(secondHome);
  fs.symlinkSync(projects, path.join(secondHome, 'projects'), 'dir');
  transcript('shared-a');
  transcript('shared-b');

  login(firstHome, 'fixture-account-a', 'fixture-org-a');
  login(secondHome, 'fixture-account-a', 'fixture-org-b');
  const same = scan(cachedEnv);
  const [first, second] = same.accounts.claude_current_login;
  assert.match(first.account, /^acct-[0-9a-f]{10}$/);
  assert.equal(first.account, second.account);
  assert.notEqual(first.org, second.org);
  expectShared(same, first.account, 'same account keeps its tag even with different orgs');

  db = new DatabaseSync(path.join(env.WORTHIT_HOME, 'scan-cache.db'));
  const rows = db.prepare('SELECT account FROM claude_identity').all();
  assert.deepEqual(rows.map(row => row.account), [first.account, first.account]);

  login(secondHome, 'fixture-account-b', 'fixture-org-b');
  const changed = scan(cachedEnv);
  assert.notEqual(changed.accounts.claude_current_login[1].account, first.account);
  assert.equal(changed.stats.cache_hits, 2);
  test('unchanged transcripts keep the account saved before the conflict', () => expectShared(changed, first.account));
  expectShared(scan({ ...cachedEnv, WORTHIT_HOME: path.join(tmp, 'empty-store') }), 'unattributed', 'different accounts in a fresh store');
  expectShared(scan(uncachedEnv), 'unattributed', 'different accounts with the cache disabled');

  transcript('during-conflict');
  const legacy = transcript('legacy');
  db.prepare('INSERT INTO claude_identity (path, ver, account, org) VALUES (?, 1, ?, ?)').run(legacy, first.account, first.org);
  const conflict = scan(cachedEnv);
  const legacyRows = db.prepare('SELECT ver, account, org FROM claude_identity WHERE path = ?').all(legacy);
  test('a transcript first seen during the conflict is unattributed', () => {
    expectTranscript(conflict, 'during-conflict', 'unattributed');
  });
  test('a wrong legacy row is replaced with one unattributed ver-2 row', () => {
    expectTranscript(conflict, 'legacy', 'unattributed');
    assert.deepEqual(legacyRows.map(r => [r.ver, r.account, r.org]), [[2, 'unattributed', null]]);
  });

  transcript('shared-b', true);
  const grown = scan(cachedEnv);
  login(firstHome);
  expectTranscript(scan(uncachedEnv), 'shared-b', changed.accounts.claude_current_login[1].account, 2);
  const loggedOut = scan(cachedEnv);
  test('a saved transcript that grows during the conflict stays unattributed after logout', () => {
    assert.equal(grown.stats.cache_tail, 1);
    expectTranscript(grown, 'shared-b', 'unattributed', 2);
    expectTranscript(loggedOut, 'shared-b', 'unattributed', 2);
  });
} finally { db?.close(); isolated.cleanup(); }
