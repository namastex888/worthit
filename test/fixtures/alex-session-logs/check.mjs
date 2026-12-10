// Issue #253: alex keeps one JSONL log per run under ~/.alex/sessions/<folder slug>/<run id>.jsonl, and one per
// subagent under <run id>/<subagent>.jsonl. worthit reads its `message` lines as a tool named alex: tokens per hour,
// model and project (from session_meta.cwd), every request unpriced (no dollars, never a zero-dollar value) and every
// alex model open-weight. All data is synthetic: made-up numbers, key shapes only.
//
// No double count: alex's Claude Code and Codex bridges (`alex claude`, `codex --remote` against alex's app-server)
// never write an alex session log, so a bridged request is only in the Claude Code or Codex log. The last case keeps
// such a Claude Code record beside an alex run and checks each is counted once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, home, python, env } = isolated;
Object.assign(env, { NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support });

const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const jsonl = (f, rows) => write(f, rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') + '\n');
const sum = (rows, k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
let failures = 0;
const test = (name, fn) => { try { fn(); console.log('case ' + name + ': PASS'); } catch (e) { failures++; console.error('case ' + name + ': FAIL: ' + e.message.split('\n')[0]); } };

// Text that must never reach the scan cache, the scan output or the audit log.
const marker = { content: 'wt-alex-content-7c1', reasoning: 'wt-alex-reasoning-7c1', preview: 'wt-alex-preview-7c1', baseUrl: 'wt-alex-endpoint-7c1', header: 'wt-alex-header-7c1' };
const folder = path.join(tmp, 'work', 'acme app');
write(path.join(folder, '.git/config'), '[remote "origin"]\n url = https://github.com/acme/app-api.git\n');
const sessions = path.join(home, '.alex/sessions'), slug = folder.replaceAll('/', '-');
const ms = iso => Date.parse(iso);

const meta = (run, model, extra = {}) => ({ type: 'session_meta', ts_utc_ms: ms('2026-11-13T10:00:00Z'), run_id: run, role: 'parent', cwd: folder, model,
  base_url: 'http://' + marker.baseUrl + '.invalid/v1', thinking: 'high', visual_qc: false, sampling: { temperature: 0.6, top_p: 0.95 }, ...extra });
const message = (iso, turn, u, extra = {}) => ({ type: 'message', ts_utc_ms: ms(iso), turn, finish_reason: 'tool_calls',
  latency: { ttft_ms: 300, wall_ms: 900, decode_tok_s: 50.5, e2e_tok_s: 40.1, first_answer_ms: 700, gateway_headers: { 'x-route': marker.header } },
  kv_cache: { prompt_tokens: u.input + u.cacheRead, cached_tokens: u.cacheRead, header_sha256: 'ab12', kv_hit_pct: 50, kv_thrash: false },
  message: { role: 'assistant', content: [{ type: 'thinking', thinking: marker.reasoning }, { type: 'text', text: marker.content }],
    reasoning_content: marker.reasoning, usage: { cacheWrite: 0, cost: { total: 0 }, ...u } }, ...extra });
const toolResult = (iso, turn) => ({ type: 'tool_result', ts_utc_ms: ms(iso), turn, tool_call_id: 'call-1', name: 'bash', ok: true, output_bytes: 42,
  output_preview: marker.preview, png_sha256: null, wall_ms: 12, exit_code: 0 });

// Run A, model alex, in a git checkout: two turns in hour 10, one in hour 11, a tool result, a run summary with the
// run's own totals (not a request), a line still being written and a broken one.
const runA = path.join(sessions, slug, 'run-a.jsonl');
const a1 = message('2026-11-13T10:05:00Z', 1, { input: 1000, cacheRead: 9000, output: 600, reasoningTokens: 400 });
const a2 = message('2026-11-13T10:20:00Z', 2, { input: 500, cacheRead: 9500, output: 300, reasoningTokens: 100 });
delete a2.latency.first_answer_ms; delete a2.kv_cache.header_sha256;            // fields vary between records
const a3 = message('2026-11-13T11:10:00Z', 3, { input: 200, cacheRead: 9800, output: 100, reasoningTokens: 0 });
jsonl(runA, [meta('run-a', 'alex'), a1, toolResult('2026-11-13T10:06:00Z', 1), a2, '{"type":"message", broken', a3,
  { type: 'run_summary', ts_utc_ms: ms('2026-11-13T11:15:00Z'), status: 'done', turns: 3, wall_ms: 5000,
    usage: { prompt_tokens: 30000, uncached_input_tokens: 1700, cached_tokens: 28300, completion_tokens: 1000, reasoning_tokens: 500 } }]);
// Its subagent writes its own log with its own session_meta; the parent log holds none of these turns.
jsonl(path.join(sessions, slug, 'run-a', 'worker.jsonl'), [meta('run-a-worker-1', 'alex-eco', { role: 'worker' }),
  message('2026-11-13T10:30:00Z', 1, { input: 300, cacheRead: 700, output: 250, reasoningTokens: 50 })]);
// Run B, model alex-free, without a cwd, the next day; one turn is older than the scan window.
jsonl(path.join(sessions, 'no-folder', 'run-b.jsonl'), [{ ...meta('run-b', 'alex-free'), cwd: undefined },
  message('2026-06-01T09:00:00Z', 1, { input: 5, cacheRead: 0, output: 5, reasoningTokens: 0 }),
  message('2026-11-14T09:00:00Z', 2, { input: 400, cacheRead: 0, output: 150, reasoningTokens: 0 })]);
// A run whose session_meta has no model: its usage stays, as unknown.
jsonl(path.join(sessions, 'no-folder', 'run-c.jsonl'), [{ type: 'session_meta', ts_utc_ms: ms('2026-11-14T08:00:00Z'), run_id: 'run-c' },
  message('2026-11-14T08:10:00Z', 1, { input: 10, cacheRead: 0, output: 20, reasoningTokens: 0 })]);
// A request bridged through alex is logged by Claude Code alone (alex writes no session log for it).
jsonl(path.join(home, '.claude/projects/bridged/s-bridged.jsonl'), [{ timestamp: '2026-11-13T12:00:00Z', sessionId: 's-bridged', requestId: 'req-b', type: 'assistant', cwd: folder,
  message: { id: 'msg-b', role: 'assistant', model: 'alex', usage: { input_tokens: 70, cache_read_input_tokens: 0, output_tokens: 90 } } }]);

const scan = (extra = {}) => {
  const r = spawnSync(python, [path.join(root, 'core/extract_usage.py'), '21'], { cwd: tmp, env: { ...env, WORTHIT_PROGRESS: '1', ...extra }, encoding: 'utf8', maxBuffer: 16 << 20 });
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  return { s, stdout: r.stdout, stderr: r.stderr, alex: s.buckets.filter(b => b.provider === 'alex') };
};
const noMarkers = (text, where) => { for (const m of Object.values(marker)) assert.ok(!text.includes(m), `${where} must not hold ${m}`); };

try {
  test('reader: tokens per hour, model and project', () => {
    const { s, alex, stdout, stderr } = scan();
    assert.deepEqual(s.errors, []);
    const row = (hour, model) => alex.filter(b => b.hour === hour && b.model === model);
    const h10 = row('2026-11-13T10', 'alex');
    assert.equal(h10.length, 1, 'two turns of one run in one hour share one bucket');
    assert.deepEqual([h10[0].input_uncached, h10[0].cache_read, h10[0].cache_write, h10[0].output, h10[0].reasoning, h10[0].requests], [1500, 18500, 0, 900, 500, 2]);
    assert.equal(h10[0].project, 'github.com/acme/app-api', 'project comes from session_meta.cwd');
    assert.equal(h10[0].project_why, null);
    assert.equal(h10[0].branch, null, 'alex logs no branch; none is inferred');
    assert.equal(h10[0].session, 'run-a');
    assert.equal(row('2026-11-13T11', 'alex')[0].output, 100);
    const worker = row('2026-11-13T10', 'alex-eco');
    assert.equal(worker.length, 1, 'a subagent log is read');
    assert.equal(worker[0].session, 'run-a-worker-1');
    assert.equal(worker[0].output, 250);
    const free = row('2026-11-14T09', 'alex-free');
    assert.equal(free.length, 1);
    assert.equal(free[0].project_why, 'no_folder_read');
    assert.equal(row('2026-11-14T08', 'unknown')[0].output, 20, 'a run without a model keeps its tokens as unknown');
    assert.equal(sum(alex, 'output'), 900 + 100 + 250 + 150 + 20, 'run summaries, tool results and turns before the window are not requests');
    assert.equal(sum(alex, 'requests'), 6);
    assert.equal(s.sessions.filter(x => x.provider === 'alex').length, 4);
    const reads = stderr.split('\n').filter(l => l.split('\t')[1] === 'alex');
    assert.equal(reads.length, 4, 'one progress (audit) line per alex session log');
    noMarkers(stdout, 'scan output'); noMarkers(stderr, 'progress');
  });

  test('scan cache keeps only the fields the scanner uses', () => {
    const store = path.join(tmp, 'cache-store'), extra = { WORTHIT_NO_CACHE: '', WORTHIT_HOME: store };
    const first = scan(extra), second = scan(extra);
    const db = new DatabaseSync(path.join(store, 'scan-cache.db'));
    const rows = db.prepare("SELECT path, data FROM files WHERE tool = 'alex'").all(); db.close();
    assert.equal(rows.length, 4, 'each alex log has a cache row');
    for (const r of rows) noMarkers(zlib.inflateSync(r.data).toString(), 'scan cache');
    assert.deepEqual(second.alex, first.alex, 'the cached replay gives the same buckets');
    assert.ok(second.stderr.split('\n').some(l => l.startsWith('@c\talex\t')), 'an unchanged alex log is taken from the cache');
  });

  const store = path.join(tmp, 'store'), outDir = path.join(tmp, 'out'); fs.mkdirSync(outDir);
  const cli = (...args) => spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: outDir, env: { ...env, WORTHIT_HOME: store }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 60000 });
  const run = cli('--json', '--git', 'no', '--ai', 'no', '--hosts', 'none');
  const D = run.status === 0 ? JSON.parse(run.stdout) : null;

  test('tools row: session logs, not priced', () => {
    assert.equal(run.status, 0, run.stderr);
    const t = D.tools.find(x => x.key === 'alex');
    assert.ok(t, 'tools has an alex row');
    assert.equal(t.tool, 'alex');
    assert.equal(t.source, 'session logs');
    assert.equal(t.priced, 'not priced');
    assert.equal(t.found, true);
    assert.equal(t.files, 4);
    assert.equal(t.requests, 6);
    assert.equal(t.output, 1420);
    assert.equal(t.unpriced_output_tokens, 1420, 'every alex output token is unpriced');
    assert.equal(t.usd, 0);
    assert.equal(D.unpriced_models_output_tokens.alex, 1000 + 90, 'alex is listed as unpriced, never priced at zero (the bridged Claude Code record has no price either)');
    assert.equal(D.unpriced_models_output_tokens['alex-eco'], 250);
  });

  test('unpriced in the report: cost_complete false', () => {
    const weeks = path.join(store, 'weeks'), wk = fs.readdirSync(weeks).filter(x => /^\d{4}-/.test(x)).sort().pop();
    const report = JSON.parse(fs.readFileSync(path.join(weeks, wk, 'report.json'), 'utf8'));
    const pa = report.project_activity.filter(a => a.provider === 'alex');
    assert.ok(pa.length >= 4);
    assert.ok(pa.every(a => a.cost_complete === false && a.usd === 0));
    assert.ok(report.activity.filter(a => a.provider === 'alex').every(a => a.has_unpriced === 1));
    assert.ok(report.model_days.some(d => d.provider === 'alex' && d.model === 'alex' && d.has_unpriced === true));
  });

  test('open-weight: every alex model', () => {
    const mix = D.model_mix;
    assert.ok(mix, 'model mix is drawn');
    const s = mix.series.find(x => x.model === 'alex');
    assert.ok(s, 'alex is a model mix row');
    assert.equal(s.open, true);
    assert.equal(s.tool, 'alex');
    assert.equal(mix.series.find(x => x.model === 'alex-eco').open, true);
    assert.match(mix.open_rule, /alex/);
  });

  test('audit log lists the alex session-log reads', () => {
    const text = fs.readFileSync(D.audit_log, 'utf8');
    assert.match(text, /read +~\/\.alex\/sessions\/.+\/run-a\.jsonl/);
    assert.match(text, /read +~\/\.alex\/sessions\/.+\/run-a\/worker\.jsonl/);
    noMarkers(text, 'audit log');
  });

  test('days --tool alex', () => {
    const r = cli('days', '--tool', 'alex');
    assert.equal(r.status, 0, r.stderr);
    const rows = JSON.parse(r.stdout);
    assert.equal(sum(rows, 'output_tokens'), 1420);
    assert.equal(sum(rows, 'api_usd'), 0);
    assert.ok(rows.every(x => x.has_unpriced === 1));
  });

  test('schema names alex', () => {
    const r = cli('schema');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\balex\b/);
  });

  test('no double count with a bridged request', () => {
    const c = D.tools.find(x => x.key === 'claude');
    assert.equal(c.requests, 1, 'the bridged request is counted once, under Claude Code');
    assert.equal(c.output, 90);
    assert.equal(D.tools.find(x => x.key === 'alex').requests, 6, 'and not again under alex');
    assert.equal(D.totals.output_tokens, 1420 + 90);
  });
} finally {
  isolated.cleanup();
}
if (failures) { console.error(`alex-session-logs: ${failures} failed`); process.exit(1); }
console.log('alex-session-logs: PASS');
