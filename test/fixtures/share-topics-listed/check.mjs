// Issue #311: `worthit --help`, the agent skill and the README name every topic `worthit share` accepts, and no other.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), isolated = isolatedEnvironment();
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const cli = (...args) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: isolated.tmp, env: isolated.env, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`);
  return r.stdout;
};
const found = (text, re, what) => (re.exec(text) || assert.fail(`${what}: no topic list found`))[1];
try {
  // The command's own table of topics. Each one is then run, so this list is what the command really accepts.
  const table = found(read('bin/worthit.mjs'), /const SHARE_TOPICS = \{\n([\s\S]*?)\n\};/, 'bin/worthit.mjs');
  const topics = [...table.matchAll(/^ {2}(\w+): \{ title:/gm)].map(x => x[1]).sort();
  assert.ok(topics.length > 1, 'the table was read');
  for (const topic of topics) assert.equal(JSON.parse(cli('share', topic, '--demo', '--no-files', '--ai', 'no')).topic, topic);

  const skill = read('skills/worthit/SKILL.md');
  const listed = {
    '--help': found(cli('--help'), /worthit share \[([^\]]+)\]/, '--help').split('|').filter(x => !x.startsWith('"')),
    'the skill': [...skill.matchAll(/^worthit share (\w+) +#/gm)].map(x => x[1]),
    'README.md': [...found(read('README.md'), /^Topics: (.*?), or anything in quotes/m, 'README.md').matchAll(/`(\w+)`/g)].map(x => x[1]),
  };
  for (const [where, names] of Object.entries(listed)) assert.deepEqual(names.sort(), topics, `${where} lists the topics the command accepts`);
  assert.doesNotMatch(skill, /\b(?:two|three|four|five|six|seven|eight|nine|ten|\d+) topics\b/, 'the skill gives no count that can go stale');
  console.log('share-topics-listed: PASS');
} finally { isolated.cleanup(); }
