import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';

const folder = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(folder, '../../..');
const cliPath = path.join(root, 'bin/worthit.mjs');
const commands = path.join(folder, '../gitlab-merge-request-key/commands.mjs');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const repo = 'forge.example.test/group/project';
const meterDay = '2026-11-09', forgeDay = '2026-11-10';
const cutoffDay = '2026-10-31'; // Only the afternoon is within the 14-day Git window.
const isolated = isolatedEnvironment(), { tmp, bin, env } = isolated;
Object.assign(env, {
  NODE_OPTIONS: `--import=${path.join(root, 'test/support/clock.mjs')}`,
  FIXTURE_NOW: '2026-11-14T12:00:00Z',
  FIXTURE_TRACE: path.join(tmp, 'commands.jsonl'),
  FIXTURE_SPEC: path.join(tmp, 'spec.json'),
});

const cli = (...args) => {
  const result = spawnSync(process.execPath, [cliPath, ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr || result.error || result.stdout}`);
  return JSON.parse(result.stdout);
};

try {
  fs.writeFileSync(env.FIXTURE_SPEC, '{}');
  for (const command of ['usagemeter', 'gh', 'glab']) {
    fs.writeFileSync(path.join(bin, command), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(commands)} ${command} "$@"\n`, { mode: 0o755 });
  }

  fs.mkdirSync(env.METER_STATE_DIR, { recursive: true });
  const meter = new DatabaseSync(path.join(env.METER_STATE_DIR, 'meter.db'));
  meter.exec('CREATE TABLE pr (repo TEXT, pr INTEGER, merged_ms INTEGER); CREATE TABLE cwd_repo (repo TEXT, cwd TEXT, checked_ms INTEGER)');
  const insertMeter = meter.prepare('INSERT INTO pr VALUES (?, ?, ?)');
  // One meter timestamp falls before midnight, while the saved forge row puts the same merge just after midnight.
  insertMeter.run(repo, 1, Date.parse(`${meterDay}T23:58:00Z`));
  insertMeter.run(repo, 2, Date.parse(`${forgeDay}T14:00:00Z`));
  meter.close();

  fs.mkdirSync(env.WORTHIT_HOME);
  const storePath = path.join(env.WORTHIT_HOME, 'worthit.db'), store = new DatabaseSync(storePath);
  store.exec(`CREATE TABLE pr_kind (key TEXT PRIMARY KEY, merged_ms INTEGER, kind TEXT);
    CREATE TABLE day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER);
    CREATE TABLE day_provider (day TEXT, provider TEXT, api_usd REAL, output_tokens INTEGER, requests INTEGER, PRIMARY KEY (day, provider));`);
  const insertForge = store.prepare('INSERT INTO pr_kind VALUES (?, ?, ?)');
  insertForge.run(`${repo}!1`, Date.parse(`${forgeDay}T00:02:00Z`), 'fix');
  insertForge.run(`${repo}!2`, Date.parse(`${forgeDay}T14:00:00Z`), 'feat');
  const insertDay = store.prepare('INSERT INTO day VALUES (?, ?, ?)');
  const insertUsage = store.prepare("INSERT INTO day_provider VALUES (?, 'codex', 1, 1, 1)");
  // A legacy SQLite store has daily totals and saved usage but no corresponding history.json rows.
  for (const [day, prs] of [[meterDay, 1], [forgeDay, 3], [cutoffDay, 4]]) {
    insertDay.run(day, prs, 5);
    insertUsage.run(day);
  }
  store.close();

  const data = cli('--json', '--no-files', '--hosts', 'none', '--git', 'yes', '--ai', 'no');
  assert.equal(data.git.coverage.prs, true);
  assert.doesNotMatch(fs.readFileSync(env.FIXTURE_TRACE, 'utf8'), /^"unexpected"$/m);
  assert.deepEqual(data.projects.delivery.deliveries.flatMap(row => row.members).sort(), [`${repo}!1`, `${repo}!2`]);

  const days = cli('days', '--group', 'day', '--by', 'total', '--since', meterDay, '--until', forgeDay);
  const prsPerDay = cli('get', 'git.prs_per_day');
  const delivery = cli('get', 'delivery.days');
  const expected = [[meterDay, 0], [forgeDay, 2]];
  assert.deepEqual(prsPerDay.slice(1, 3), expected.map(([, prs]) => prs));
  assert.deepEqual(delivery.filter(row => row.day >= meterDay && row.day <= forgeDay).map(row => [row.day, row.prs]), expected);
  assert.deepEqual(days.map(row => [row.period, row.merged_prs]), expected, 'days must recount saved rows from the same merged PRs as git and delivery');
  assert.deepEqual(cli('sql', 'SELECT day, prs, commits FROM day ORDER BY day').map(row => [row.day, row.prs, row.commits]),
    [[cutoffDay, 4, 5], [meterDay, 0, 5], [forgeDay, 2, 0]]);
  console.log('days, git.prs_per_day and delivery agree after recounting the saved days');
} finally {
  isolated.cleanup();
}
