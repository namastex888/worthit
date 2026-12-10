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
const projects = path.join(home, '.claude/projects/example');
const config = path.join(home, '.claude.json');
const timestamp = '2026-11-13T08:30:00Z';

function login(name) {
  fs.writeFileSync(config, JSON.stringify(name ? {
    oauthAccount: { accountUuid: `account-${name}`, organizationUuid: `org-${name}` },
  } : {}));
}

function transcript(sessionId, requestId, { append = false, cap = false } = {}) {
  const rows = [{
    sessionId, requestId, timestamp, type: 'assistant',
    message: { model: 'claude-opus-4-6', usage: { input_tokens: 10, output_tokens: 5 } },
  }];
  if (cap) rows.push({
    sessionId, timestamp, uuid: `cap-${sessionId}`, isApiErrorMessage: true, error: 'rate_limit',
    quotaLimits: { rateLimitType: 'seven_day', resetsAt: 1794736800 },
  });
  fs.writeFileSync(path.join(projects, `${sessionId}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n', {
    flag: append ? 'a' : 'w',
  });
}

function scan(scanEnv = cachedEnv, errorClasses = []) {
  const result = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
    cwd: tmp, env: scanEnv, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(data.errors.map(error => error.class), errorClasses);
  return data;
}

const attribution = data => Object.fromEntries(data.buckets.map(b => [b.session, [b.account, b.login, b.requests]]));

try {
  fs.mkdirSync(projects, { recursive: true });
  login('first');
  transcript('old', 'request-old', { cap: true });
  const initial = scan();
  const [first] = initial.accounts.claude_current_login;
  assert.match(first.account, /^acct-[0-9a-f]{10}$/);
  assert.match(first.org, /^acct-[0-9a-f]{10}$/);
  assert.deepEqual(attribution(initial), { old: [first.account, first.account, 1] });
  assert.equal(initial.events[0].account, first.account);

  login();
  transcript('logged-out', 'request-logged-out');
  const loggedOut = scan();
  assert.equal(loggedOut.accounts.claude_current_login[0].account, 'unattributed');
  assert.deepEqual(attribution(loggedOut), {
    old: [first.account, first.account, 1],
    'logged-out': ['unattributed', 'unattributed', 1],
  }, 'logout preserves the old transcript account and leaves a new transcript unattributed');
  assert.equal(loggedOut.events[0].account, first.account);
  assert.equal(loggedOut.sessions.find(s => s.id === 'old').account, first.account);

  login('second');
  transcript('old', 'request-appended', { append: true });
  transcript('new', 'request-new', { cap: true });
  const loggedIn = scan();
  const [second] = loggedIn.accounts.claude_current_login;
  assert.notEqual(second.account, first.account);
  assert.notEqual(second.org, first.org);
  assert.deepEqual(attribution(loggedIn), {
    old: [first.account, first.account, 2],
    'logged-out': ['unattributed', 'unattributed', 1],
    new: [second.account, second.account, 1],
  }, 'a second login only tags newly seen transcripts');
  assert.deepEqual(Object.fromEntries(loggedIn.events.map(e => [e.session, e.account])), {
    old: first.account, new: second.account,
  });

  const db = new DatabaseSync(path.join(env.WORTHIT_HOME, 'scan-cache.db'), { readOnly: true });
  try {
    const savedOrg = db.prepare('SELECT org FROM claude_identity WHERE path = ?');
    assert.equal(savedOrg.get(path.join(projects, 'old.jsonl')).org, first.org);
    assert.equal(savedOrg.get(path.join(projects, 'logged-out.jsonl')).org, null);
    assert.equal(savedOrg.get(path.join(projects, 'new.jsonl')).org, second.org);
  } finally { db.close(); }

  const uncached = scan({ ...cachedEnv, WORTHIT_NO_CACHE: '1' });
  assert.deepEqual(attribution(uncached), {
    old: [second.account, second.account, 2],
    'logged-out': [second.account, second.account, 1],
    new: [second.account, second.account, 1],
  }, 'the disabled cache applies the current login to all transcripts');

  fs.writeFileSync(config, '{"oauthAccount":');
  transcript('during-invalid-config', 'request-during-invalid-config');
  const invalidConfig = scan(cachedEnv, ['invalid_config']);
  assert.deepEqual(invalidConfig.accounts.claude_current_login, loggedOut.accounts.claude_current_login);
  assert.deepEqual(attribution(invalidConfig), {
    ...attribution(loggedIn),
    'during-invalid-config': ['unattributed', 'unattributed', 1],
  });
  const badScanDb = new DatabaseSync(path.join(env.WORTHIT_HOME, 'scan-cache.db'), { readOnly: true });
  let savedDuringInvalidConfig;
  try {
    savedDuringInvalidConfig = badScanDb.prepare('SELECT account FROM claude_identity WHERE path = ?')
      .get(path.join(projects, 'during-invalid-config.jsonl'));
  } finally { badScanDb.close(); }

  login('second');
  const restored = scan();
  assert.deepEqual({ savedDuringInvalidConfig, account: attribution(restored)['during-invalid-config'] }, {
    savedDuringInvalidConfig: undefined,
    account: [second.account, second.account, 1],
  }, 'a failed config read leaves no identity row and the next scan can attribute the transcript');
} finally { isolated.cleanup(); }
