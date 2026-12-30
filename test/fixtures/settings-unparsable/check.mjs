import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const cli = path.join(root, 'bin/worthit.mjs');
const { tmp, bin, env, cleanup } = isolatedEnvironment();
const store = env.WORTHIT_HOME, file = path.join(store, 'settings.json');
const worthit = (args, extra = {}) => spawnSync(process.execPath, [cli, ...args], { cwd: tmp, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000 });
// install-skill names its own audit log first (#95); what follows is what this fixture is about.
const installSkill = () => {
  const r = worthit(['install-skill']), [audited, ...rest] = r.stderr.split('\n');
  assert.match(audited, /^worthit install-skill: audit log: .*-worthit-install-skill-audit\.log$/);
  return { ...r, stderr: rest.join('\n') };
};
// A hand edit with a trailing comma, holding a known key that a save must not drop.
const broken = Buffer.from('{"projects": {"first_pass_exclude": ["example.com/sample/marker-repo"]},}\n');
// The lines name the file without any directory: the store path holds the home folder or a custom private path.
const named = 'settings.json in your worthit store (WORTHIT_HOME)';
const savedLine = `worthit: ${named} could not be parsed; settings were not saved. Repair or remove it.\n`;
const ignoredLine = `worthit: ${named} could not be parsed; it was ignored.\n`;
const noDirectory = line => { assert.ok(!line.includes(tmp) && !line.includes(path.sep), 'no directory in the line'); assert.equal(line.split('\n').length, 2, 'one line'); };

try {
  // install-skill saves `skill: installed` once the skills CLI succeeds; a stub npx stands in for it.
  fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.mkdirSync(store);
  // The demo dashboard on this store with no settings.json: the output case 2 must match.
  const demo = ['--demo', '--git', 'no', '--ai', 'no'], clock = { NODE_OPTIONS: `--import=${path.join(root, 'test/support/clock.mjs')}` };
  // Spinner frames, their detail lines and durations are timed animation; each other line is compared once, in order.
  const final = s => [...new Set(s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split('\n')
    .filter(l => !/^\s*[\u2800-\u28ff]|\u23bf/.test(l)).map(l => l.replace(/\d+(\.\d+)?s\b/g, 's')))].join('\n');
  const plain = worthit(demo, clock);
  assert.equal(plain.status, 0, plain.stderr);

  // 1. An unparsable file: the save leaves its bytes alone and says so in one line.
  fs.writeFileSync(file, broken);
  const kept = installSkill();
  assert.equal(kept.status, 0, kept.stderr);
  assert.deepEqual(fs.readFileSync(file), broken, 'the unparsable settings.json keeps its bytes');
  assert.equal(kept.stderr, savedLine);
  noDirectory(kept.stderr);
  assert.ok(!kept.stderr.includes('marker-repo') && !kept.stderr.includes('first_pass_exclude'), 'no file contents on stderr');
  assert.deepEqual(fs.readdirSync(store), ['settings.json']);

  // 2. The demo dashboard never reads the store's settings: no warning, and the same output as without the file.
  const shown = worthit(demo, clock);
  assert.equal(shown.status, 0, shown.stderr);
  assert.ok(!shown.stderr.includes('settings.json'), 'no settings warning in demo mode');
  assert.equal(shown.stderr, plain.stderr);
  assert.ok(final(plain.stdout).includes('EVENTS THIS WEEK') && final(plain.stdout).includes('✓ SUMMARY'), 'the finished demo dashboard');
  assert.equal(final(shown.stdout), final(plain.stdout), 'the same demo output');
  assert.deepEqual(fs.readFileSync(file), broken, 'demo never writes settings');

  // 3. A read of the same file keeps the defaults and says once that the file was ignored.
  fs.writeFileSync(path.join(store, 'last.json'), fs.readFileSync(new URL('../share-delivery-fallback/saved.json', import.meta.url)));
  const read = worthit(['share', 'allowance', '--ai', 'no', '--no-files']);
  assert.equal(read.status, 0, read.stderr);
  assert.equal(JSON.parse(read.stdout).topic, 'allowance');
  assert.equal(read.stderr, ignoredLine);
  noDirectory(read.stderr);
  assert.deepEqual(fs.readFileSync(file), broken, 'a read never writes');

  // 4. A missing file is created by the save, as before.
  fs.rmSync(store, { recursive: true });
  const created = installSkill();
  assert.equal(created.status, 0, created.stderr);
  assert.equal(created.stderr, '');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).skill, 'installed');

  // 5. A parsable file keeps its keys and gains the saved one.
  fs.writeFileSync(file, '{"projects": {"first_pass_exclude": []}}');
  const merged = installSkill();
  assert.equal(merged.status, 0, merged.stderr);
  assert.equal(merged.stderr, '');
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(after.projects, { first_pass_exclude: [] });
  assert.equal(after.skill, 'installed');
  const scan = () => worthit(['--json', '--git', 'no', '--hosts', 'none', '--no-files'], clock);
  await test('a malformed projects value stays out of the scan error', () => {
    fs.writeFileSync(file, '{"projects": PRIVATE_MARKER}');
    const result = scan();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr.trim(), `worthit: ${named} could not be parsed.`);
  });

  fs.unlinkSync(file);
  const baseline = scan();
  assert.equal(baseline.status, 0, baseline.stderr);
  const defaultProjects = JSON.parse(baseline.stdout).projects;
  for (const input of ['null', '[]', '"x"', '42', 'true']) {
    await test(`non-object settings (${input}) use defaults and survive a save`, () => {
      const bytes = Buffer.from(input + '\n');
      fs.writeFileSync(file, bytes);
      fs.copyFileSync(new URL('../share-delivery-fallback/saved.json', import.meta.url), path.join(store, 'last.json'));
      const shared = worthit(['share', 'allowance', '--ai', 'no', '--no-files']);
      const scanned = scan();
      const saved = installSkill();
      assert.equal(saved.status, 0, saved.stderr);
      assert.deepEqual(fs.readFileSync(file), bytes);
      assert.equal(saved.stderr, savedLine);
      assert.equal(shared.status, 0, shared.stderr);
      assert.equal(shared.stdout, read.stdout);
      assert.equal(shared.stderr, ignoredLine);
      assert.equal(scanned.status, 0, scanned.stderr);
      assert.equal(scanned.stderr, ignoredLine);
      assert.deepEqual(JSON.parse(scanned.stdout).projects, defaultProjects);
    });
  }
} finally {
  cleanup();
}
