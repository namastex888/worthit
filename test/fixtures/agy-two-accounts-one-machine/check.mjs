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
    const weeks = Object.fromEntries(report.google_weeks.map(g => [g.account, [g.cap_events, g.measured.output_tokens]]));
    // Rows up to the first cap's hour (10): A has C1 10:06 and 10:30; B has C3 10:25, C2 10:06 and C5 10:30.
    assert.deepEqual(weeks, { [A]: [1, 3000], [B]: [2, 110050] });
  });
} finally {
  isolated.cleanup();
}
if (failures) { console.error(`${failures} case(s) failed`); process.exit(1); }
