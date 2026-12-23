// Issue #315: in a terminal, `worthit --demo` with no agent ends by itself; with an agent it stays open for questions.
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
const BAR = 'Would you like to know anything else about your usage?', OFF = 'AI is off: run again and pick an agent to ask questions about your usage';
const cases = [
  { name: 'ai-no', installed: true, args: ['--git', 'yes', '--ai', 'no'], steps: [] },
  { name: 'wizard-no', installed: true, args: ['--hosts', 'none'], steps: [GIT, AI, SKILL] },
  { name: 'none-installed', installed: false, args: ['--hosts', 'none'], steps: [GIT, SKILL] },
  // The bar must still be there well after the 0.3 s in which a run without an agent ends; ctrl+c then ends it.
  { name: 'agent', installed: true, args: ['--git', 'yes', '--ai', 'claude'], steps: [[BAR, 1.5, '\x03']] },
];

async function check({ name, installed, args, steps }) {
  const isolated = isolatedEnvironment(), called = path.join(isolated.tmp, 'agent-called');
  try {
    if (installed) fs.writeFileSync(path.join(isolated.bin, 'claude'), `#!/bin/sh\n: > '${called}'\n`, { mode: 0o755 });
    const child = spawn(isolated.python, ['-I', path.join(fixture, 'drive-pty.py'), JSON.stringify(steps), process.execPath, path.join(root, 'bin/worthit.mjs'), '--demo', ...args],
      { cwd: isolated.tmp, env: { ...isolated.env, TERM: 'xterm-256color' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 40000 });
    const out = [], err = [];
    child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    const raw = Buffer.concat(out).toString('utf8'), text = strip(raw), agent = name === 'agent';
    if (artifacts) { fs.mkdirSync(artifacts, { recursive: true }); fs.writeFileSync(path.join(artifacts, `${name}.ansi`), raw); }
    assert.equal(code, 0, Buffer.concat(err).toString('utf8').trim() || text.slice(-500));
    assert.ok(raw.lastIndexOf('\x1b[?25h') > raw.lastIndexOf('\x1b[?25l'), 'the cursor is visible again');
    // The last drawing of each part is the one that stays on screen, in this order.
    const parts = ['✓ Step 1 of 3', '✓ Step 3 of 3', '✓ YOUR WEEK', '✓ SUMMARY', 'This run cost your machine', agent ? BAR : OFF], at = parts.map(p => text.lastIndexOf(p));
    assert.ok(at.every((x, i) => x > (i ? at[i - 1] : -1)), `on screen after the exit: ${JSON.stringify(parts.map((p, i) => [p, at[i]]))}`);
    assert.equal(text.includes(agent ? OFF : BAR), false, agent ? 'AI is on' : 'no question bar without an agent');
    if (!agent) assert.equal(text.trimEnd().endsWith(OFF), true, 'the closing line is the last one');
    assert.equal(fs.existsSync(called), false, 'the demo never starts the agent');
    console.log(`demo-exit: ${name} PASS`);
  } finally { isolated.cleanup(); }
}
const results = await Promise.allSettled(cases.map(check));
const failures = results.flatMap((r, i) => r.status === 'rejected' ? [`${cases[i].name}: ${r.reason.message}`] : []);
assert.equal(failures.length, 0, '\n' + failures.join('\n'));
