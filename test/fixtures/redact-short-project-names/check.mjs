// F13 regression: redactProjects uses token boundaries, avoids double-redaction, and redactProjectValues skips static schema/enum keys.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { demoData } from '../../../src/demo.mjs';
import { redactProjects, dataForAgent } from '../../../src/project-privacy.mjs';
import { runForAgent } from '../../../src/query.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const isolated = isolatedEnvironment(), { tmp, env } = isolated;

try {
  const base = demoData();
  const D = {
    ...base,
    plans: [
      { ...base.plans[0], key: 'claude', plan: 'Claude Ultra', tool: 'Claude Code', models: 'opus-5-5 70%, pro 30%' },
      { ...base.plans[1], key: 'google', plan: 'Google AI Ultra', tool: 'Antigravity', models: 'gemini-4-carbon 100%' },
      { ...base.plans[2], key: 'codex', plan: 'ChatGPT Pro', tool: 'Codex', models: 'gpt-6.1-sol 100%' },
    ],
    events: [
      { date: '2026-11-10', provider: 'claude', type: 'model_launch', title: 'check github.com/org/ai and ai daily with c++ and my.repo my.report', confidence: 'high', source: 'https://example.com/ai/notes' },
    ],
    warnings: ['machine local had error in /tmp/org/my.repo/log'],
    scan_errors: [{ machine: 'this machine', errors: ['cannot read github.com/org/code/file'], error_count: 1 }],
    projects: {
      ...base.projects,
      rows: [
        { project: 'github.com/org/ai', name: 'ai', api_value_usd: 10, output_tokens: 100, requests: 1, merged_prs: 0, usd_per_merged_pr: null, models: [] },
        { project: 'github.com/org/code', name: 'code', api_value_usd: 10, output_tokens: 100, requests: 1, merged_prs: 0, usd_per_merged_pr: null, models: [] },
        { project: 'github.com/org/pro', name: 'pro', api_value_usd: 10, output_tokens: 100, requests: 1, merged_prs: 0, usd_per_merged_pr: null, models: [] },
        { project: 'github.com/org/api', name: 'api', api_value_usd: 10, output_tokens: 100, requests: 1, merged_prs: 0, usd_per_merged_pr: null, models: [] },
        { project: 'github.com/org/c++', name: 'c++', api_value_usd: 10, output_tokens: 100, requests: 1, merged_prs: 0, usd_per_merged_pr: null, models: [] },
        { project: 'github.com/org/my.repo', name: 'my.repo', api_value_usd: 10, output_tokens: 100, requests: 1, merged_prs: 0, usd_per_merged_pr: null, models: [] },
        { project: 'github.com/org/repository', name: 'repository', api_value_usd: 10, output_tokens: 100, requests: 1, merged_prs: 0, usd_per_merged_pr: null, models: [] },
      ],
    },
  };

  const agentPayload = JSON.parse(dataForAgent(D));
  assert.deepEqual(agentPayload.plans.map(p => p.plan), ['Claude Ultra', 'Google AI Ultra', 'ChatGPT Pro'], 'plan names must not be mangled');
  assert.deepEqual(agentPayload.plans.map(p => p.tool), ['Claude Code', 'Antigravity', 'Codex'], 'plan tools must not be mangled');
  assert.deepEqual(agentPayload.tools.map(t => t.tool), ['Claude Code', 'Codex', 'Antigravity', 'omp', 'dsh'], 'tool labels must not be mangled');
  assert.equal(agentPayload.tools[0].priced, 'API list price', 'tools[].priced must not mangle API');
  assert.ok(agentPayload.months.some(m => m.plan === 'Google AI Ultra'), 'months[].plan preserved');
  assert.ok(agentPayload.months.some(m => m.plan === 'ChatGPT Pro'), 'months[].plan preserved');
  assert.ok(agentPayload.waste.some(w => w.account.startsWith('ChatGPT Pro')), 'waste[].account preserved');

  // Free text, event titles, event sources, warnings, and scan_errors ARE redacted with token boundaries.
  assert.equal(agentPayload.events[0].title, 'check [repository] and [repository] daily with [repository] and [repository] my.report');
  assert.equal(agentPayload.events[0].source, 'https://example.com/[repository]/notes');
  assert.equal(agentPayload.warnings, undefined);
  assert.deepEqual(agentPayload.scan_errors[0].errors[0], { provider: null, class: 'read_failed', count: 1 });
  assert.equal(agentPayload.scan_errors[0].machine, undefined);

  // Single-pass prevents double redaction for a repo named "repository".
  assert.equal(redactProjects('explain ai and github.com/org/code and repository', D),
    'explain [repository] and [repository] and [repository]');

  // Hyphen/underscore-delimited mentions of private repos ARE redacted (not loosened by [_-] boundary).
  assert.equal(redactProjects('check my.repo-service and my.repo-api and prefix_my.repo and code-runner and my_code and c++20', D),
    'check [repository]-service and [repository]-[repository] and prefix_[repository] and [repository]-runner and my_[repository] and [repository]20');

  // runForAgent(['sql', ...]) preserves static columns like plan/provider/proof.
  const store = env.WORTHIT_HOME;
  fs.mkdirSync(store, { recursive: true });
  const db = new DatabaseSync(path.join(store, 'worthit.db'));
  db.exec(`CREATE TABLE day_provider (day TEXT, provider TEXT, api_usd REAL, output_tokens INTEGER, requests INTEGER);
    CREATE TABLE day_model (day TEXT, model TEXT, provider TEXT, output_tokens INTEGER, api_usd REAL);
    CREATE TABLE day (day TEXT, prs INTEGER, commits INTEGER);
    CREATE TABLE plan_value (day TEXT, provider TEXT, plan TEXT, usd_per_full_week INTEGER, times_plan_price INTEGER, stretches INTEGER, proof TEXT, source_roots TEXT);
    INSERT INTO plan_value VALUES ('2026-11-13', 'google', 'Google AI Ultra', 120, 2, 1, 'measured', '[]');
    INSERT INTO plan_value VALUES ('2026-11-13', 'codex', 'ChatGPT Pro', 310, 7, 1, 'floor', '[]');`);
  db.close();

  // runForAgent uses module-level HOME captured at import time; test via child process with WORTHIT_HOME set.
  const { spawnSync } = await import('node:child_process');
  const sqlScript = `import assert from 'node:assert/strict';
import { runForAgent } from ${JSON.stringify(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../src/query.mjs'))};
const D = ${JSON.stringify(D)};
const rows = runForAgent(['sql', 'SELECT plan, provider, proof FROM plan_value ORDER BY provider'], D);
assert.deepEqual(rows, [
  { provider: 'codex', plan: 'ChatGPT Pro', proof: 'floor' },
  { provider: 'google', plan: 'Google AI Ultra', proof: 'measured' },
]);`;
  const rSql = spawnSync(process.execPath, ['--input-type=module', '-e', sqlScript], {
    cwd: tmp, env, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(rSql.status, 0, rSql.stderr);

  console.log('redact-short-project-names: PASS');
} finally {
  isolated.cleanup();
}
