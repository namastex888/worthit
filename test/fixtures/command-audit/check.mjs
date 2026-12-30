// Issue #95: share, hosts retire/unretire, install-skill and a question leave an audit log. The AI call matters most:
// it leaves the machine, so without a log to name it no agent is asked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { installChromeStub } from '../../support/chrome-stub.mjs';
import { demoData } from '../../../src/demo.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), DAY = '2026-11-14';
const isolated = isolatedEnvironment(), { tmp, bin, env } = isolated, store = env.WORTHIT_HOME;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(root, 'test/support/clock.mjs')}`, PYTHONPATH: path.join(root, 'test/support'),
  WORTHIT_TEST_CHROME: installChromeStub(bin), FIXTURE_CHROME_TRACE: path.join(tmp, 'chrome.jsonl'), FIXTURE_CHROME_MODE: 'exit0' });
const calls = path.join(tmp, 'calls'), called = () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [];
const program = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nconst fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(calls)}, ${JSON.stringify(name)} + '\\n');\n${body}`, { mode: 0o755 });
// The Claude CLI's stream format. For a share it finds the log already naming the call; for the rest it draws one headline.
program('claude', `const sent = fs.readFileSync(0, 'utf8'), log = process.env.FIXTURE_LOG;
if (process.env.FIXTURE_SWAP) { const f = process.env.FIXTURE_SWAP; fs.writeFileSync(f + '.new', 'another file\\n'.repeat(20000)); fs.renameSync(f + '.new', f); }
if (process.env.FIXTURE_CUT) fs.truncateSync(process.env.FIXTURE_CUT, 0);
if (log) fs.writeFileSync(${JSON.stringify(path.join(tmp, 'log-while-asking'))}, fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), fs.appendFileSync(log, 'a run in another terminal\\n');
const text = sent.startsWith('What the person wants to share') ? '{"text":"not usable"}'
  : [{ op: 'add', path: '/root', value: 'v' }, { op: 'add', path: '/elements/v', value: { type: 'Verdict', props: { text: 'the stand-in answers' }, children: [] } }].map(p => JSON.stringify(p) + '\\n').join('');
console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }));`);
program('npx', `process.exit(+process.env.FIXTURE_NPX || 0);`);
const folder = name => { const dir = path.join(tmp, name); fs.mkdirSync(dir); return dir; };
const run = (cwd, args, { status = 0, ...more } = {}) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd, env: { ...env, ...more }, input: '', encoding: 'utf8', timeout: 40000, maxBuffer: 16 << 20 });
  assert.equal(r.status, status, `${args.join(' ')}\n${r.stderr || r.error || r.stdout}`);
  return r;
};
const read = (dir, name) => fs.readFileSync(path.join(dir, `${DAY}-worthit-${name}audit.log`), 'utf8');
const count = (text, re) => (text.match(re) || []).length;
const SENT = /^\S+  sent\s+Their data \(JSON\):$/m, CALL = /^\S+  agent claude -p --model claude-\S+ .*characters sent/m, TOPIC = 'my busiest hours';

