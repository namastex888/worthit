import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore } from '../../../src/store.mjs';
import { isolatedEnvironment } from '../../support/environment.mjs';

const cli = fileURLToPath(new URL('../../../bin/worthit.mjs', import.meta.url));
const support = fileURLToPath(new URL('../../support/', import.meta.url));
const { tmp, home, env, cleanup } = isolatedEnvironment();
const store = env.WORTHIT_HOME, out = path.join(tmp, 'out');
const history = path.join(store, 'history.json'), database = path.join(store, 'worthit.db');
const run = () => spawnSync(process.execPath, [cli, '--json', '--hosts', 'none', '--ai', 'no', '--git', 'no'], {
  cwd: out, env: { ...env, NODE_OPTIONS: `--import=${support}clock.mjs`, PYTHONPATH: support },
  encoding: 'utf8', timeout: 30000,
});
const days = () => {
  const db = openStore(database, { readOnly: true });
  try { return db.prepare('SELECT day FROM day ORDER BY day').all().map(row => row.day); }
  finally { db.close(); }
};

try {
  fs.mkdirSync(store);
  fs.mkdirSync(out);
  const logs = path.join(home, '.claude/projects/sample');
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(path.join(logs, 'session.jsonl'), JSON.stringify({
    timestamp: '2026-11-13T08:00:00Z', sessionId: 's1', requestId: 'r1',
    message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { output_tokens: 100 } },
  }) + '\n');

  const truncated = Buffer.from('{"days":{"2026-11-01":{"out":25');
  fs.writeFileSync(history, truncated);
  const seed = openStore(database);
  seed.exec("CREATE TABLE day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER); INSERT INTO day VALUES ('2026-11-01', 1, 2)");
  seed.close();
  const failed = run();
  assert.equal(failed.status, 1, failed.stderr || 'truncated history must stop the run');
  assert.equal(failed.stderr, 'worthit: history.json contains invalid JSON. Repair it or restore it from a backup.\n');
  assert.equal(failed.stdout, '');
  assert.deepEqual(fs.readFileSync(history), truncated);
  assert.deepEqual(days(), ['2026-11-01']);
  assert.deepEqual(fs.readdirSync(store).sort(), ['history.json', 'worthit.db']);
  assert.deepEqual(fs.readdirSync(out), []);

  fs.unlinkSync(history);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(fs.readFileSync(history, 'utf8')).days['2026-11-13'].out, 100);
  assert.deepEqual(days(), ['2026-11-01', '2026-11-13']);
  console.log('history-unparsable: PASS');
} finally {
  cleanup();
}
