// Issue #269: two Google accounts on one machine. Antigravity usage and caps are credited to the account whose
// login evidence binds them: the login lines of the same log file (one process) whose conversation, cascade or
// trajectory ids name the transcript's conversation, or the root's only account when the root's logs name one.
// A step that no evidence binds stays unknown. Logins are interleaved across two roots as in the issue.
// All accounts, ids and numbers are synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const isolated = isolatedEnvironment(), { tmp, home, python, env } = isolated;
Object.assign(env, { PYTHONPATH: path.join(root, 'test/support') });

const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const jsonl = (f, rows) => write(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const sum = (rows, k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
let failures = 0;
const test = (name, fn) => { try { fn(); console.log('case ' + name + ': PASS'); } catch (e) { failures++; console.error('case ' + name + ': FAIL: ' + e.message.split('\n')[0]); } };
const run = (args, extra = {}) => {
  const r = spawnSync(python, args, { cwd: tmp, env: { ...env, ...extra }, encoding: 'utf8', maxBuffer: 16 << 20 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
// The extractor's account tag (salted short hash), computed with the fixture salt.
const tag = email => run(['-c', 'import hashlib,sys; print("acct-" + hashlib.blake2b(("synthetic-fixtures|" + sys.argv[1]).encode(), digest_size=5).hexdigest())', email]).trim();
const A = tag('dev-a@example.test'), B = tag('dev-b@example.test');

const cli = path.join(home, '.gemini/antigravity-cli'), app = path.join(home, '.gemini/antigravity');
const C1 = 'a1a1a1a1-0000-4000-8000-000000000001';   // CLI, process 1 (account A)
const C3 = 'b3b3b3b3-0000-4000-8000-000000000003';   // CLI, process 2 (account B)
const C4 = 'c4c4c4c4-0000-4000-8000-000000000004';   // CLI, no log carries its id: the CLI root has two accounts
const C2 = 'b2b2b2b2-0000-4000-8000-000000000002';   // app (account B)
const C5 = 'c5c5c5c5-0000-4000-8000-000000000005';   // app, no log carries its id: the app root has one account
const C6 = 'd6d6d6d6-0000-4000-8000-000000000006';   // CLI, named by both CLI processes, which disagree on the account
const step = (hm, output) => ({ created_at: `2026-11-13T${hm}:00Z`, model: 'gemini-4-carbon', input_tokens: 100, output_tokens: output });
const transcript = (base, sid, rows) => jsonl(path.join(base, 'brain', sid, '.system_generated/logs/transcript.jsonl'), rows);
const cap = hm => `E1113 ${hm}:00.000000 1 agent.go:1] agent executor error: RESOURCE_EXHAUSTED: quota exhausted. Resets in 100h0m0s`;
const lines = rows => rows.join('\n') + '\n';

// A logs in on the CLI at 10:00, B in the app at 10:05, B in a second CLI process at 10:20, A again on the CLI at 11:00.
write(path.join(cli, 'log/cli-1.log'), lines([
  'I1113 10:00:00.000000 1 auth.go:1] applyAuthResult: email=dev-a@example.test, ok',
  `I1113 10:01:00.000000 1 agent.go:1] start conversation_id=${C1}`,
  cap('10:40'),
  `I1113 10:45:00.000000 1 agent.go:1] open conversation_id=${C6}`,
  'I1113 11:00:00.000000 1 auth.go:1] applyAuthResult: email=dev-a@example.test',
  `I1113 12:00:00.000000 1 agent.go:1] step conversation_id=${C1}`,
]));
write(path.join(cli, 'log/cli-2.log'), lines([
  'I1113 10:20:00.000000 2 auth.go:1] applyAuthResult: email=dev-b@example.test',
  `I1113 10:21:00.000000 2 agent.go:1] start trajectoryId=${C3}`,
  `I1113 10:46:00.000000 2 agent.go:1] open trajectoryId=${C6}`,
  cap('11:10'),
  `I1113 12:00:00.000000 2 agent.go:1] step trajectoryId=${C3}`,
]));
write(path.join(app, 'log/app.log'), lines([
  'I1113 10:05:00.000000 3 auth.go:1] applyAuthResult: email=dev-b@example.test',
  `I1113 10:06:00.000000 3 agent.go:1] start cascade_id: "${C2}"`,
  cap('10:50'),
  `I1113 12:00:00.000000 3 agent.go:1] step cascade_id: "${C2}"`,
]));
// C1 at 12:30 is after cli-1.log's last stamped line (12:00): no file spans it, and the CLI root has two accounts.
transcript(cli, C1, [step('10:06', 1000), step('10:30', 2000), step('11:30', 4000), step('12:30', 8000)]);
transcript(cli, C3, [step('10:25', 10000), step('11:30', 20000)]);
transcript(cli, C4, [step('10:30', 300)]);
transcript(cli, C6, [step('11:30', 600)]);
transcript(app, C2, [step('10:06', 100000), step('11:30', 200000)]);
transcript(app, C5, [step('10:30', 50)]);
writeAgySummaries(cli, []);
writeAgySummaries(app, []);

try {
  const raw = run([path.join(root, 'core/extract_usage.py'), '21']);
  const s = JSON.parse(raw);
  const rows = s.buckets.filter(b => b.provider === 'antigravity');
  const caps = s.events.filter(e => e.provider === 'antigravity' && e.kind === 'cap');

  test('scan reads every step', () => {
    assert.deepEqual(s.errors, []);
    assert.equal(sum(rows, 'output'), 1000 + 2000 + 4000 + 8000 + 10000 + 20000 + 300 + 600 + 100000 + 200000 + 50);
  });
  test('account A gets only its own steps', () => {
    const a = rows.filter(b => b.login === A);
    assert.equal(sum(a, 'output'), 7000, 'conversation C1 at 10:06, 10:30 and 11:30, whatever logged in last elsewhere');
    assert.deepEqual([...new Set(a.map(b => b.session))], [C1]);
  });
  test('account B gets only its own steps', () => {
    const b = rows.filter(r => r.login === B);
    assert.equal(sum(b, 'output'), 10000 + 20000 + 100000 + 200000 + 50, 'C3 and C2 at 11:30 stay B after A logs in again');
    assert.deepEqual([...new Set(b.map(r => r.session))].sort(), [C2, C3, C5].sort());
  });
  test('a step no evidence binds stays unknown', () => {
    const u = rows.filter(r => r.login === 'unknown').map(r => [r.session, r.hour, r.output]).sort();
    assert.deepEqual(u, [
      [C1, '2026-11-13T12', 8000],   // outside the span of the only file that names C1
      [C4, '2026-11-13T10', 300],    // no log names C4 and the CLI root has two accounts
      [C6, '2026-11-13T11', 600],    // the two files that name C6 disagree
    ].sort());
  });
  test('each cap goes to the account of its own log file', () => {
    const by = Object.fromEntries(caps.map(e => [e.file, [e.ts, e.account, e.session]]));
    assert.deepEqual(by, {
      'cli-1.log': ['2026-11-13T10:40:00', A, C1],
      'cli-2.log': ['2026-11-13T11:10:00', B, C3],
      'app.log': ['2026-11-13T10:50:00', B, C2],
    });
  });
  test('the Google window pools each account with its own usage', () => {
    const dir = path.join(tmp, 'run'), out = path.join(tmp, 'out');
    write(path.join(dir, 'local.json'), raw);
    run([path.join(root, 'core/weekly.py'), dir], { WORTHIT_OUT: out });
    const report = JSON.parse(fs.readFileSync(path.join(out, 'weeks/2026-11-14/report.json'), 'utf8'));
    assert.equal(report.google_unbound_caps, 0);
    assert.equal(report.this_week.google_note, undefined);
    const weeks = Object.fromEntries(report.google_weeks.map(g => [g.account, [g.cap_events, g.measured.output_tokens]]));
    // Rows up to the first cap's hour (10): A has C1 10:06 and 10:30; B has C3 10:25, C2 10:06 and C5 10:30.
    assert.deepEqual(weeks, { [A]: [1, 3000], [B]: [2, 110050] });
  });

  // A second machine: one CLI root with both accounts, switches within one second, and malformed stamps.
  const home2 = path.join(tmp, 'home2'), cli2 = path.join(home2, '.gemini/antigravity-cli');
  const D1 = 'e1e1e1e1-0000-4000-8000-000000000011';   // switch ordered by subseconds: A at .100, B at .900
  const D2 = 'e2e2e2e2-0000-4000-8000-000000000012';   // cap between B at .100 and A at .900
  const D3 = 'e3e3e3e3-0000-4000-8000-000000000013';   // A and B log in at the same instant
  const D4 = 'e4e4e4e4-0000-4000-8000-000000000014';   // A and B log in within one second, no subsecond part
  const D5 = 'e5e5e5e5-0000-4000-8000-000000000015';   // named by an A file and a B file; the B file ends on bad stamps
  const D6 = 'e6e6e6e6-0000-4000-8000-000000000016';   // A file whose last line says hour 27
  const D7 = 'e7e7e7e7-0000-4000-8000-000000000017';   // a whole-second step inside a switch at .100 and .900
  const auth = (hms, who) => `I1113 ${hms} 9 auth.go:1] applyAuthResult: email=dev-${who}@example.test`;
  const names = (hms, cid) => `I1113 ${hms} 9 agent.go:1] step conversation_id=${cid}`;
  write(path.join(cli2, 'log/switch-step.log'), lines([
    names('09:59:00.000000', D1), auth('10:00:00.100000', 'a'), auth('10:00:00.900000', 'b'), names('10:30:00.000000', D1)]));
  write(path.join(cli2, 'log/switch-cap.log'), lines([
    names('09:59:00.000000', D2), auth('10:00:00.100000', 'b'), auth('10:00:00.900000', 'a'),
    'E1113 10:00:00.500000 9 agent.go:1] agent executor error: RESOURCE_EXHAUSTED: quota exhausted. Resets in 100h0m0s',
    names('10:30:00.000000', D2)]));
  write(path.join(cli2, 'log/tie.log'), lines([
    names('09:59:00.000000', D3), auth('10:00:00.500000', 'a'), auth('10:00:00.500000', 'b'),
    'E1113 10:05:00.000000 9 agent.go:1] agent executor error: RESOURCE_EXHAUSTED: quota exhausted. Resets in 100h0m0s',
    names('10:30:00.000000', D3)]));
  write(path.join(cli2, 'log/tie-whole-second.log'), lines([
    names('09:59:00', D4), auth('10:00:00', 'a'), auth('10:00:00', 'b'), names('10:30:00', D4)]));
  write(path.join(cli2, 'log/switch-whole-second.log'), lines([
    names('09:59:00.000000', D7), auth('10:00:00.100000', 'a'), auth('10:00:00.900000', 'b'), names('10:30:00.000000', D7)]));
  write(path.join(cli2, 'log/conflict-a.log'), lines([auth('10:00:00.000000', 'a'), names('10:01:00.000000', D5), names('11:00:00.000000', D5)]));
  write(path.join(cli2, 'log/conflict-b.log'), lines([auth('10:00:00.000000', 'b'), names('10:01:00.000000', D5), names('11:00:00.000000', D5),
    'I1313 11:30:00.000000 9 agent.go:1] month 13 is no date', 'I1113 10:00:099.000000 9 agent.go:1] second 099 is no time',
    'I1113 10:00:０９.000000 9 agent.go:1] fullwidth seconds are no time']));
  write(path.join(cli2, 'log/late.log'), lines([auth('10:00:00.000000', 'a'), names('10:01:00.000000', D6), names('11:00:00.000000', D6),
    'I1113 27:00:00.000000 9 agent.go:1] hour 27 is no time']));
  const at = (stamp, output) => ({ created_at: `2026-11-13T${stamp}Z`, model: 'gemini-4-carbon', input_tokens: 100, output_tokens: output });
  transcript(cli2, D1, [at('10:00:00.950', 1)]);
  transcript(cli2, D2, [at('10:00:00.500', 2)]);
  transcript(cli2, D3, [at('10:10:00', 4)]);
  transcript(cli2, D4, [at('10:10:00', 8)]);
  transcript(cli2, D5, [at('10:30:00', 16)]);
  transcript(cli2, D6, [at('12:00:00', 32)]);
  transcript(cli2, D7, [at('10:00:00', 64)]);
  writeAgySummaries(cli2, []);
  const s2 = JSON.parse(run([path.join(root, 'core/extract_usage.py'), '21'], { HOME: home2 }));
  const login2 = Object.fromEntries(s2.buckets.filter(b => b.provider === 'antigravity').map(b => [b.session, b.login]));
  const caps2 = Object.fromEntries(s2.events.filter(e => e.provider === 'antigravity' && e.kind === 'cap').map(e => [e.file, [e.ts, e.account]]));

  test('a switch within one second is ordered by its subseconds', () => {
    assert.equal(login2[D1], B, 'the step at .950 follows the login at .900');
    assert.equal(login2[D2], B, 'the step at .500 precedes the login at .900');
    assert.deepEqual(caps2['switch-cap.log'], ['2026-11-13T10:00:00', B], 'the cap at .500 precedes the login at .900');
  });
  test('logins that cannot be ordered leave the account unknown', () => {
    assert.equal(login2[D3], 'unknown', 'two accounts log in at the same instant');
    assert.equal(login2[D4], 'unknown', 'two accounts log in within a second that has no subsecond part');
    assert.deepEqual(caps2['tie.log'], ['2026-11-13T10:05:00', 'unknown']);
    assert.equal(login2[D7], 'unknown', 'a step stamped 10:00:00 may precede either login of that second');
  });
  test('a malformed stamp never moves or drops a file span', () => {
    assert.equal(login2[D5], 'unknown', 'month-13, second-099 and fullwidth-second last lines keep the B file, which disagrees with the A file');
    assert.equal(login2[D6], 'unknown', 'an hour-27 last line does not stretch the A file past 11:00');
  });
} finally {
  isolated.cleanup();
}
if (failures) { console.error(`${failures} case(s) failed`); process.exit(1); }
