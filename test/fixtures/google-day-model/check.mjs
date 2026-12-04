// F6 regression: unify 'google' vs 'antigravity' in day_model, core/weekly.py, and worthit days queries + legacy migration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

const cli = (args, store) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], {
    cwd: tmp, env: { ...env, WORTHIT_HOME: store }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout);
};

try {
  // Case A: Fresh Antigravity transcript scan stores 'google' in day_model and answers all days queries.
  writeAgySummaries(path.join(home, '.gemini/antigravity'));
  writeJsonl(path.join(home, '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl'), [
    { created_at: '2026-11-13T10:30:00Z', model: 'gemini-4-carbon', input_tokens: 100, output_tokens: 500000 },
  ]);
  const storeA = path.join(tmp, 'store-a');
  const D = cli(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], storeA);
  assert.equal(D.tools.find(t => t.key === 'antigravity').output, 500000, 'tools[].key keeps antigravity');

  const qModel = cli(['days', '--tool', 'google', '--by', 'model'], storeA);
  assert.equal(qModel.length, 1);
  assert.equal(qModel[0].model, 'gemini-4-carbon');
  assert.equal(qModel[0].output_tokens, 500000);

  const qFilter = cli(['days', '--tool', 'google', '--model', 'gemini'], storeA);
  assert.equal(qFilter.length, 1);
  assert.equal(qFilter[0].output_tokens, 500000);

  const qTool = cli(['days', '--tool', 'google', '--by', 'tool', '--model', 'gemini'], storeA);
  assert.equal(qTool.length, 1);
  assert.equal(qTool[0].tool, 'google');
  assert.equal(qTool[0].output_tokens, 500000);

  const qByTool = cli(['days', '--by', 'tool', '--model', 'gemini'], storeA);
  assert.equal(qByTool[0].tool, 'google');

  const qAlias = cli(['days', '--tool', 'antigravity', '--by', 'model'], storeA);
  assert.equal(qAlias.length, 1);
  assert.equal(qAlias[0].output_tokens, 500000);

  const sqlProviders = cli(['sql', 'SELECT DISTINCT provider FROM day_model'], storeA);
  assert.deepEqual(sqlProviders, [{ provider: 'google' }]);

  const schema = cli(['schema'], storeA);
  assert.match(schema.day_model.columns.provider, /google.*Antigravity/i);

  // Case B: Legacy unmigrated worthit.db works on read-only days queries AND migrates monotonically on rescan.
  const storeB = path.join(tmp, 'store-b');
  fs.mkdirSync(storeB, { recursive: true });
  const db = new DatabaseSync(path.join(storeB, 'worthit.db'));
  db.exec(`CREATE TABLE day_provider (day TEXT, provider TEXT, api_usd REAL, output_tokens INTEGER, requests INTEGER, PRIMARY KEY (day, provider));
    CREATE TABLE day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER);
    CREATE TABLE plan_value (day TEXT, provider TEXT, plan TEXT, usd_per_full_week INTEGER, times_plan_price INTEGER, stretches INTEGER, proof TEXT, source_roots TEXT, PRIMARY KEY (day, provider));
    CREATE TABLE day_model (day TEXT, model TEXT, provider TEXT, output_tokens INTEGER, api_usd REAL, PRIMARY KEY (day, model, provider));
    INSERT INTO day_model VALUES ('2026-11-10', 'gemini-4-carbon', 'antigravity', 500000, 5.2);
    INSERT INTO day_model VALUES ('2026-11-10', 'gemini-4-carbon', 'google', 200000, 2.0);
    INSERT INTO day_model VALUES ('2026-11-09', 'gemini-4-carbon', 'antigravity', 300000, 3.1);`);
  db.close();

  const preMigrated = cli(['days', '--tool', 'google', '--by', 'tool', '--since', '2026-11-09', '--until', '2026-11-09', '--model', 'gemini'], storeB);
  assert.equal(preMigrated.length, 1);
  assert.equal(preMigrated[0].tool, 'google');
  assert.equal(preMigrated[0].output_tokens, 300000);

  const overlap = cli(['days', '--tool', 'antigravity', '--by', 'model', '--since', '2026-11-10', '--until', '2026-11-10'], storeB);
  assert.equal(overlap[0].output_tokens, 500000);
  assert.equal(overlap[0].api_usd, 5.2);

  cli(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], storeB);
  const migratedRows = cli(['sql', "SELECT day, model, provider, output_tokens, api_usd FROM day_model WHERE day IN ('2026-11-09','2026-11-10') ORDER BY day"], storeB);
  assert.deepEqual(migratedRows, [
    { day: '2026-11-09', model: 'gemini-4-carbon', provider: 'google', output_tokens: 300000, api_usd: 3.1 },
    { day: '2026-11-10', model: 'gemini-4-carbon', provider: 'google', output_tokens: 500000, api_usd: 5.2 },
  ]);
  const noDoubleCount = cli(['days', '--by', 'model', '--since', '2026-11-10', '--until', '2026-11-10'], storeB);
  assert.equal(noDoubleCount.find(r => r.model === 'gemini-4-carbon').output_tokens, 500000);

  console.log('google-day-model: PASS');
} finally {
  isolated.cleanup();
}
