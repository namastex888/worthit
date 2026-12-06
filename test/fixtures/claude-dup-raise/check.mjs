import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const isolated = isolatedEnvironment(), { tmp, home, python, env } = isolated;
const runDir = path.join(tmp, 'scans');
const outDir = path.join(tmp, 'weekly');
const transcript = path.join(home, '.claude/projects/project-1/session-1.jsonl');

function run(script, arg, overrides) {
  const result = spawnSync(python, [path.join(root, 'core', script), arg], {
    cwd: tmp, env: { ...env, PYTHONPATH: path.join(root, 'test/support'), ...overrides },
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}

function record(output, thinking, model = 'claude-sonnet-5-5') {
  return {
    timestamp: '2026-11-13T08:30:00Z', sessionId: 'session-1', requestId: 'request-1',
    message: { id: 'message-1', model, usage: {
      input_tokens: 20, cache_creation_input_tokens: 10, cache_read_input_tokens: 30,
      output_tokens: output, output_tokens_details: { thinking_tokens: thinking },
    } },
  };
}

function scan(machine, rows) {
  fs.writeFileSync(transcript, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const raw = run('extract_usage.py', '21', { FIXTURE_MACHINE: machine });
  fs.writeFileSync(path.join(runDir, `${machine}.json`), raw);
  return JSON.parse(raw);
}

try {
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.mkdirSync(runDir);
  const raised = scan('box-a', [record(40, 12), record(100, 28)]);
  // This copy's total (130) falls between the first booking (100) and the raised one (160).
  const other = scan('box-b', [record(70, 16)]);
  assert.equal(other.sessions[0].tokens, 130);
  run('weekly.py', runDir, { WORTHIT_OUT: outDir });
  const report = JSON.parse(fs.readFileSync(path.join(outDir, 'weeks/2026-11-14/report.json'), 'utf8'));

  assert.equal(raised.buckets.length, 1);
  assert.equal(raised.sessions.length, 1);
  const [bucket] = raised.buckets;
  const bucketTokens = bucket.input_uncached + bucket.cache_write + bucket.cache_read + bucket.output;
  const activity = report.activity.filter(row => row.provider === 'claude');
  assert.deepEqual({
    output: bucket.output, reasoning: bucket.reasoning, requests: bucket.requests,
    sessionTokens: raised.sessions[0].tokens, raises: raised.stats.claude_output_raised,
    weeklyDuplicates: report.cross_host_duplicate_sessions,
    weeklyUsage: activity.map(row => [row.output, row.requests]),
  }, {
    output: 100, reasoning: 28, requests: 1,
    sessionTokens: bucketTokens, raises: 1, weeklyDuplicates: 1, weeklyUsage: [[100, 1]],
  });

  const promoted = scan('box-c', [record(40, 12, null), record(100, 28, null), record(70, 16)]);
  assert.equal(promoted.buckets.length, 1);
  assert.equal(promoted.sessions.length, 1);
  const [booking] = promoted.buckets;
  const promotedTokens = booking.input_uncached + booking.cache_write + booking.cache_read + booking.output;
  assert.deepEqual({
    model: booking.model, output: booking.output, reasoning: booking.reasoning, requests: booking.requests,
    sessionTokens: promoted.sessions[0].tokens,
  }, {
    model: 'claude-sonnet-5-5', output: 100, reasoning: 28, requests: 1,
    sessionTokens: promotedTokens,
  });
} finally { isolated.cleanup(); }
