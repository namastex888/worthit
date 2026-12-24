// Issue #315: in a terminal, `worthit --demo` with no agent ends by itself; with an agent it stays open for questions.
// Issue #318: a --git or --ai flag given alone is used, and only the questions that no flag answered are asked.
// stdin and stdout are both a pseudo-terminal: with stdin closed the demo always ended, so that hides the bug.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';

const fixture = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(fixture, '../../..');
const artifacts = process.env.WORTHIT_FIXTURE_ARTIFACTS;
const strip = s => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const GIT = ['Include git data', 0.3, 'y'], AI = ['Use an AI agent', 0.3, 'n'], SKILL = ['Install the worthit skill', 0.3, 'n'];
const NO_GIT = ['Include git data', 0.3, 'n'], AI_YES = ['Use an AI agent', 0.3, 'y'], SECOND = [['Which agent?', 0.3, '\x1b[B'], ['Which agent?', 0.3, '\r']], MACHINES = ['Include your other machines?', 0.3, '\r'];
const QUESTIONS = ['Same settings as last time?', MACHINES[0], GIT[0], AI[0], 'Which agent?', SKILL[0]];
const BAR = 'Would you like to know anything else about your usage?', OFF = 'AI is off: run again and pick an agent to ask questions about your usage';
// The bar must still be there well after the 0.3 s in which a run without an agent ends; ctrl+c then ends it.
const STAY = [BAR, 1.5, '\x03'], CLAUDE = 'claude-sonnet-5-5', CODEX = 'gpt-6.1-sol', both = ['claude', 'codex'];
// clis: the stand-in agents on PATH. model: the agent the run must use; without it AI is off. git: false when git data is off.
// last: a run without --demo on an empty store, and the settings it must save for "Same settings as last time?".
const cases = [
  { name: 'ai-no', clis: ['claude'], args: ['--git', 'yes', '--ai', 'no'], steps: [] },
  { name: 'wizard-no', clis: ['claude'], args: ['--hosts', 'none'], steps: [GIT, AI, SKILL] },
  { name: 'none-installed', clis: [], args: ['--hosts', 'none'], steps: [GIT, SKILL] },
  { name: 'agent', clis: ['claude'], args: ['--git', 'yes', '--ai', 'claude'], steps: [STAY], model: CLAUDE },
  { name: 'no-flags-two-agents', clis: both, args: [], steps: [MACHINES, GIT, AI_YES, ...SECOND, SKILL, STAY], model: CODEX },
  { name: 'only-ai-no', clis: both, args: ['--ai', 'no', '--hosts', 'none'], steps: [GIT, SKILL] },
  { name: 'only-ai-claude', clis: both, args: ['--ai', 'claude', '--hosts', 'none'], steps: [GIT, SKILL, STAY], model: CLAUDE },
  { name: 'only-git-no', clis: both, args: ['--git', 'no', '--hosts', 'none'], steps: [AI_YES, ...SECOND, SKILL, STAY], model: CODEX, git: false },
  { name: 'only-git-yes-no-agent', clis: [], args: ['--git', 'yes', '--hosts', 'none'], steps: [SKILL] },
  { name: 'only-git-yes-machines', clis: [], args: ['--git', 'yes'], steps: [MACHINES, SKILL] },
  { name: 'real-only-ai-no', clis: both, args: ['--ai', 'no', '--hosts', 'none', '--no-files'], steps: [NO_GIT], git: false, last: { hosts: [], git: false, ai: false, agent: null } },
  { name: 'real-only-ai-codex', clis: both, args: ['--ai', 'codex', '--hosts', 'none', '--no-files'], steps: [NO_GIT, STAY], model: CODEX, git: false, last: { hosts: [], git: false, ai: true, agent: 'codex' } },
];

async function check({ name, clis, args, steps, model, git = true, last }) {
  const isolated = isolatedEnvironment(), called = path.join(isolated.tmp, 'agent-called-');
  try {
    for (const cli of clis) fs.writeFileSync(path.join(isolated.bin, cli), `#!/bin/sh\n/bin/cat > '${called}${cli}'\n`, { mode: 0o755 });
    const child = spawn(isolated.python, ['-I', path.join(fixture, 'drive-pty.py'), JSON.stringify(steps), process.execPath, path.join(root, 'bin/worthit.mjs'), ...(last ? [] : ['--demo']), ...args],
      { cwd: isolated.tmp, env: { ...isolated.env, TERM: 'xterm-256color' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 40000 });
    const out = [], err = [];
    child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    const raw = Buffer.concat(out).toString('utf8'), text = strip(raw), agent = !!model;
    if (artifacts) { fs.mkdirSync(artifacts, { recursive: true }); fs.writeFileSync(path.join(artifacts, `${name}.ansi`), raw); }
    assert.deepEqual(QUESTIONS.filter(q => text.includes(q)), QUESTIONS.filter(q => steps.some(s => s[0] === q)), 'only the questions that no flag answered are asked');
    assert.equal(code, 0, Buffer.concat(err).toString('utf8').trim() || text.slice(-500));
    assert.ok(raw.lastIndexOf('\x1b[?25h') > raw.lastIndexOf('\x1b[?25l'), 'the cursor is visible again');
    // The last drawing of each part is the one that stays on screen, in this order.
    const total = git ? 3 : 2, parts = [`✓ Step 1 of ${total}`, `✓ Step ${total} of ${total}`, '✓ YOUR WEEK', ...(last ? [] : ['✓ SUMMARY', 'This run cost your machine']), agent ? BAR : OFF], at = parts.map(p => text.lastIndexOf(p));
    assert.ok(at.every((x, i) => x > (i ? at[i - 1] : -1)), `on screen after the exit: ${JSON.stringify(parts.map((p, i) => [p, at[i]]))}`);
    assert.equal(text.includes(agent ? OFF : BAR), false, agent ? 'AI is on' : 'no question bar without an agent');
    if (!agent) assert.equal(text.trimEnd().endsWith(OFF), true, 'the closing line is the last one');
    if (agent && !last) assert.ok(text.slice(at[3]).split('\n')[0].includes(model), `the summary is by ${model}`);
    assert.deepEqual(clis.filter(cli => fs.existsSync(called + cli)), last?.agent ? [last.agent] : [], 'only a real run starts an agent, and only the chosen one');
    if (last) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(isolated.env.WORTHIT_HOME, 'settings.json'), 'utf8')).last, last, 'saved for the next run');
    console.log(`demo-exit: ${name} PASS`);
  } finally { isolated.cleanup(); }
}
const results = [];
for (let i = 0; i < cases.length; i += 6) results.push(...await Promise.allSettled(cases.slice(i, i + 6).map(check)));   // six at a time: a slow CI machine
const failures = results.flatMap((r, i) => r.status === 'rejected' ? [`${cases[i].name}: ${r.reason.message}`] : []);
assert.equal(failures.length, 0, '\n' + failures.join('\n'));