try {
  fs.mkdirSync(path.join(store, 'run-keep'), { recursive: true });
  const last = demoData(); fs.writeFileSync(path.join(store, 'last.json'), JSON.stringify(last));

  // 1. A topic in the person's own words: the agent, what it was sent, the card and the files are listed.
  const shared = folder('shared'), file = path.join(shared, `${DAY}-worthit-share-audit.log`);
  fs.writeFileSync(path.join(shared, `${DAY}-worthit-audit.log`), 'the scan of this morning');
  const custom = run(shared, ['share', TOPIC, '--ai', 'claude'], { FIXTURE_LOG: file });
  assert.ok(custom.stderr.includes(`audit log: ${file}`), 'the command names its log');
  assert.equal(JSON.parse(custom.stdout).audit_log, undefined, 'the JSON contract is unchanged');
  let log = read(shared, 'share-');
  assert.match(log, /^worthit \S+ audit log · /);
  for (const line of [CALL, SENT, /  agent claude finished: /, /  sent\s+What the person wants to share: my busiest hours$/m, /  run\s+headless Chrome screenshot of the allowance card/, /  write\s+.*-worthit-share-allowance\.png$/m, /  write\s+.*-worthit-share-audit\.log$/m]) assert.match(log, line);
  assert.match(log, /  sent\s+\{".* … \(\d+ characters\)$/m, 'the data itself is shown; a long line is cut and says how long it was');
  const during = fs.readFileSync(path.join(tmp, 'log-while-asking'), 'utf8');
  for (const line of [CALL, SENT]) assert.match(during, line, 'the log holds the call before the agent starts: ctrl+c cannot lose it');
  assert.match(log, /^a run in another terminal\n\nworthit \S+ audit log · the run of 2026-11-14T\S+ goes on\n\S+  agent claude finished: /m, 'two runs at once: neither loses a line');

  // 2. A second share the same day goes below the first; a built-in topic asks nobody. The scan's own log is untouched.
  run(shared, ['share', 'waste', '--ai', 'claude']);
  log = read(shared, 'share-');
  assert.equal(count(log, /^worthit \S+ audit log · 2026/gm), 2, 'one part per run');
  assert.equal(count(log, new RegExp(CALL, 'gm')), 1, 'the first run is still there and the second asked no agent');
  assert.match(log.split(/^worthit \S+ audit log · 2026/m)[2], /  run\s+headless Chrome screenshot of the waste card/);
  assert.equal(read(shared, ''), 'the scan of this morning');
  assert.deepEqual(called(), ['claude']);

  // 3. No place for the log: nothing is sent, and the answer says why. --no-files asks for no log.
  const blocked = folder('blocked'); fs.mkdirSync(path.join(blocked, `${DAY}-worthit-share-audit.log`));
  const refused = run(blocked, ['share', TOPIC, '--ai', 'claude']);
  assert.match(JSON.parse(refused.stdout).warnings.join('\n'), /could not write audit log .*this was not sent to claude/);
  assert.match(refused.stderr, /could not write audit log/);
  assert.deepEqual(called(), ['claude'], 'no agent was asked');
  const bare = folder('bare');
  for (const args of [['share', TOPIC, '--ai', 'claude', '--no-files'], ['share', 'waste', '--demo'], ['share', TOPIC, '--demo', '--ai', 'claude']]) assert.equal(run(bare, args).stderr, '');
  assert.deepEqual(fs.readdirSync(bare), []);
  assert.deepEqual(called(), ['claude', 'claude'], '--no-files asks the agent, the sample never does');

  // 4. hosts: a change is listed, a look is not.
  const hosts = folder('hosts'), scan = { host: 'box', since: '2026-11-01', generated_at: '2026-11-14T00:00:00Z', buckets: [] };
  fs.writeFileSync(path.join(store, 'run-keep/box-b.json'), JSON.stringify(scan));
  run(hosts, ['hosts']); run(hosts, ['hosts', 'retire', 'unknown-box'], { status: 2 });
  assert.deepEqual(fs.readdirSync(hosts), [], 'nothing changed, nothing to list');
  assert.match(run(hosts, ['hosts', 'retire', 'box-b']).stderr, /worthit hosts: audit log: /);
  assert.deepEqual(JSON.parse(run(hosts, ['hosts', 'unretire', 'box-b']).stdout), { machine: 'box-b', status: 'selected' });
  log = read(hosts, 'hosts-');
  for (const line of [/run-keep\/retired\/box-b\.json  \(moved from run-keep\/box-b\.json\)/, /hosts\.json  \(box-b retired\)/, /run-keep\/box-b\.json  \(moved back from run-keep\/retired\/box-b\.json\)/, /hosts\.json  \(box-b selected again\)/]) assert.match(log, line);
  const quiet = folder('quiet');
  run(quiet, ['hosts', 'retire', 'box-b', '--no-files']); assert.deepEqual(fs.readdirSync(quiet), []);

  // 5. install-skill: the command and how it ended, and its exit code as before.
  const skill = folder('skill');
  run(skill, ['install-skill'], { FIXTURE_NPX: '3', status: 3 });
  log = read(skill, 'install-skill-');
  assert.match(log, /  run\s+npx -y skills add namastex888\/worthit /); assert.match(log, /  note\s+npx ended with exit 3/);

  // 6. A question after the dashboard: its agent call is in the dashboard's log too.
  const asked = folder('asked');
  run(asked, ['--hosts', 'none', '--git', 'no', '--ai', 'claude', '--ask', 'which plan gave more']);
  log = read(asked, '');
  assert.equal(count(log, new RegExp(CALL, 'gm')), 2, 'the report and the question');
  assert.match(log, /  sent\s+Question: which plan gave more$/m); assert.equal(count(log, /  agent claude finished: /g), 2);

  // The log cannot be added to any more when the question comes: the question is not sent, and the run says so.
  const full = `import fs from 'node:fs';const open=fs.openSync;fs.openSync=(f,...a)=>{if(/audit\\.log$/.test(f)&&typeof a[0]==='number'&&(a[0]&fs.constants.O_APPEND))throw new Error('ENOSPC');return open(f,...a)};`;
  const stuck = folder('stuck'), asks = called().length;
  const no = run(stuck, ['--hosts', 'none', '--git', 'no', '--ai', 'claude', '--fresh', '--ask', 'which plan gave more'], { status: 1, NODE_OPTIONS: `${env.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(full)}` });
  assert.equal(called().length, asks + 1, 'the report only'); assert.match(no.stdout.replace(/\s+/g, ' '), /could not write audit log/);

  // A link in the log's place is no log: the file it points to stays as it is, and nobody is asked.
  const linked = folder('linked'), target = path.join(tmp, 'saved.json'); fs.writeFileSync(target, '{"mine":1}');
  fs.writeFileSync(path.join(store, 'last.json'), JSON.stringify(last));      // the dashboards above saved a run of their own
  let before = called().length;
  for (const [to, link] of [[target, 'symlinkSync'], ['/dev/null', 'symlinkSync'], [target, 'linkSync']]) { const log = path.join(linked, `${DAY}-worthit-share-audit.log`); fs.rmSync(log, { force: true }); fs[link](to, log);
    assert.match(JSON.parse(run(linked, ['share', TOPIC, '--ai', 'claude']).stdout).warnings.join('\n'), /could not write audit log .*this was not sent to claude/, to); }
  assert.equal(fs.readFileSync(target, 'utf8'), '{"mine":1}'); assert.equal(called().length, before, 'no agent was asked');

  // The dashboard's log alone, or another of its files, cannot be written: no question without a log, and with one it is logged.
  const ASKED = ['--hosts', 'none', '--git', 'no', '--ai', 'claude', '--fresh', '--ask', 'which plan gave more'];
  const noLog = folder('no-log'); fs.mkdirSync(path.join(noLog, `${DAY}-worthit-audit.log`)); before = called().length;
  assert.match(run(noLog, ASKED, { status: 1 }).stdout.replace(/\s+/g, ' '), /could not write audit log/); assert.equal(called().length, before + 1, 'the report only');
  const noMd = folder('no-md'); fs.mkdirSync(path.join(noMd, `${DAY}-worthit.md`)); run(noMd, ASKED);
  assert.match(read(noMd, ''), /  sent\s+Question: which plan gave more$/m); assert.equal(called().length, before + 3);

  // A folder that takes no new file, but whose saved .md can still be written: one file went out, so the missing log counts.
  if (process.getuid?.()) { const half = folder('half'); fs.writeFileSync(path.join(half, `${DAY}-worthit.md`), ''); fs.chmodSync(half, 0o555); before = called().length;
    try { assert.match(run(half, ASKED, { status: 1 }).stdout.replace(/\s+/g, ' '), /could not write audit log/); } finally { fs.chmodSync(half, 0o755); } assert.equal(called().length, before + 1, 'the report only'); }
  // The other way round: no new file, but today's log is there and can be added to, so the question is in it.
  if (process.getuid?.()) { const old = folder('old-log'); fs.writeFileSync(path.join(old, `${DAY}-worthit-audit.log`), 'this morning\n'); fs.chmodSync(old, 0o555);
    try { run(old, ASKED); } finally { fs.chmodSync(old, 0o755); } assert.match(read(old, ''), /^this morning\n[^]*  sent\s+Question: which plan gave more$/m); }
  // Emptied while the agent worked: the log holds the whole run again.
  fs.writeFileSync(path.join(store, 'last.json'), JSON.stringify(last)); const cut = folder('cut');
  run(cut, ['share', TOPIC, '--ai', 'claude'], { FIXTURE_CUT: path.join(cut, `${DAY}-worthit-share-audit.log`) });
  for (const line of [CALL, SENT, /  agent claude finished: /]) assert.match(read(cut, 'share-'), line);
  // Replaced by another, longer file: the same.
  const swapped = folder('swapped'); run(swapped, ['share', TOPIC, '--ai', 'claude'], { FIXTURE_SWAP: path.join(swapped, `${DAY}-worthit-share-audit.log`) });
  for (const line of [CALL, SENT, /  agent claude finished: /, /^another file/]) assert.match(read(swapped, 'share-'), line);

  // No plan to fall back to: the command fails as before, and still names its log or says that there is none.
  fs.writeFileSync(path.join(store, 'last.json'), JSON.stringify({ ...last, plans: [] }));
  for (const [name, says] of [['no-plan', /audit log: .*share-audit\.log/], ['no-plan-no-log', /could not write audit log/]]) { const dir = folder(name); if (name === 'no-plan-no-log') fs.mkdirSync(path.join(dir, `${DAY}-worthit-share-audit.log`));
    const r = run(dir, ['share', TOPIC, '--ai', 'claude'], { status: 1 }); assert.match(r.stderr, says); assert.match(r.stderr, name === 'no-plan' ? /^worthit share: no allowance data/m : /this was not sent to claude .*; no allowance data/); assert.equal(r.stdout, ''); }
  assert.match(read(path.join(tmp, 'no-plan'), 'share-'), /  agent claude finished: /);
  fs.writeFileSync(path.join(store, 'last.json'), JSON.stringify(last));

  // In a terminal: X is in the log before the browser starts, and a browser that does not start is no success.
  const driver = path.join(root, 'test/fixtures/demo-exit/drive-pty.py'), opened = path.join(tmp, 'log-while-opening');
  const terminal = (cwd, steps, args, more) => { const r = spawnSync(isolated.python, ['-I', driver, JSON.stringify(steps), process.execPath, path.join(root, 'bin/worthit.mjs'), ...args], { cwd, env: { ...env, TERM: 'xterm-256color', ...more }, encoding: 'utf8', timeout: 40000 }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ''); };
  for (const code of [0, 1]) { const dir = folder('x' + code), log = path.join(dir, `${DAY}-worthit-share-audit.log`);
    for (const name of ['open', 'xdg-open']) program(name, `fs.copyFileSync(${JSON.stringify(log)}, ${JSON.stringify(opened)}); process.exit(${code});`);
    const out = terminal(dir, [], ['share', 'waste', '--open', '--ai', 'no']);
    assert.match(fs.readFileSync(opened, 'utf8'), /  run\s+opens X with the post text filled in/); assert.match(out, code ? /X did not open: use the link above/ : / opened\. /);
    assert.equal(/  note\s+X did not open: exit 1$/m.test(fs.readFileSync(log, 'utf8')), !!code); }

  // No line in the log, no browser: the link is still there to open by hand.
  const shut = folder('x-no-log'), started = path.join(tmp, 'browser-started'); fs.mkdirSync(path.join(shut, `${DAY}-worthit-share-audit.log`));
  for (const name of ['open', 'xdg-open']) program(name, `fs.writeFileSync(${JSON.stringify(started)}, '');`);
  const closed = terminal(shut, [], ['share', 'waste', '--open', '--ai', 'no']);
  assert.match(closed, /could not write audit log/); assert.match(closed, /X did not open: use the link above/); assert.ok(!fs.existsSync(started), 'no browser without a log line');
  terminal(shut, [], ['share', 'waste', '--open', '--ai', 'no', '--no-files']); assert.ok(fs.existsSync(started), 'asked for without files, X opens');

  // A question that was refused is not sent along with the next one.
  program('claude', `const sent = fs.readFileSync(0, 'utf8'); fs.appendFileSync(${JSON.stringify(path.join(tmp, 'everything-sent'))}, sent);
console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: [{ op: 'add', path: '/root', value: 'v' }, { op: 'add', path: '/elements/v', value: { type: 'Verdict', props: { text: 'the stand-in answers' }, children: [] } }].map(p => JSON.stringify(p) + '\\n').join('') } } }));`);
  const flaky = `import fs from 'node:fs';const open=fs.openSync;let n=0;fs.openSync=(f,...a)=>{if(/audit\\.log$/.test(f)&&typeof a[0]==='number'&&(a[0]&fs.constants.O_APPEND)&&++n<=2)throw new Error('ENOSPC');return open(f,...a)};`;
  const twice = folder('twice'), BAR = 'Would you like to know anything else', KEYS = [[BAR, 0.3, 'first-private'], ['first-private', 0.2, '\r'], ['could not write audit log', 0.8, 'second-only'], ['second-only', 0.2, '\r'], ['drawing', 1.5, '\x03']];
  terminal(twice, KEYS, ['--hosts', 'none', '--git', 'no', '--ai', 'claude', '--fresh'], { NODE_OPTIONS: `${env.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(flaky)}` });
  const everything = fs.readFileSync(path.join(tmp, 'everything-sent'), 'utf8'); assert.match(everything, /Question: second-only/); assert.doesNotMatch(everything, /first-private/, 'the refused question never left');

  assert.deepEqual(fs.readdirSync(tmp).filter(x => x.startsWith('worthit-')), [], 'no working folder of an agent is left behind');
  console.log('command-audit: PASS');
} finally { isolated.cleanup(); }
