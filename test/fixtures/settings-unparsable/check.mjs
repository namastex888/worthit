import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const cli = path.join(root, 'bin/worthit.mjs');
const { tmp, bin, env, cleanup } = isolatedEnvironment();
const store = env.WORTHIT_HOME, file = path.join(store, 'settings.json');
const worthit = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 30000 });
// A hand edit with a trailing comma, holding a known key that a save must not drop.
const broken = Buffer.from('{"projects": {"first_pass_exclude": ["example.com/sample/marker-repo"]},}\n');
const savedLine = `worthit: ${file} could not be parsed; settings were not saved. Repair or remove it.\n`;
const ignoredLine = `worthit: ${file} could not be parsed; it was ignored.\n`;

try {
  // install-skill saves `skill: installed` once the skills CLI succeeds; a stub npx stands in for it.
  fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.mkdirSync(store);

  // 1. An unparsable file: the save leaves its bytes alone and says so in one line.
  fs.writeFileSync(file, broken);
  const kept = worthit('install-skill');
  assert.equal(kept.status, 0, kept.stderr);
  assert.deepEqual(fs.readFileSync(file), broken, 'the unparsable settings.json keeps its bytes');
  assert.equal(kept.stderr, savedLine);
  assert.ok(!kept.stderr.includes('marker-repo') && !kept.stderr.includes('first_pass_exclude'), 'no file contents on stderr');
  assert.deepEqual(fs.readdirSync(store), ['settings.json']);

  // 2. A read of the same file keeps the defaults and says once that the file was ignored.
  fs.writeFileSync(path.join(store, 'last.json'), fs.readFileSync(new URL('../share-delivery-fallback/saved.json', import.meta.url)));
  const read = worthit('share', 'allowance', '--ai', 'no', '--no-files');
  assert.equal(read.status, 0, read.stderr);
  assert.equal(JSON.parse(read.stdout).topic, 'allowance');
  assert.equal(read.stderr, ignoredLine);
  assert.deepEqual(fs.readFileSync(file), broken, 'a read never writes');

  // 3. A missing file is created by the save, as before.
  fs.rmSync(store, { recursive: true });
  const created = worthit('install-skill');
  assert.equal(created.status, 0, created.stderr);
  assert.equal(created.stderr, '');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).skill, 'installed');

  // 4. A parsable file keeps its keys and gains the saved one.
  fs.writeFileSync(file, '{"projects": {"first_pass_exclude": []}}');
  const merged = worthit('install-skill');
  assert.equal(merged.status, 0, merged.stderr);
  assert.equal(merged.stderr, '');
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(after.projects, { first_pass_exclude: [] });
  assert.equal(after.skill, 'installed');
  console.log('settings-unparsable: PASS');
} finally {
  cleanup();
}
