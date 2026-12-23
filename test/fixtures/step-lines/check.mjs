// Issue #309: a finished step whose first line is longer than its box must keep every other line.
// The real CLI runs on the bundled demo in a sized PTY; three widths at once, each with its own home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';

const fixture = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(fixture, '../../..');
const artifacts = process.env.WORTHIT_FIXTURE_ARTIFACTS, BOX = 98;
const strip = s => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const tools = JSON.parse(fs.readFileSync(path.join(root, 'src/demo-data.json'), 'utf8')).tools;

async function check(columns) {
  const isolated = isolatedEnvironment();
  try {
    const child = spawn(isolated.python, ['-I', path.join(root, 'test/fixtures/dashboard-lines/capture-pty.py'), String(columns), path.join(isolated.tmp, 'status.json'),
      process.execPath, path.join(root, 'bin/worthit.mjs'), '--demo', '--git', 'yes', '--ai', 'no'],
    { cwd: isolated.tmp, env: { ...isolated.env, TERM: 'xterm-256color' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 40000 });
    const out = [], err = [];
    child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    const raw = Buffer.concat(out).toString('utf8').replaceAll('\r\n', '\n');
    if (artifacts) { fs.mkdirSync(artifacts, { recursive: true }); fs.writeFileSync(path.join(artifacts, `steps-${columns}.ansi`), raw); }
    assert.equal(code, 0, Buffer.concat(err).toString('utf8') || raw.slice(-500));
    // The last drawing of the steps is the one that stays on screen.
    const lines = strip(raw).split('\n').map(l => l.trimEnd()), at = n => lines.findLastIndex(l => l.startsWith(`✓ Step ${n} of 3`));
    const one = lines.slice(at(1) + 1, at(2)), three = lines.slice(at(3) + 1, at(3) + 4);
    const head = one.findIndex(l => /^\s*Tool\s+Sessions\s+Requests\s+Output\s+Cached in\s+Fresh in\s+API value$/.test(l));
    assert.ok(at(1) >= 0 && at(2) > at(1) && at(3) > at(2), 'the three finished steps are drawn');
    assert.ok(head > 0, 'Step 1 lost its table header:\n' + one.join('\n'));
    const summary = one.slice(0, head).map(l => l.trim()).join(' ');
    assert.ok(summary.length > BOX, `the demo summary must stay longer than the ${BOX}-column box to prove anything: ${summary.length}`);
    assert.match(summary, /files on this machine .* · last \d+ days$/, 'the long first line is wrapped, not cut');
    for (const t of tools) assert.ok(one.slice(head).some(l => l.includes(t.tool)), `Step 1 lost the ${t.tool} row`);
    assert.ok(one.slice(head).some(l => /^\s*Last 7 days\s+[\d,]+\s.*\$[\d,.]+\w*$/.test(l)), 'Step 1 lost its total row');
    assert.ok(three.some(l => l.includes('sources, 14 days')), 'Step 3 lost its second line');
    for (const l of one) assert.ok([...l].length <= Math.min(BOX, columns), `wider than the terminal: ${l}`);
    console.log(`step-lines: ${columns} columns keep the wrapped summary, ${tools.length} tools and the total`);
  } finally { isolated.cleanup(); }
}
const results = await Promise.allSettled([80, BOX, 140].map(check));
const failures = results.flatMap((r, i) => r.status === 'rejected' ? [`${[80, BOX, 140][i]} columns: ${r.reason.message}`] : []);
assert.equal(failures.length, 0, '\n' + failures.join('\n'));
