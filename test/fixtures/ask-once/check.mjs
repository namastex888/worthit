// Issue #320: `--ask` answers one question and ends, in a terminal and piped; without an agent it says so and fails.
// A terminal case has stdin and stdout on one pseudo-terminal: with stdin closed the run always ended, so that hides the bug.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), driver = path.join(root, 'test/fixtures/demo-exit/drive-pty.py');
const strip = s => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const QUESTION = 'which plan gave more', BAR = 'Would you like to know anything else about your usage?', OFF = 'AI is off: run again';
const NEEDS = '--ask needs an AI agent', ANSWER = 'the stand-in agent answers', SAMPLE = 'This is sample data.';
const REAL = ['--hosts', 'none', '--no-files'];
const GIT_NO = ['Include git data', 0.3, 'n'], AI_NO = ['Use an AI agent', 0.3, 'n'], SAME = ['Same settings as last time?', 0.3, 'y'];
// code 0: the answer is on screen. code 2: the sentence is, nothing was scanned and no agent was called.
const cases = [
  { name: 'terminal-agent', tty: true, args: [...REAL, '--git', 'no', '--ai', 'claude'], code: 0, answer: ANSWER },
  { name: 'piped-agent', args: [...REAL, '--git', 'no', '--ai', 'claude'], code: 0, answer: ANSWER },
  // #325: the agent fails on the question only (exit 1), or on the report only (the answer still names the agent)
  { name: 'terminal-question-fails', tty: true, fails: 'question', args: [...REAL, '--git', 'no', '--ai', 'claude'], code: 1 },
  { name: 'piped-question-fails', fails: 'question', args: [...REAL, '--git', 'no', '--ai', 'claude'], code: 1 },
  { name: 'piped-report-fails', fails: 'report', args: [...REAL, '--git', 'no', '--ai', 'claude'], code: 0, answer: ANSWER },
  { name: 'terminal-ai-no', tty: true, args: [...REAL, '--git', 'no', '--ai', 'no'], code: 2 },
  { name: 'piped-ai-no', args: [...REAL, '--git', 'no', '--ai', 'no'], code: 2 },
  { name: 'terminal-none-installed', tty: true, installed: false, args: [...REAL, '--git', 'no'], code: 2 },
  { name: 'piped-none-installed', installed: false, args: [...REAL, '--git', 'no'], code: 2 },
  { name: 'terminal-answers-no', tty: true, steps: [GIT_NO, AI_NO], args: REAL, code: 2 },
  { name: 'terminal-saved-ai-off', tty: true, steps: [SAME], last: { hosts: [], git: false, ai: false, agent: null }, args: ['--no-files'], code: 2 },
  { name: 'terminal-demo', tty: true, args: ['--demo', '--git', 'no', '--ai', 'claude'], code: 0, answer: SAMPLE },
  { name: 'piped-demo', args: ['--demo', '--git', 'no', '--ai', 'claude'], code: 0, answer: SAMPLE },
  { name: 'terminal-demo-ai-no', tty: true, args: ['--demo', '--git', 'no', '--ai', 'no'], code: 0, answer: SAMPLE },
];
// Speaks the Claude CLI's stream format: one headline for the report, another for the question.
const agent = (trace, fails) => `#!${process.execPath}
const fs = require('node:fs'), sent = fs.readFileSync(0, 'utf8'), asked = sent.includes('Question: ${QUESTION}');
fs.appendFileSync(${JSON.stringify(trace)}, asked ? 'question\\n' : 'report\\n');
if (asked) fs.writeFileSync(${JSON.stringify(trace)} + '-rules', process.argv[process.argv.indexOf('--system-prompt') + 1]);
if (${JSON.stringify(fails ?? null)} === (asked ? 'question' : 'report')) { console.error('the stand-in agent fails'); process.exit(3); }
const patches = [{ op: 'add', path: '/root', value: 'v' },
  { op: 'add', path: '/elements/v', value: { type: 'Verdict', props: { text: asked ? '${ANSWER}' : 'the week' }, children: [] } }];
const text = patches.map(p => JSON.stringify(p) + '\\n').join('');
console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }));
`;

async function check({ name, tty, installed = true, steps = [], last, fails, args, code, answer }) {
  const isolated = isolatedEnvironment(), trace = path.join(isolated.tmp, 'agent-calls');
  try {
    if (installed) fs.writeFileSync(path.join(isolated.bin, 'claude'), agent(trace, fails), { mode: 0o755 });
    if (last) { fs.mkdirSync(isolated.env.WORTHIT_HOME, { recursive: true }); fs.writeFileSync(path.join(isolated.env.WORTHIT_HOME, 'settings.json'), JSON.stringify({ last })); }
    const run = [process.execPath, path.join(root, 'bin/worthit.mjs'), ...args, '--ask', QUESTION];
    const [command, ...rest] = tty ? [isolated.python, '-I', driver, JSON.stringify(steps), ...run] : run;
    const child = spawn(command, rest, { cwd: isolated.tmp, env: { ...isolated.env, TERM: 'xterm-256color' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 40000 });
    const out = [];
    child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => out.push(d));
    const exit = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    const text = strip(Buffer.concat(out).toString('utf8')), calls = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n') : [];
    assert.equal(exit, code, `exit code; the last of the output:\n${text.slice(-400)}`);
    assert.equal(text.includes(BAR), false, 'no question bar');
    assert.equal(text.includes(OFF), false, 'no advice to run again with an agent under an answer');
    if (fails === 'question') {
      assert.match(text, /failed: the stand-in agent fails/); assert.deepEqual(calls, ['report', 'question']);
    } else if (code) {
      assert.equal(text.split(NEEDS).length - 1 > 0, true, 'the sentence is shown');
      assert.equal(/Step 1 of/.test(text), false, 'nothing is scanned');
      assert.deepEqual(calls, []);
    } else {
      assert.ok(text.lastIndexOf(answer) > text.lastIndexOf(`› ${QUESTION}`) && text.includes(`› ${QUESTION}`), `the question and its answer are on screen:\n${text.slice(-400)}`);
      assert.equal(text.includes(NEEDS), false);
      assert.deepEqual(calls, answer === ANSWER ? ['report', 'question'] : [], 'the demo never starts an agent');
      if (answer === ANSWER) {
        assert.match(text.slice(text.lastIndexOf(`› ${QUESTION}`)).split('\n')[0], /claude-|opus|sonnet/i, 'the answer names the agent that wrote it');
        const rules = fs.readFileSync(trace + '-rules', 'utf8');      // #326: the question bar knows every share topic
        for (const topic of ['allowance', 'delivery', 'open', 'models', 'value', 'ranking', 'waste']) assert.match(rules, new RegExp(`topic is one of [^.]*\\b${topic} \\(`), topic);
      }
    }
    console.log(`ask-once: ${name} PASS`);
  } finally { isolated.cleanup(); }
}
const results = [];
for (let i = 0; i < cases.length; i += 6) results.push(...await Promise.allSettled(cases.slice(i, i + 6).map(check)));   // six at a time: a slow CI machine
const failures = results.flatMap((r, i) => r.status === 'rejected' ? [`${cases[i].name}: ${r.reason.message}`] : []);
assert.equal(failures.length, 0, '\n' + failures.join('\n'));
