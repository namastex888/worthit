// Issue #173: an Antigravity conversation's workspace folder comes from conversation_summaries.db
// (workspace_uris, a JSON list of file:// URIs). Usage of a conversation with a folder gets the
// folder's project; a conversation without one stays no_folder_read. All data is synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const jsonl = (f, rows) => write(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const sum = (rows, k) => rows.reduce((n, r) => n + (r[k] || 0), 0);

try {
  // A checkout whose folder name has a space: the URI is percent-encoded and must be decoded.
  const folder = path.join(tmp, 'work', 'acme app');
  write(path.join(folder, '.git/config'), '[remote "origin"]\n url = https://github.com/acme/app-api.git\n');

  const agy = path.join(home, '.gemini/antigravity-cli');
  const transcript = sid => path.join(agy, 'brain', sid, '.system_generated/logs/transcript.jsonl');
  jsonl(transcript('conv-with-folder'), [
    { created_at: '2026-11-13T10:30:00Z', model: 'gemini-4-carbon', input_tokens: 100, output_tokens: 300000 },
    { created_at: '2026-11-13T11:30:00Z', model: 'gemini-4-carbon', input_tokens: 100, output_tokens: 200000 },
  ]);
  jsonl(transcript('conv-no-folder'), [
    { created_at: '2026-11-13T12:30:00Z', model: 'gemini-4-carbon', input_tokens: 100, output_tokens: 100000 },
  ]);

  // The summaries database also keeps titles and previews; worthit must read only the folder.
  const db = new DatabaseSync(path.join(agy, 'conversation_summaries.db'));
  db.exec(`CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '',
    preview text NOT NULL DEFAULT '', workspace_uris text NOT NULL)`);
  const add = db.prepare('INSERT INTO conversation_summaries (conversation_id, title, preview, workspace_uris) VALUES (?, ?, ?, ?)');
  add.run('conv-with-folder', 'fixture-secret-title', 'fixture-secret-preview', JSON.stringify([pathToFileURL(folder).href]));
  add.run('conv-no-folder', 'fixture-secret-title', 'fixture-secret-preview', '[]');
  db.close();
  assert.ok(pathToFileURL(folder).href.includes('%20'), 'the synthetic URI is percent-encoded');

  // Scanner: per-conversation project, the database read is reported, nothing private comes out.
  const r = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
    cwd: tmp, env: { ...env, WORTHIT_PROGRESS: '1' }, encoding: 'utf8', maxBuffer: 16 << 20,
  });
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.deepEqual(s.errors, []);
  const rows = sid => s.buckets.filter(b => b.provider === 'antigravity' && b.session === sid);
  assert.equal(rows('conv-with-folder').length, 2);
  for (const b of rows('conv-with-folder')) {
    assert.equal(b.project, 'github.com/acme/app-api', 'a conversation with a folder gets that folder\'s project');
    assert.equal(b.project_why, null);
    assert.equal(b.branch, null, 'the branch is never inferred from the folder');
  }
  assert.equal(sum(rows('conv-with-folder'), 'output'), 500000);
  assert.equal(rows('conv-no-folder').length, 1);
  assert.equal(rows('conv-no-folder')[0].project, null);
  assert.equal(rows('conv-no-folder')[0].project_why, 'no_folder_read', 'a conversation without a folder stays no_folder_read');
  assert.match(r.stderr, /conversation_summaries\.db/, 'the summaries database read is reported as progress');
  for (const secret of ['fixture-secret', folder, 'acme%20app']) assert.ok(!r.stdout.includes(secret), `scan output must not carry ${secret}`);

  // Whole run: the project row carries the Antigravity usage and the audit log names the read.
  const out = path.join(tmp, 'out'); fs.mkdirSync(out);
  const run = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
    cwd: out, env, encoding: 'utf8', maxBuffer: 16 << 20,
  });
  assert.equal(run.status, 0, run.stderr);
  const d = JSON.parse(run.stdout);
  const row = d.projects.rows.find(p => p.project === 'github.com/acme/app-api');
  assert.ok(row, 'Antigravity usage gets a project row');
  assert.equal(row.output_tokens, 500000);
  assert.ok(row.api_value_usd > 0);
  assert.ok(d.projects.no_repository.why_usd.no_folder_read > 0, 'the folderless conversation stays under no_folder_read');
  assert.match(fs.readFileSync(d.audit_log, 'utf8'), /  read\s+.*conversation_summaries\.db/, 'audit log records the summaries database read');

  console.log('antigravity-project-folder: PASS');
} finally {
  isolated.cleanup();
}
