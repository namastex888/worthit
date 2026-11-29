// F3 regression: strict --ai / --git validation, no silent cross-vendor fallback, and truthful cached rc.agent attribution.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { strip } from '../../../src/draw.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, bin, env } = isolated;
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

  const aiTrace = path.join(tmp, 'ai-trace.jsonl');
  const agentScript = path.join(tmp, 'agent-stub.mjs');
  const patches = [
    JSON.stringify({ op: 'add', path: '/root', value: 'r' }),
    JSON.stringify({ op: 'add', path: '/elements/r', value: { type: 'Stack', props: {}, children: ['v', 't'] } }),
    JSON.stringify({ op: 'add', path: '/elements/v', value: { type: 'Verdict', props: { text: 'Stub verdict' }, children: [] } }),
    JSON.stringify({ op: 'add', path: '/elements/t', value: { type: 'Tiles', props: {}, children: [] } }),
  ].join('\n') + '\n';
  fs.writeFileSync(agentScript, `import fs from 'node:fs';
const cli = process.argv[2];
for await (const _ of process.stdin) {}
fs.appendFileSync(process.env.FIXTURE_AI_TRACE, JSON.stringify({ cli }) + '\\n');
if (cli === 'claude') {
  if (process.env.FIXTURE_CLAUDE_MODE === 'fail') {
    process.stderr.write('claude auth failed\\n');
    process.exit(1);
  }
  console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: ${JSON.stringify(patches)} } } }));
} else if (cli === 'codex') {
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: ${JSON.stringify(patches)} } }));
}
`);
  for (const cli of ['claude', 'codex']) {
    fs.writeFileSync(path.join(bin, cli), `#!/bin/sh\nexec '${process.execPath}' '${agentScript}' '${cli}' "$@"\n`, { mode: 0o755 });
  }

  const runCli = (args, extraEnv = {}, cwd = tmp) => spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], {
    cwd, input: '', env: { ...env, COLUMNS: '120', LINES: '40', FIXTURE_AI_TRACE: aiTrace, ...extraEnv },
    encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });

  // Case A: Invalid --ai and --git flags exit 2 without invoking any AI CLI.
  const invalidCases = [
    ['--json', '--hosts', 'none', '--no-files', '--ai', 'none'],
    ['--json', '--hosts', 'none', '--no-files', '--ai', 'false'],
    ['--json', '--hosts', 'none', '--no-files', '--ai=no'],
    ['--json', '--hosts', 'none', '--no-files', '--ai'],
    ['--json', '--hosts', 'none', '--no-files', '--ai', '--git', 'no'],
    ['--json', '--hosts', 'none', '--no-files', '--git', 'false'],
    ['--json', '--hosts', 'none', '--no-files', '--git=no'],
    ['--json', '--hosts', 'none', '--no-files', '--git'],
    ['--json', '--hosts', 'none', '--no-files', '--ai', 'omp'], // uninstalled agent
    ['share', 'custom topic', '--demo', '--no-files', '--ai', 'none'],
    ['share', 'custom topic', '--demo', '--no-files', '--ai', 'omp'],
  ];
  fs.writeFileSync(aiTrace, '');
  for (const args of invalidCases) {
    const r = runCli(args);
    assert.equal(r.status, 2, `expected exit 2 for ${args.join(' ')}, got ${r.status} (stderr: ${r.stderr})`);
  }
  assert.equal(fs.readFileSync(aiTrace, 'utf8'), '', 'invalid flags must never invoke any AI CLI');

  // --help still exits 0.
  const helpRes = runCli(['--help']);
  assert.equal(helpRes.status, 0);

  // Case B: Failing --ai claude falls back to built-in tables, NEVER invokes codex, and writes no report-cache.json.
  const storeFail = path.join(tmp, 'store-fail');
  fs.writeFileSync(aiTrace, '');
  const failRun = runCli(['--hosts', 'none', '--git', 'no', '--ai', 'claude', '--no-files'], { WORTHIT_HOME: storeFail, FIXTURE_CLAUDE_MODE: 'fail' });
  assert.equal(failRun.status, 0, failRun.stderr);
  const callsB = fs.readFileSync(aiTrace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  assert.deepEqual(callsB.map(c => c.cli), ['claude'], 'failing claude must NOT silently fall back to codex');
  assert.equal(fs.existsSync(path.join(storeFail, 'report-cache.json')), false, 'failed AI run must not write report-cache.json');
  assert.match(strip(failRun.stdout), /WHICH PLAN GAVE MORE/, 'built-in tables still render on AI failure');

  // Case C: Successful run caches report, and subsequent cache hit displays rc.agent rather than requested agent.model.
  const storeCache = path.join(tmp, 'store-cache');
  fs.writeFileSync(aiTrace, '');
  const okRun1 = runCli(['--hosts', 'none', '--git', 'no', '--ai', 'claude', '--no-files'], { WORTHIT_HOME: storeCache, FIXTURE_CLAUDE_MODE: 'ok' });
  assert.equal(okRun1.status, 0, okRun1.stderr);
  const cacheFile = path.join(storeCache, 'report-cache.json');
  assert.ok(fs.existsSync(cacheFile), 'report-cache.json created on success');
  const rc = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  rc.agent = 'cached-custom-model';
  fs.writeFileSync(cacheFile, JSON.stringify(rc));

  fs.writeFileSync(aiTrace, '');
  const okRun2 = runCli(['--hosts', 'none', '--git', 'no', '--ai', 'claude', '--no-files'], { WORTHIT_HOME: storeCache, FIXTURE_CLAUDE_MODE: 'ok' });
  assert.equal(okRun2.status, 0, okRun2.stderr);
  assert.equal(fs.readFileSync(aiTrace, 'utf8'), '', 'cache hit must not invoke AI CLI');
  assert.match(strip(okRun2.stdout), /cached-custom-model/, 'cache hit must display rc.agent');

  // Case D: share() with uninstalled saved settings.last.agent does not silently invoke AGENTS[0] (claude).
  fs.writeFileSync(path.join(storeCache, 'settings.json'), JSON.stringify({ last: { hosts: [], git: false, ai: true, agent: 'omp' } }));
  fs.writeFileSync(aiTrace, '');
  const shareRes = runCli(['share', 'my custom topic', '--no-files'], { WORTHIT_HOME: storeCache });
  assert.equal(shareRes.status, 0, shareRes.stderr);
  assert.equal(fs.readFileSync(aiTrace, 'utf8'), '', 'uninstalled saved agent must not fall back to claude');
  const shareOut = JSON.parse(shareRes.stdout);
  assert.equal(shareOut.topic, 'allowance');
  assert.ok(shareOut.warnings.some(w => /needs an AI agent/i.test(w)));

  console.log('ai-git-flag-validation: PASS');
} finally {
  isolated.cleanup();
}
