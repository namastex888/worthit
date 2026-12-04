// #188 regression: every PASS and FAIL line of the fixture runner carries a wall time, including
// a missing required folder, a missing or empty check.mjs and a setup exception, while the
// failure count and the exit code are unchanged. The runner runs on a synthetic fixture tree.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const isolated = isolatedEnvironment(), { tmp, env } = isolated;

// The runner finds its fixtures from its own location, so it is copied into a synthetic tree.
const tree = path.join(tmp, 'tree');
fs.mkdirSync(path.join(tree, 'test/support'), { recursive: true });
fs.copyFileSync(path.join(root, 'test/run-fixtures.mjs'), path.join(tree, 'test/run-fixtures.mjs'));
fs.copyFileSync(path.join(root, 'test/support/environment.mjs'), path.join(tree, 'test/support/environment.mjs'));
const fixture = (name, body) => {
  fs.mkdirSync(path.join(tree, 'test/fixtures', name), { recursive: true });
  if (body !== undefined) fs.writeFileSync(path.join(tree, 'test/fixtures', name, 'check.mjs'), body);
};
fixture('a-pass', 'process.exitCode = 0;\n');
fixture('b-exit-one', 'process.exitCode = 1;\n');
fixture('c-no-check');
fixture('d-blank', '  \n\t\n');
fixture('constructor', 'process.exitCode = 0;\n'); // an Object.prototype name gets the default budget

const line = /^fixture (\S+): (PASS|FAIL) \((.*)\)$/;
const timed = /(^|, after )\d+\.\ds$/;
const run = (label, extraEnv) => {
  const r = spawnSync(process.execPath, [path.join(tree, 'test/run-fixtures.mjs')], {
    cwd: tree, env: { ...env, ...extraEnv }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 60000,
  });
  const out = `${r.stdout}\n${r.stderr}`;
  try {
    const results = out.split('\n').map(l => l.match(line)).filter(Boolean);
    assert.ok(results.length, `${label}: no PASS or FAIL lines`);
    for (const [text, , , detail] of results) assert.match(detail, timed, `${label}: no duration on "${text}"`);
    const fails = results.filter(m => m[2] === 'FAIL');
    const summary = out.match(/^fixtures: (\d+) run, (\d+) failed$/m);
    assert.ok(summary, `${label}: no summary line`);
    assert.equal(Number(summary[2]), fails.length, `${label}: failed count differs from FAIL lines`);
    assert.equal(r.status, 1, `${label}: exit ${r.status}`);
    return { results, ran: Number(summary[1]) };
  } catch (error) {
    process.stderr.write(`--- nested runner output (${label}) ---\n${out}\n`);
    throw error;
  }
};
const reason = (results, name) => results.find(m => m[1] === name)?.[3];

try {
  // Validation paths: required folders are absent from the synthetic tree.
  const plain = run('validation');
  assert.match(reason(plain.results, 'a-pass'), /^\d+\.\ds$/);
  assert.match(reason(plain.results, 'b-exit-one'), /^exit 1, signal none, after \d+\.\ds$/);
  assert.match(reason(plain.results, 'c-no-check'), /^missing check\.mjs, after \d+\.\ds$/);
  assert.match(reason(plain.results, 'd-blank'), /^empty check\.mjs, after \d+\.\ds$/);
  assert.match(reason(plain.results, 'constructor'), /^\d+\.\ds$/);
  assert.match(reason(plain.results, 'runner-durations'), /^missing fixture folder, after \d+\.\ds$/);
  assert.equal(plain.ran, 3);

  // Setup exception: with no python3 on PATH the real environment helper throws.
  const empty = path.join(tmp, 'empty-bin');
  fs.mkdirSync(empty);
  const setup = run('setup', { PATH: empty });
  assert.match(reason(setup.results, 'a-pass'), /^Python 3 is required for fixtures, after \d+\.\ds$/);
  assert.match(reason(setup.results, 'c-no-check'), /^missing check\.mjs, after \d+\.\ds$/);
  assert.equal(setup.ran, 0);
  console.log('runner-durations: ok');
} finally { isolated.cleanup(); }
