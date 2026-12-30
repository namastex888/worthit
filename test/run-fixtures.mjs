// One process per plain check.mjs; always finish discovery before reporting failure.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from './support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(root, 'test/fixtures');
// These regression cases must not silently disappear from CI. Extra folders are discovered too.
const required = [
  'no-answer-machine',
  'left-out-machine',
  'second-code-host-account',
  'keep-saved-days',
  'saved-days-recount',
  'history-unparsable',
  'history-scan-coverage',
  'day-model-complete-day',
  'days-model-gap',
  'days-merged-prs-match',
  'weekly-checkpoint',
  'scan-cache-home',
  'ledger-week-proof',
  'log-evidence',
  'day-basis-label',
  'card-render',
  'share-bar-bounds',
  'json-audit',
  'command-audit',
  'share-delivery-fallback',
  'share-topics-listed',
  'plain-surfaces',
  'share-no-plan',
  'dashboard-lines',
  'machine-notes',
  'symmetric-percent',
  'plan-box-adds-up',
  'demo-contract',
  'run-keep-atomic',
  'demo-lookups',
  'project-stats',
  'work-elsewhere',
  'removed-worktree-project',
  'reused-worktree-path',
  'delivery-models',
  'delivery-forges',
  'pr-evidence-budget',
  'pr-evidence-revalidation',
  'pr-evidence-version',
  'pr-evidence-write-rule',
  'pr-evidence-corruption',
  'pr-evidence-newer-store',
  'pr-evidence-parity',
  'pr-evidence-privacy',
  'pr-evidence-opt-out',
  'pr-evidence-coverage-data',
  'delivery-request-budget',
  'delivery-squash-budget-order',
  'delivery-pipeline',
  'delivery-upgrade-privacy',
  'delivery-floor-format',
  'usage-floor-comparisons',
  'demo-startup',
  'allowance-post-proof',
  'source-roots',
  'you-whole-words',
  'dashboard-chrome',
  'git-source-coverage',
  'retire-machine',
  'scan-json-validation',
  'scan-errors-surface',
  'gh-multi-account-watermark',
  'unpriced-models',
  'claude-list-prices',
  'price-gpt-6-luna',
  'prices-2026-12-23',
  'pricing-upgrade',
  'corrupt-zst-archive',
  'antigravity-transcript-audit',
  'store-fail-closed-and-waste-hidden',
  'meter-sync-order',
  'meter-store-am-home',
  'ai-git-flag-validation',
  'google-day-model',
  'months-measured-proof',
  'dashboard-png-validation',
  'share-demo-and-clipboard',
  'redact-short-project-names',
  'm5-schema-and-weekly-followup',
  'google-effort-prices',
  'gitlab-merge-request-key',
  'antigravity-project-folder',
  'runner-durations',
  'gh-search-rate-limit',
  'codex-cache-write-once',
  'claude-account-survives-logout',
  'claude-shared-projects-two-accounts',
  'claude-single-login-per-window',
  'claude-cap-match-unlogged-partial',
  'claude-no-model-tokens',
  'claude-no-id-records',
  'claude-dup-raise',
  'antigravity-claude-effort-price',
  'settings-unparsable',
  'unknown-model-mix',
  'alex-bridge-requests',
  'agy-two-accounts-one-machine',
  'google-unknown-pool-not-clean',
  'google-ledger-unproven-history',
  'waste-measured',
  'step-lines',
  'demo-exit',
  'ask-once',
];
// Per-fixture wall-time budget in ms; every fixture not listed gets the default.
const budgets = { 'git-source-coverage': 180000 }, defaultBudget = 120000;
let failed = 0, ran = 0;
// Every result line goes through here, so each PASS and FAIL carries the time since `started`.
const report = (name, started, reason) => {
  const took = `${((performance.now() - started) / 1000).toFixed(1)}s`;
  if (reason === undefined) return console.log(`fixture ${name}: PASS (${took})`);
  failed++;
  console.error(`fixture ${name}: FAIL (${reason}, after ${took})`);
};
const runnerStarted = performance.now();
let folders = [];
try { folders = fs.readdirSync(fixtures, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort(); }
catch (error) { report('discovery', runnerStarted, error.message); }
for (const name of required) if (!folders.includes(name)) report(name, runnerStarted, 'missing fixture folder');
if (!folders.length) report('discovery', runnerStarted, 'no fixture folders');
for (const name of folders) {
  const started = performance.now();
  const check = path.join(fixtures, name, 'check.mjs');
  let isolated;
  try {
    if (!fs.existsSync(check) || !fs.statSync(check).isFile()) { report(name, started, 'missing check.mjs'); continue; }
    if (!fs.readFileSync(check, 'utf8').trim()) { report(name, started, 'empty check.mjs'); continue; }
    isolated = isolatedEnvironment();
    console.log(`fixture ${name}: RUN`);
    ran++;
    const r = spawnSync(process.execPath, [check], { cwd: root, env: isolated.env, encoding: 'utf8', maxBuffer: 16 << 20, timeout: Object.hasOwn(budgets, name) ? budgets[name] : defaultBudget });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    report(name, started, r.error || r.status !== 0 ? r.error?.message || `exit ${r.status}, signal ${r.signal || 'none'}` : undefined);
  } catch (error) { report(name, started, error.message); }
  finally { isolated?.cleanup(); }
}
console.log(`fixtures: ${ran} run, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
