import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const isolated = isolatedEnvironment();
const { tmp, home, env, python } = isolated;

// Only the usage differs. With no session field, the copied record also tests filename independence.
function record(input, read, write, output) {
  return JSON.stringify({
    type: 'assistant', timestamp: '2026-11-13T08:30:00Z',
    message: { usage: {
      input_tokens: input, cache_read_input_tokens: read,
      cache_creation_input_tokens: write, output_tokens: output,
    } },
  });
}

try {
  const dir = path.join(home, '.claude/projects/project-1');
  fs.mkdirSync(dir, { recursive: true });
  const first = record(2, 3, 5, 7);
  const second = record(11, 13, 17, 19);
  fs.writeFileSync(path.join(dir, 'original.jsonl'), [first, second, ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'copy.jsonl'), ['{"type":"summary"}', first, ''].join('\n'));

  const scan = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
    cwd: tmp, env: { ...env, PYTHONPATH: path.join(root, 'test/support') }, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(scan.status, 0, scan.stderr || scan.error?.message);
  const { buckets, stats } = JSON.parse(scan.stdout);
  const rows = buckets.filter(b => b.provider === 'claude' && b.model === 'unknown');
  const sum = field => rows.reduce((total, b) => total + b[field], 0);
  assert.deepEqual({
    requests: sum('requests'), input: sum('input_uncached'), read: sum('cache_read'),
    write: sum('cache_write'), output: sum('output'), duplicates: stats.claude_dupes,
  }, { requests: 2, input: 13, read: 16, write: 22, output: 26, duplicates: 1 });
} finally { isolated.cleanup(); }
