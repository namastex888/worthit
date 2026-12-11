import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const fixture = isolatedEnvironment();
const { tmp, home, env, python } = fixture;
const ts = new Date().toISOString();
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
try {
  const app = repo('app'), other = repo('other');
  const pruned = path.join(app, 'pruned'), removed = path.join(app, 'removed');
  const registered = path.join(app, 'registered'), foreign = path.join(app, 'foreign');
  git(app, 'worktree', 'add', '-b', 'pruned', pruned);
  fs.rmSync(pruned, { recursive: true });
  git(app, 'worktree', 'prune', '--expire=now');
  git(app, 'worktree', 'add', '-b', 'removed', removed);
  git(app, 'worktree', 'remove', removed);
  git(app, 'worktree', 'add', '-b', 'topic', registered);
  git(other, 'worktree', 'add', '-b', 'topic', foreign);
  fs.rmSync(registered, { recursive: true });
  fs.rmSync(foreign, { recursive: true });
  assert.deepEqual(fs.readdirSync(path.join(app, '.git/worktrees')), ['registered']);
  assert.deepEqual(fs.readdirSync(path.join(other, '.git/worktrees')), ['foreign']);

  const logs = path.join(home, '.claude/projects/demo');
  fs.mkdirSync(logs, { recursive: true });
  const cases = [[registered, 'topic'], [pruned, 'pruned'], [removed, 'removed'], [foreign, 'topic']];
  const rows = cases.map(([cwd, gitBranch]) => ({
    timestamp: ts, sessionId: path.basename(cwd), cwd, gitBranch,
    message: { id: cwd, model: 'demo-model', usage: { output_tokens: 1 } },
  }));
  fs.writeFileSync(path.join(logs, 'usage.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const extractor = fileURLToPath(new URL('../../../core/extract_usage.py', import.meta.url));
  const scan = JSON.parse(execFileSync(python, [extractor, '1'], { cwd: tmp, env }));
  assert.deepEqual(scan.errors, []);
  const projects = Object.fromEntries(scan.buckets.map(b => [b.session, [b.project, b.project_why]]));
  assert.deepEqual(projects, {
    registered: ['forge.invalid/demo/app', null], pruned: [null, 'folder_gone'],
    removed: [null, 'folder_gone'], foreign: [null, 'folder_gone'],
  });
} finally { fixture.cleanup(); }
