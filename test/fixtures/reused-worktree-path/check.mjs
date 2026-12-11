import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const fixture = isolatedEnvironment();
const { tmp, env, python } = fixture;
const timestamp = new Date().toISOString();
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, env: { ...env, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Demo', GIT_COMMITTER_NAME: 'Demo',
    GIT_AUTHOR_EMAIL: 'demo@example.invalid', GIT_COMMITTER_EMAIL: 'demo@example.invalid' },
  stdio: 'pipe',
});
function repo(name) {
  const dir = path.join(tmp, name);
  git(tmp, 'init', '-b', 'main', dir);
  git(dir, 'commit', '--allow-empty', '-m', 'fixture');
  git(dir, 'remote', 'add', 'origin', `https://forge.invalid/demo/${name}.git`);
  return dir;
}
function jsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
}

try {
  const app = repo('app'), other = repo('other');
  const slot = path.join(app, 'slot'), detached = path.join(app, 'detached');
  git(app, 'worktree', 'add', '-b', 'app-topic', slot);
  fs.rmSync(slot, { recursive: true });
  git(other, 'worktree', 'add', '-b', 'other-topic', slot);
  fs.rmSync(slot, { recursive: true });
  git(app, 'worktree', 'add', '--detach', detached);
  fs.rmSync(detached, { recursive: true });
  for (const owner of [app, other]) {
    assert.equal(fs.readFileSync(path.join(owner, '.git/worktrees/slot/gitdir'), 'utf8').trim(), path.join(slot, '.git'));
  }

  const cases = [
    ['reused', slot, 'other-topic'],
    ['matching', slot, 'app-topic'],
    ['branchless', slot],
    ['detached', detached, 'app-topic'],
  ];
  jsonl(path.join(env.CLAUDE_CONFIG_DIR, 'projects/demo/usage.jsonl'), cases.map(([sessionId, cwd, gitBranch]) => ({
    timestamp, sessionId, cwd, gitBranch,
    message: { id: sessionId, model: 'demo-model', usage: { output_tokens: 1 } },
  })));
  for (const [id, branch] of [['codex-matching', 'app-topic'], ['codex-reused', 'other-topic'], ['codex-branchless']]) {
    const usage = { output_tokens: 1 };
    jsonl(path.join(env.CODEX_HOME, 'sessions', `${id}.jsonl`), [
      { timestamp, type: 'session_meta', payload: { id, cwd: slot, git: { branch } } },
      { timestamp, type: 'turn_context', payload: { model: 'demo-model' } },
      { timestamp, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } } },
    ]);
  }
  const extractor = fileURLToPath(new URL('../../../core/extract_usage.py', import.meta.url));
  const scan = JSON.parse(execFileSync(python, [extractor, '1'], { cwd: tmp, env }));
  assert.deepEqual(scan.errors, []);
  const projects = Object.fromEntries(scan.buckets.map(b => [b.session, [b.project, b.project_why]]));
  const gone = [null, 'folder_gone'];
  const appProject = ['forge.invalid/demo/app', null];
  assert.deepEqual(projects.reused, gone, 'usage on other-topic must not resolve to the old app registration');
  assert.deepEqual(projects, {
    reused: gone, matching: appProject, branchless: gone, detached: gone,
    'codex-matching': appProject, 'codex-reused': gone, 'codex-branchless': gone,
  });
} finally { fixture.cleanup(); }
