// Issue #176: a GitLab merge request has one key, host/group/project!N.
// The usagemeter store keeps a bare PR number, read as repo#N. Only that meter row may become repo!N, and only on
// GitLab evidence for its repository: a forge !N row for the same full path, or glab logged in to its literal host
// when no other forge claims that host. Rows from gh, tea and glab keep the key their forge gave them.
// `node check.mjs <case>` runs one case; without an argument every case runs and each failure is reported.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';

const folder = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(folder, '../../..');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const at = '2026-11-10T15:00:00Z', merged = Date.parse(at), day = '2026-11-10', oldDay = '2026-10-20';
const mr = (full, title = 'feat: synthetic merge request') => ({ merged_at: at, references: { full }, title });
const glabItem = (host, repo, n) => ['glab', host, `projects/${encodeURIComponent(repo)}/merge_requests/${n}`];
const none = { github: 0, gitea: 0, gitlab: 0, meter: 0 };

const cases = {
  // One merge request held as !5 by glab and as a bare 5 by the meter. Controls: github.com, and an unknown host with no forge evidence.
  base: {
    glab: { 'gitlab.example.test': [mr('group/project!5')] },
    meter: [['gitlab.example.test/group/project', 5], ['github.com/example/control', 7], ['forge-c.test/example/control', 9]],
    keys: ['forge-c.test/example/control#9', 'github.com/example/control#7', 'gitlab.example.test/group/project!5'],
    sources: { gitlab: 1, meter: 2 },
    metadata: [['gh', 'repos/example/control/pulls/7'], glabItem('gitlab.example.test', 'group/project', 5)],
    savedDays: true,
  },
  // Gitea and GitLab on one hostname: tea's #9 (also in the meter) and #10 stay pull requests, glab's !5 absorbs its meter twin,
  // and a meter-only number on that shared host keeps #N, since the host alone cannot say which forge it came from.
  'shared-host': {
    glab: { 'shared.test': [mr('group/project!5')] },
    tea: { url: 'https://shared.test', pulls: [9, 10].map(n => ({ number: n, html_url: `https://shared.test/team/tracker/pulls/${n}`, title: 'fix: synthetic pull request', pull_request: { merged: true, merged_at: at } })) },
    meter: [['shared.test/group/project', 5], ['shared.test/team/tracker', 9], ['shared.test/group/notes', 6]],
    keys: ['shared.test/group/notes#6', 'shared.test/group/project!5', 'shared.test/team/tracker#10', 'shared.test/team/tracker#9'],
    sources: { gitea: 1, gitlab: 1, meter: 2 },      // #9 is held by the meter and tea under one key: counted once, as the meter's (as before #176)
    metadata: [glabItem('shared.test', 'group/project', 5)],
  },
  // Same basename, same number, merged in the same hour: two hosts, and two groups of one host. Four merge requests, none dropped.
  'same-basename': {
    glab: { 'gl-a.test': [mr('team-a/app!3'), mr('team-a/lib!4')], 'gl-b.test': [] },
    meter: [['gl-a.test/team-a/app', 3], ['gl-b.test/team-b/app', 3], ['gl-a.test/team-a/lib', 4], ['gl-a.test/team-c/lib', 4]],
    keys: ['gl-a.test/team-a/app!3', 'gl-a.test/team-a/lib!4', 'gl-a.test/team-c/lib!4', 'gl-b.test/team-b/app!3'],
    sources: { gitlab: 2, meter: 2 },
    metadata: [glabItem('gl-a.test', 'team-a/app', 3), glabItem('gl-a.test', 'team-a/lib', 4), glabItem('gl-a.test', 'team-c/lib', 4), glabItem('gl-b.test', 'team-b/app', 3)],
  },
  // A single-label glab host key: the literal host prefix matches, without the dotted-host rule of delivery projects.
  'single-label': {
    glab: { gitlab: [mr('group/project!5')] },
    meter: [['gitlab/group/project', 5]],
    keys: ['gitlab/group/project!5'],
    sources: { gitlab: 1 },
    metadata: [],      // delivery reads only dotted hosts: no metadata request for this key, as for glab's own row
  },
  // A legacy hostless meter key owner/repo#N whose owner is also the name of a single-label glab host. The owner is
  // not a host: the key stays #5 and joins gh's github.com/gitlab/project#5 for the same merge, counted once.
  'legacy-owner': {
    gh: [['gitlab/project', 5]],
    glab: { gitlab: [] },
    meter: [['gitlab/project', 5]],
    keys: ['github.com/gitlab/project#5'],
    sources: { github: 1 },
    metadata: [['gh', 'repos/gitlab/project/pulls/5']],
  },
  // glab logged out. The stored !5 absorbs its meter twin and keeps its stored kind. An older stored MR on another path
  // of the same host is no evidence for a third path: that meter row keeps #8.
  'saved-only': {
    stored: [['saved.test/group/project!5', merged, 'fix'], ['saved.test/group/older!2', Date.parse('2026-10-01T15:00:00Z'), 'feat']],
    meter: [['saved.test/group/project', 5], ['saved.test/group/other', 8]],
    keys: ['saved.test/group/other#8', 'saved.test/group/project!5'],
    sources: { gitlab: 1, meter: 1 },
    metadata: [glabItem('saved.test', 'group/project', 5)],
    kinds: { fix: 1, other: 1 },
  },
  // glab logged in to the host and answers with no merge request: the meter row is the only copy, keyed !5.
  'meter-only': {
    glab: { 'solo.test': [] },
    meter: [['solo.test/group/project', 5]],
    keys: ['solo.test/group/project!5'],
    sources: { meter: 1 },
    metadata: [glabItem('solo.test', 'group/project', 5)],
    kinds: { other: 1 },
  },
};

