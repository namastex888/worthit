// Issue #176: a GitLab merge request has one key, host/group/project!N.
// The usagemeter store keeps a bare PR number; on a GitLab host it must not become a second key, project#N.
// Controls: a github.com and a non-GitLab meter row keep #N.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';

const folder = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(folder, '../../..');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const isolated = isolatedEnvironment(), { tmp, bin, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(root, 'test/support/clock.mjs')}`, FIXTURE_TRACE: path.join(tmp, 'commands.jsonl') });
const merged = Date.parse('2026-11-10T15:00:00Z'), day = '2026-11-10', oldDay = '2026-10-20';
const mr = 'gitlab.example.test/group/project!5', twin = 'gitlab.example.test/group/project#5';
const github = 'github.com/example/control#7', other = 'forge-c.test/example/control#9';
const cli = args => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 });
  assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr || r.error || r.stdout}`);
  return JSON.parse(r.stdout);
};
try {
  fs.mkdirSync(env.METER_STATE_DIR, { recursive: true });
  const meter = new DatabaseSync(path.join(env.METER_STATE_DIR, 'meter.db'));
  meter.exec('CREATE TABLE pr (repo TEXT, pr INTEGER, merged_ms INTEGER); CREATE TABLE cwd_repo (repo TEXT, cwd TEXT, checked_ms INTEGER)');
  const row = meter.prepare('INSERT INTO pr VALUES (?, ?, ?)');
  row.run('gitlab.example.test/group/project', 5, merged); row.run('github.com/example/control', 7, merged); row.run('forge-c.test/example/control', 9, merged);
  meter.close();
  for (const command of ['usagemeter', 'gh', 'glab']) fs.writeFileSync(path.join(bin, command), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(folder, 'commands.mjs'))} ${command} "$@"\n`, { mode: 0o755 });
  // A store saved by an earlier version: the twin doubled the merge request on its day.
  fs.mkdirSync(env.WORTHIT_HOME);
  fs.writeFileSync(path.join(env.WORTHIT_HOME, 'history.json'), JSON.stringify({ days: {
    [day]: { out: 0, usd: 0, prs: 4, commits: 0 }, [oldDay]: { out: 0, usd: 0, prs: 4, commits: 0 } } }));
  const seed = new DatabaseSync(path.join(env.WORTHIT_HOME, 'worthit.db'));
  seed.exec(`CREATE TABLE day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER); INSERT INTO day VALUES ('${day}', 4, 0), ('${oldDay}', 4, 0)`); seed.close();

  const data = cli(['--json', '--no-files', '--hosts', 'none', '--git', 'yes', '--ai', 'no']);
  const trace = fs.readFileSync(env.FIXTURE_TRACE, 'utf8');
  assert.doesNotMatch(trace, /"unexpected"/, 'every source call is one the fixture answers');
  assert.equal(data.git.coverage.prs, true, 'every PR source answered');
  // One merge request, two controls: three merged PRs, not four.
  assert.equal(data.git.merged_prs, 3, 'git.merged_prs counts the merge request once');
  const members = data.projects.delivery.deliveries.flatMap(d => d.members);
  assert.deepEqual(members.filter(k => k.startsWith('gitlab.example.test/')), [mr], 'delivery rows hold the merge request as !5 only');
  assert.ok(!members.includes(twin), 'no #5 twin in the delivery rows');
  assert.ok(members.includes(github) && members.includes(other), 'github.com and non-GitLab rows keep #N');
  assert.equal(data.projects.delivery.coverage.merged_prs, 3, 'delivery coverage counts three physical PRs');

  // Saved counts: a day inside the 14-day Git window with full coverage is replaced.
  // A day older than the window keeps its saved count: a day row holds a count, not keys.
  const history = JSON.parse(fs.readFileSync(path.join(env.WORTHIT_HOME, 'history.json'))).days;
  assert.equal(history[day].prs, 3, 'history.json day replaced'); assert.equal(history[oldDay].prs, 4, 'history.json day outside the window kept');
  const store = new DatabaseSync(path.join(env.WORTHIT_HOME, 'worthit.db'));
  assert.deepEqual(store.prepare('SELECT day, prs FROM day ORDER BY day').all().map(r => ({ ...r })), [{ day: oldDay, prs: 4 }, { day, prs: 3 }], 'SQLite day rows');
  // worthit days attaches merged_prs to a day with usage.
  store.prepare('INSERT INTO day_provider (day, provider, api_usd, output_tokens, requests) VALUES (?, ?, ?, ?, ?)').run(day, 'codex', 1, 1, 1); store.close();
  const days = cli(['days', '--since', day, '--until', day]);
  assert.deepEqual(days.map(r => [r.period, r.merged_prs]), [[day, 3]], 'worthit days counts the merge request once');
  console.log('gitlab-merge-request-key: ok');
} finally { isolated.cleanup(); }
