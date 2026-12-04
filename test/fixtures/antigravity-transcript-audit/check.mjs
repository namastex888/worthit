// F10 regression: Antigravity transcripts emit prog() audit reads and tools[].found reflects transcript-only and remote usage.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, bin, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

try {
  // 1. Transcript-only local Antigravity (no .log or .db files).
  writeAgySummaries(path.join(home, '.gemini/antigravity'));
  const transcript = path.join(home, '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl');
  writeJsonl(transcript, [
    { created_at: '2026-11-13T10:30:00Z', model: 'gemini-4-carbon', input_tokens: 100, output_tokens: 500000 },
  ]);

  const outDir = path.join(tmp, 'out-local'); fs.mkdirSync(outDir);
  const rLocal = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], {
    cwd: outDir, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store-local') }, encoding: 'utf8', maxBuffer: 16 << 20,
  });
  assert.equal(rLocal.status, 0, rLocal.stderr);
  const dLocal = JSON.parse(rLocal.stdout);
  const agyLocal = dLocal.tools.find(t => t.key === 'antigravity');
  assert.equal(agyLocal.found, true, 'transcript-only local Antigravity must set found: true');
  assert.ok(agyLocal.files >= 1, 'transcript-only local Antigravity must count transcript file');
  assert.equal(agyLocal.output, 500000);
  const auditLocal = fs.readFileSync(dLocal.audit_log, 'utf8');
  assert.match(auditLocal, /  read\s+.*transcript\.jsonl/, 'audit log must record Antigravity transcript read');

  // 2. Remote-only Antigravity usage (0 local Antigravity files, remote SSH host has transcript usage).
  const remoteHome = path.join(tmp, 'remote-home');
  writeAgySummaries(path.join(remoteHome, '.gemini/antigravity'));
  writeJsonl(path.join(remoteHome, '.gemini/antigravity/brain/conv-2/.system_generated/logs/transcript.jsonl'), [
    { created_at: '2026-11-13T11:00:00Z', model: 'gemini-4-carbon', input_tokens: 100, output_tokens: 250000 },
  ]);
  const emptyHome = path.join(tmp, 'empty-local-home'); fs.mkdirSync(path.join(emptyHome, '.ssh'), { recursive: true });
  fs.writeFileSync(path.join(emptyHome, '.ssh/config'), 'Host box-b\n  HostName box-b.invalid\n');
  fs.writeFileSync(path.join(bin, 'ssh'), `#!${process.execPath}
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
let script = '';
process.stdin.on('data', c => { script += c; });
process.stdin.on('end', () => {
  const r = spawnSync(${JSON.stringify(python)}, ['-', '21'], {
    input: script, encoding: 'utf8', maxBuffer: 16 << 20,
    env: { ...process.env, FIXTURE_MACHINE: 'box-b', HOME: ${JSON.stringify(remoteHome)}, WORTHIT_HOME: ${JSON.stringify(path.join(tmp, 'remote-store'))} },
  });
  process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || ''); process.exit(r.status ?? 1);
});`, { mode: 0o755 });

  const rRemote = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), '--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'box-b'], {
    cwd: tmp, env: { ...env, HOME: emptyHome, CLAUDE_CONFIG_DIR: path.join(emptyHome, '.claude'), CODEX_HOME: path.join(emptyHome, '.codex'), METER_STATE_DIR: path.join(emptyHome, '.meter'), WORTHIT_HOME: path.join(tmp, 'store-remote') },
    encoding: 'utf8', maxBuffer: 16 << 20,
  });
  assert.equal(rRemote.status, 0, rRemote.stderr);
  const agyRemote = JSON.parse(rRemote.stdout).tools.find(t => t.key === 'antigravity');
  assert.equal(agyRemote.found, true, 'remote-only Antigravity must set found: true');
  assert.equal(agyRemote.files, 0, 'local file count remains 0');
  assert.equal(agyRemote.output, 250000);

  // 3. Unreadable transcript must NOT increment stats.agy_files or emit prog().
  if (!process.getuid || process.getuid() !== 0) {
    fs.chmodSync(transcript, 0o000);
    const badScan = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], {
      cwd: root, env: { ...env, WORTHIT_PROGRESS: '1' }, encoding: 'utf8',
    });
    fs.chmodSync(transcript, 0o644);
    assert.equal(badScan.status, 0, badScan.stderr);
    const parsed = JSON.parse(badScan.stdout);
    assert.equal(parsed.stats.agy_files || 0, 0, 'unreadable transcript must not increment agy_files');
    assert.ok(!badScan.stderr.includes('transcript.jsonl'), 'unreadable transcript must not emit prog read');
    assert.ok(parsed.errors.some(e => e.provider === 'antigravity' && e.class === 'permission_denied'));
  }

  // A conversation DB can omit gen_metadata when the transcript identifies every model.
  const conversations = path.join(home, '.gemini/antigravity/conversations');
  fs.mkdirSync(conversations, { recursive: true });
  const withoutMetadata = sid => {
    const db = new DatabaseSync(path.join(conversations, sid + '.db'));
    db.exec('CREATE TABLE conversation (id INTEGER)');
    db.close();
  };
  const scanErrors = () => {
    const result = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).errors;
  };
  withoutMetadata('conv-1');
  withoutMetadata('no-transcript');
  assert.deepEqual(scanErrors(), [], 'complete model evidence and a conversation without a transcript are both allowed');
  withoutMetadata('missing-model');
  writeJsonl(path.join(home, '.gemini/antigravity/brain/missing-model/.system_generated/logs/transcript.jsonl'), [
    { created_at: '2026-11-13T11:00:00Z', input_tokens: 100, output_tokens: 50 },
  ]);
  assert.deepEqual(scanErrors(), [{ provider: 'antigravity', class: 'missing_table', count: 1 }]);

  console.log('antigravity-transcript-audit: PASS');
} finally {
  isolated.cleanup();
}