function run(name, c) {
  const isolated = isolatedEnvironment(), { tmp, bin, env } = isolated;
  Object.assign(env, { NODE_OPTIONS: `--import=${path.join(root, 'test/support/clock.mjs')}`, FIXTURE_TRACE: path.join(tmp, 'commands.jsonl'), FIXTURE_SPEC: path.join(tmp, 'spec.json') });
  const cli = args => {
    const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 });
    assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr || r.error || r.stdout}`);
    return JSON.parse(r.stdout);
  };
  try {
    fs.writeFileSync(env.FIXTURE_SPEC, JSON.stringify({ at, gh: c.gh || null, glab: c.glab || {}, tea: c.tea || null }));
    fs.mkdirSync(env.METER_STATE_DIR, { recursive: true });
    const meter = new DatabaseSync(path.join(env.METER_STATE_DIR, 'meter.db'));
    meter.exec('CREATE TABLE pr (repo TEXT, pr INTEGER, merged_ms INTEGER); CREATE TABLE cwd_repo (repo TEXT, cwd TEXT, checked_ms INTEGER)');
    for (const [repo, n] of c.meter) meter.prepare('INSERT INTO pr VALUES (?, ?, ?)').run(repo, n, merged);
    meter.close();
    for (const command of ['usagemeter', 'gh', 'glab', ...(c.tea ? ['tea'] : [])])
      fs.writeFileSync(path.join(bin, command), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(folder, 'commands.mjs'))} ${command} "$@"\n`, { mode: 0o755 });
    fs.mkdirSync(env.WORTHIT_HOME);
    const seed = new DatabaseSync(path.join(env.WORTHIT_HOME, 'worthit.db'));
    if (c.stored) {
      seed.exec('CREATE TABLE pr_kind (key TEXT PRIMARY KEY, merged_ms INTEGER, kind TEXT)');
      for (const row of c.stored) seed.prepare('INSERT INTO pr_kind VALUES (?, ?, ?)').run(...row);
    }
    if (c.savedDays) {
      // A store saved by an earlier version: the twin doubled the merge request on its day.
      fs.writeFileSync(path.join(env.WORTHIT_HOME, 'history.json'), JSON.stringify({ days: {
        [day]: { out: 0, usd: 0, prs: 4, commits: 0 }, [oldDay]: { out: 0, usd: 0, prs: 4, commits: 0 } } }));
      seed.exec(`CREATE TABLE day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER); INSERT INTO day VALUES ('${day}', 4, 0), ('${oldDay}', 4, 0)`);
    }
    seed.close();

    const data = cli(['--json', '--no-files', '--hosts', 'none', '--git', 'yes', '--ai', 'no']);
    const trace = fs.readFileSync(env.FIXTURE_TRACE, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(!trace.includes('unexpected'), 'every source call is one the fixture answers');
    assert.equal(data.git.coverage.prs, true, 'every PR source answered');
    // Key and count: the physical pull requests and merge requests, each once.
    const members = data.projects.delivery.deliveries.flatMap(d => d.members).sort();
    assert.deepEqual(members, c.keys, 'physical keys');
    assert.equal(data.git.merged_prs, c.keys.length, 'git.merged_prs');
    assert.equal(data.projects.delivery.coverage.merged_prs, c.keys.length, 'delivery coverage counts each physical PR once');
    // Source bucket: a forge row counts under its forge; a row only the meter holds counts under the meter.
    const sources = data.git.sources;
    assert.deepEqual({ github: sources.github, gitea: sources.gitea, gitlab: sources.gitlab, meter: sources.meter }, { ...none, ...c.sources }, 'source buckets');
    // Metadata routing: a !N key asks glab on its own host, github.com #N asks gh, any other #N asks nothing.
    const metadata = trace.filter(x => x.command === 'gh' && x.args[0] === 'api' && /\/pulls\/\d+$/.test(x.args[1]) ||
      x.command === 'glab' && x.args[0] === 'api' && /^projects\//.test(x.args[3] || ''))
      .map(x => x.command === 'gh' ? ['gh', x.args[1]] : ['glab', x.args[2], x.args[3]]);
    assert.deepEqual(metadata.sort(), [...c.metadata].sort(), 'delivery metadata requests');
    if (c.kinds) assert.deepEqual(Object.fromEntries(data.delivery.kinds.map(k => [k.kind, k.prs])), c.kinds, 'kinds: a stored row keeps its kind, a meter-only row has none');

    if (c.savedDays) {
      // A day inside the 14-day Git window with full coverage is replaced. An older day keeps its saved count: a day row holds a count, not keys.
      const history = JSON.parse(fs.readFileSync(path.join(env.WORTHIT_HOME, 'history.json'))).days;
      assert.equal(history[day].prs, 3, 'history.json day replaced'); assert.equal(history[oldDay].prs, 4, 'history.json day outside the window kept');
      const store = new DatabaseSync(path.join(env.WORTHIT_HOME, 'worthit.db'));
      assert.deepEqual(store.prepare('SELECT day, prs FROM day ORDER BY day').all().map(r => ({ ...r })), [{ day: oldDay, prs: 4 }, { day, prs: 3 }], 'SQLite day rows');
      // worthit days attaches merged_prs to a day with usage.
      store.prepare('INSERT INTO day_provider (day, provider, api_usd, output_tokens, requests) VALUES (?, ?, ?, ?, ?)').run(day, 'codex', 1, 1, 1); store.close();
      const days = cli(['days', '--since', day, '--until', day]);
      assert.deepEqual(days.map(r => [r.period, r.merged_prs]), [[day, 3]], 'worthit days counts the merge request once');
    }
  } finally { isolated.cleanup(); }
}

const only = process.argv[2];
if (only && !cases[only]) throw new Error(`unknown case ${only}; cases: ${Object.keys(cases).join(', ')}`);
let failed = 0;
for (const [name, c] of Object.entries(cases)) {
  if (only && name !== only) continue;
  try { run(name, c); console.log(`gitlab-merge-request-key ${name}: ok`); }
  catch (error) { failed++; console.error(`gitlab-merge-request-key ${name}: FAIL ${error.message.split('\n').slice(0, 12).join('\n')}`); }
}
process.exitCode = failed ? 1 : 0;
