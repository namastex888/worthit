import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { tmp, python, env, cleanup } = isolatedEnvironment();
const support = path.join(root, 'test/support');
Object.assign(env, { TZ: 'America/Sao_Paulo', PYTHONPATH: support,
  NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}` });
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: tmp, env, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return result;
};

try {
  const scans = path.join(tmp, 'scans'), out = path.join(tmp, 'reports');
  fs.mkdirSync(scans);
  env.WORTHIT_OUT = out;
  const hour = '2026-11-14T01', utcDay = '2026-11-14', localDay = '2026-11-13';
  const bucket = (provider, model, output, input_uncached = 0) => ({
    provider, model, output, input_uncached, hour, account: null, requests: 1, session: `fixture-${provider}-${model}`,
  });
  const meter = (id, tool, model, output, usd) => [id, Date.parse(hour + ':00:00Z'), tool, model, 20000, 0, 0, output, 0, 1, usd];
  fs.writeFileSync(path.join(scans, 'fixture-a.json'), JSON.stringify({
    host: 'fixture-a', since: '2026-11-01T00:00:00Z',
    buckets: [
      bucket('claude', 'claude-sonnet-5-5', 0, 50000),
      bucket('claude', 'claude-opus-5-5', 200),
      bucket('claude', 'claude-sonnet-5', 400),
      bucket('codex', 'gpt-6.2-sol', 10000),
      bucket('codex', undefined, 200),
    ],
  }));
  fs.writeFileSync(path.join(scans, 'fixture-b.json'), JSON.stringify({
    host: 'fixture-b', since: '2026-11-01T00:00:00Z',
    buckets: [bucket('antigravity', 'gemini-4-carbon', 50000)],
    meter_usage: [meter('fixture-omp', 'omp', null, 2000, 0.36), meter('fixture-dsh', 'dsh-tui', 'fixture-model', 5000, 0.55)],
  }));
  const transcript = path.join(env.CLAUDE_CONFIG_DIR, 'projects', 'fixture', 'usage.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, JSON.stringify({ timestamp: hour + ':00:00Z', sessionId: 'fixture-claude-unknown',
    requestId: 'fixture-unknown', message: { id: 'fixture-message', usage: { input_tokens: 1000, output_tokens: 500 } } }) + '\n');
  const extracted = run(python, [path.join(root, 'core/extract_usage.py'), '21']).stdout;
  fs.writeFileSync(path.join(scans, 'fixture-c.json'), extracted);
  run(python, [path.join(root, 'core/weekly.py'), scans]);
  const saveReport = () => run(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import path from 'node:path';
    import { buildData } from ${JSON.stringify(new URL('../../../src/collect.mjs', import.meta.url).href)};
    const reportFile = path.join(process.env.WORTHIT_OUT, 'weeks', '2026-11-14', 'report.json');
    buildData(JSON.parse(fs.readFileSync(reportFile)), null, { days: 21 }, { counts: {} });
  `]);

  const rows = (...args) => JSON.parse(run(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'days', ...args]).stdout);
  const totals = items => ({ cents: items.reduce((sum, r) => sum + Math.round(r.api_usd * 100), 0),
    tokens: items.reduce((sum, r) => sum + r.output_tokens, 0), unpriced: Math.max(...items.map(r => r.has_unpriced)) });
  const window = ['--since', localDay, '--until', utcDay];
  saveReport();
  const localTools = rows('--by', 'tool', ...window);
  const models = rows('--by', 'model', ...window);
  assert.deepEqual(localTools.map(r => r.tool).sort(), ['claude', 'codex', 'dsh', 'google', 'omp']);
  assert.deepEqual(totals(models), totals(localTools), 'both calendar views conserve dollars and tokens across the full window');
  assert.ok(localTools.every(r => r.period === localDay && r.day_basis === 'local' && r.api_usd > 0));
  assert.ok(models.every(r => r.period === utcDay && r.day_basis === 'utc'));

  env.TZ = 'UTC';
  env.WORTHIT_HOME = path.join(tmp, 'utc-store');
  saveReport();
  const utcDayArgs = ['--since', utcDay, '--until', utcDay];
  const utcTools = rows('--by', 'tool', ...utcDayArgs);
  assert.deepEqual(rows('--by', 'model', ...utcDayArgs), models);
  assert.deepEqual(totals(models), totals(utcTools), 'daily model and tool totals agree when both calendars are UTC');
  for (const toolRow of utcTools) {
    assert.deepEqual(totals(rows('--by', 'model', '--tool', toolRow.tool, ...utcDayArgs)), totals([toolRow]), toolRow.tool);
  }
  assert.ok(models.some(r => r.model === 'claude-sonnet-5-5' && r.output_tokens === 0 && r.api_usd === 0.10));
  assert.ok(models.some(r => r.model === 'unknown' && r.api_usd === 0.36 && r.output_tokens === 2700 && r.has_unpriced === 1));
  assert.deepEqual(rows('--by', 'model', '--model', 'unknown', ...utcDayArgs), models.filter(r => r.model === 'unknown'));
  console.log('days-model-gap: same-basis daily and cross-basis whole-window totals match, including zero output and missing models');
} finally {
  cleanup();
}
