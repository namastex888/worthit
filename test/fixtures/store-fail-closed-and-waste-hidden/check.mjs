// F11 regression: worthit.db / last.json write failures must fail closed (exit 1) and waste_hidden must be computed before clearing waste.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { blocks, strip } from '../../../src/draw.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

try {
  const reset = 1794657600;
  writeJsonl(path.join(home, '.claude/projects/p1/s1.jsonl'), [
    { timestamp: '2026-11-13T08:30:00Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 0, output_tokens: 500000 } } },
  ]);
  writeJsonl(path.join(home, '.worthit/claude-limits.jsonl'), [
    { ts: '2026-11-13T04:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:01:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T04:02:00Z', session: 's3', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 0, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T08:00:00Z', session: 's1', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 50, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
    { ts: '2026-11-13T12:00:00Z', session: 's2', account: 'acct', model: 'claude-sonnet-5-5', seven_day: { used_percentage: 100, resets_at: reset }, five_hour: { used_percentage: 0, resets_at: reset } },
  ]);

  const invoke = (args, store, cwd) => spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], {
    cwd, env: { ...env, WORTHIT_HOME: store }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });

  // 1. worthit.db blocked as directory (EISDIR) on --json and weekly.
  const storeDbDir = path.join(tmp, 'store-db-dir'), outDbDir = path.join(tmp, 'out-db-dir');
  fs.mkdirSync(path.join(storeDbDir, 'worthit.db'), { recursive: true });
  fs.mkdirSync(outDbDir, { recursive: true });
  const rDbJson = invoke(['--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], storeDbDir, outDbDir);
  assert.equal(rDbJson.status, 1, `--json must exit 1 when worthit.db is EISDIR (got ${rDbJson.status})`);
  assert.equal(rDbJson.stdout, '');
  assert.match(rDbJson.stderr, /worthit\.db/);
  const auditDbFiles = fs.readdirSync(outDbDir).filter(f => f.endsWith('-worthit-audit.log'));
  assert.equal(auditDbFiles.length, 1, 'audit log retained on worthit.db failure');
  assert.match(fs.readFileSync(path.join(outDbDir, auditDbFiles[0]), 'utf8'), /worthit\.db/);

  const rDbWeekly = invoke(['weekly', '--hosts', 'none', '--no-files'], storeDbDir, outDbDir);
  assert.equal(rDbWeekly.status, 1, `weekly must exit 1 when worthit.db is EISDIR (got ${rDbWeekly.status})`);
  assert.equal(rDbWeekly.stdout, '');
  assert.match(rDbWeekly.stderr, /worthit\.db/);

  // 2. worthit.db corrupt file (SQLITE_NOTADB) on --json.
  const storeDbCorrupt = path.join(tmp, 'store-db-corrupt');
  fs.mkdirSync(storeDbCorrupt, { recursive: true });
  fs.writeFileSync(path.join(storeDbCorrupt, 'worthit.db'), 'not-a-sqlite-file');
  const rDbCorrupt = invoke(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none'], storeDbCorrupt, tmp);
  assert.equal(rDbCorrupt.status, 1, `corrupt worthit.db must exit 1 (got ${rDbCorrupt.status})`);
  assert.equal(rDbCorrupt.stdout, '');
  assert.match(rDbCorrupt.stderr, /worthit\.db/);

  // 3. last.json blocked as directory (EISDIR) on --json and weekly.
  const storeLastDir = path.join(tmp, 'store-last-dir'), outLastDir = path.join(tmp, 'out-last-dir');
  fs.mkdirSync(path.join(storeLastDir, 'last.json'), { recursive: true });
  fs.mkdirSync(outLastDir, { recursive: true });
  const rLastJson = invoke(['--json', '--git', 'no', '--ai', 'no', '--hosts', 'none'], storeLastDir, outLastDir);
  assert.equal(rLastJson.status, 1, `--json must exit 1 when last.json is EISDIR (got ${rLastJson.status})`);
  assert.equal(rLastJson.stdout, '');
  assert.match(rLastJson.stderr, /last\.json/);
  const auditLastFiles = fs.readdirSync(outLastDir).filter(f => f.endsWith('-worthit-audit.log'));
  assert.equal(auditLastFiles.length, 1, 'audit log retained on last.json failure');
  assert.match(fs.readFileSync(path.join(outLastDir, auditLastFiles[0]), 'utf8'), /last\.json/);

  const rLastWeekly = invoke(['weekly', '--hosts', 'none', '--no-files'], storeLastDir, outLastDir);
  assert.equal(rLastWeekly.status, 1, `weekly must exit 1 when last.json is EISDIR (got ${rLastWeekly.status})`);
  assert.equal(rLastWeekly.stdout, '');
  assert.match(rLastWeekly.stderr, /last\.json/);

  // 4. waste_hidden computed before waste.length = 0 and rendered by WasteTable.
  const wasteRes = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { buildData } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/collect.mjs')).href)};
    const prices = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root, 'core/prices.json'))}, 'utf8'));
    const mkWeek = (acct, usd, reset) => ({
      provider: 'codex', account: acct, quality: 'clean', status: 'closed', capped: true,
      meter_end_pct: 100, window_reset: reset, usd_per_full_week: usd,
      measured: { api_usd: usd, output_tokens: 1000, cached_input_tokens: 0, model_mix_by_usd: {} },
    });
    const report = {
      prices,
      activity: [],
      project_activity: [],
      codex_weeks: [
        mkWeek('acct-a', 400, '2026-11-12T12:00:00Z'),
        mkWeek('acct-b', 400, '2026-11-13T12:00:00Z'),
        mkWeek('acct-c', 50, '2026-11-13T13:00:00Z'),
      ],
    };
    console.log(JSON.stringify(buildData(report, null, { days: 21 }, { counts: {}, hosts: [] })));
  `], { cwd: root, env: { ...env, WORTHIT_HOME: path.join(tmp, 'store-waste') }, encoding: 'utf8' });
  assert.equal(wasteRes.status, 0, wasteRes.stderr);
  const wasteData = JSON.parse(wasteRes.stdout);
  assert.equal(wasteData.waste_hidden, 1, 'waste_hidden must reflect filtered <0.25*med account-weeks');
  assert.equal(wasteData.waste.find(w => w.account.startsWith('ChatGPT Pro'))?.account_weeks, 2);
  const tableText = strip(blocks.WasteTable(wasteData).join('\n'));
  assert.match(tableText, /1 smaller account-weeks not shown/);

  console.log('store-fail-closed-and-waste-hidden: PASS');
} finally {
  isolated.cleanup();
}
