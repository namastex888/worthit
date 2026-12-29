// RFC 0009: saved days counted before a later fix. They are marked and no longer compared; a day whose logs are all
// still there is recounted, after the old saved days were copied. A day that lost logs keeps its numbers and its mark.
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.mjs';
import { writeFileAtomic } from './atomic.mjs';

const RULE_SET = JSON.parse(fs.readFileSync(new URL('../core/rules.json', import.meta.url), 'utf8'));
export const RULES = RULE_SET.rules, RULES_VERSION = RULE_SET.version;
export const COPY_NAME = 'days-before-recount.json';
const TOOL_NAME = { claude: 'Claude Code', codex: 'Codex', google: 'Antigravity', alex: 'alex', omp: 'omp', dsh: 'dsh' };
const PRICED_WHY = 'every model used on those days has a price now';
// Does core/prices.json have a rate for this model? The same answer as price() in core/pricing.py (a fixture compares them).
const PRICES = JSON.parse(fs.readFileSync(new URL('../core/prices.json', import.meta.url), 'utf8'));
export function hasPrice(provider, model) {
  const has = (table, id) => Object.hasOwn(PRICES[table], id), m = model || '';
  if (provider === 'claude') { const wide = /\[1m\]$/i.test(m), base = m.replace(/\[1m\]$/i, '').replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, ''); return has('claude', base) && (!wide || !!PRICES.claude[base].context_1m); }
  if (provider === 'codex') return has('codex', m) || has('codex', m.replace(/-\d{4}-\d{2}-\d{2}$/, ''));
  if (provider !== 'google') return false;
  return m.startsWith('claude-') ? has('claude', m) || has('claude', m.replace(/-(?:low|medium|high|xhigh)$/, '')) : has('google', m) || has('google', m.replace(/-(?:minimal|low|medium|high|xhigh)$/, ''));
}
// Days saved while a model had no price: inside the scan window they are counted again on their own. Older ones stay "at least"
// until a run looks back that far, so the report says how. `looked` holds the rows a run did look at and could not make good
// (their logs are gone): no use to ask for them again. It only ends this advice, it never stands in the way of a recount.
// before(day): the day began before this run's window. start(day): when it began here, as a time.
const AGAIN = 'If the logs are still there, count again: worthit --days ';
const nowPriced = row => row.has_unpriced === 1 && hasPrice(row.provider, row.model);
export function laterPriced(saved, start, before, now) {
  if (saved.recount !== 'on') return [];
  const by = Object.groupBy(saved.day_model.filter(r => nowPriced(r) && before(r.day) && !saved.done.looked.includes(rowKey('day_model', r))), r => r.provider);
  return Object.entries(by).map(([tool, rows]) => { const days = [...new Set(rows.map(r => r.day))].sort(), models = [...new Set(rows.map(r => r.model))].sort();
    return `${TOOL_NAME[tool]}, ${count(days.length)} ${dates({ days: days.length, from: days[0], to: days.at(-1) })} (UTC): at least, ${models.join(', ')} had no price then and ${models.length === 1 ? 'has' : 'have'} one now. ${AGAIN}${Math.ceil((now - start(days[0])) / 864e5) + 1}`; });
}
const TABLES = { day_provider: ['day', 'provider', 'api_usd', 'output_tokens', 'requests', 'has_unpriced', 'rules_version'],
  day_model: ['day', 'model', 'provider', 'output_tokens', 'api_usd', 'has_unpriced', 'rules_version'] };
const KEYS = { day_provider: ['day', 'provider'], day_model: ['day', 'model', 'provider'] };
const rowKey = (table, row) => KEYS[table].map(k => row[k]).join('|');
const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
const columnsOf = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));

export const savedRows = (db, table) => {
  if (!hasTable(db, table)) return [];
  const present = columnsOf(db, table);
  const provider = table === 'day_model' ? "CASE WHEN provider = 'antigravity' THEN 'google' ELSE provider END AS provider" : 'provider';
  return db.prepare(`SELECT ${TABLES[table].map(c => c === 'provider' ? provider : present.has(c) ? c : `NULL AS ${c}`).join(', ')} FROM ${table}`).all();
};
// What was recounted so far. It lives in the database, so it changes in the same transaction as the rows it speaks of.
// `rows` were recounted. `kept` failed the proof once, or grew in a run that could not recount: a row that holds today's
// numbers matches them, so a later match would prove nothing.
const NOTHING = () => ({ rows: { day_provider: [], day_model: [] }, kept: { day_provider: [], day_model: [] }, looked: [], days: [] });
const readDone = db => { const v = hasTable(db, 'meta') ? db.prepare("SELECT v FROM meta WHERE k = 'recounted'").get()?.v : null; return v ? { ...NOTHING(), ...JSON.parse(v) } : NOTHING(); };
const putMeta = (db, k, v) => db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, v);
// Read before a run changes anything. `recount` is 'off' after `worthit days restore`.
export function readSavedDays(home) {
  const file = path.join(home, 'worthit.db');
  if (!fs.existsSync(file)) return { day_provider: [], day_model: [], recount: 'on', done: NOTHING() };
  let db;
  try {
    db = openStore(file, { readOnly: true });
    const setting = hasTable(db, 'meta') ? db.prepare("SELECT v FROM meta WHERE k = 'recount'").get()?.v : null;
    return { day_provider: savedRows(db, 'day_provider'), day_model: savedRows(db, 'day_model'), recount: setting === 'off' ? 'off' : 'on', done: readDone(db) };
  } catch (e) { throw new Error('cannot read worthit.db: ' + e.message); } finally { db?.close(); }
}

// The fixes a saved row predates. `tools` is a set of 'day|tool' that have a row in the same table.
export const olderRules = (table, row, tools) => RULES.filter(r => r.version > (row.rules_version || 0) && r.providers.includes(row.provider) && r[table]
  && (!r[table].with || tools.has(row.day + '|' + r[table].with)) && (!r[table].model || new RegExp(r[table].model, 'i').test(row.model || '')));

// Why a recounted row changed: the fixes that took something out of it, and a price that came later.
const reasons = (rules, took, row, now) => [...rules.filter(r => took(r.issue)).map(r => r.why), ...(row.has_unpriced === 1 && now?.has_unpriced === 0 ? [PRICED_WHY] : [])];

// saved: readSavedDays. fresh: { day_provider: Map, day_model: Map } of this run's count from the logs, by row key.
// before: { day_provider: Map, day_model: Map } of row key -> { issue: { api_usd, output_tokens, requests } }, what each fix takes out of that row.
// may(table, day, provider): false, or how sure this run is that no log of the day is missing: 'compared' (an earlier scan of
// the same day holds nothing that is gone) or 'alone' (no earlier scan reaches that day).
// The proof that nothing is missing is the row itself: today's logs, counted by the rules the row was saved with, must give at
// least every number it holds. A day no earlier scan reaches must give exactly the same tokens and requests.
// whole(day): this run read every log there still is of that day.
export function planRecount(saved, fresh, before, may, whole = () => false) {
  const replaced = { day_provider: new Map(), day_model: new Map() }, older = { day_provider: [], day_model: [] }, kept = { day_provider: [], day_model: [] }, looked = [];
  for (const table of ['day_provider', 'day_model']) {
    const tools = new Set([...saved[table], ...fresh[table].values()].map(r => r.day + '|' + r.provider));
    for (const row of saved[table]) {
      const rules = olderRules(table, row, tools), key = rowKey(table, row), now = fresh[table].get(key), fixes = before[table].get(key) || {};
      if (table === 'day_model' && saved.recount === 'on' && nowPriced(row) && whole(row.day)) looked.push(key);      // taken off again below when it is made good
      const priced = !rules.length && row.has_unpriced === 1 && now?.has_unpriced === 0;
      if (!rules.length && !priced) continue;
      const took = issue => fixes[issue] && Object.values(fixes[issue]).some(v => v > 0);
      const then = field => (now?.[field] || 0) + rules.reduce((s, r) => s + (fixes[r.issue]?.[field] || 0), 0);
      const sure = saved.recount === 'on' && !saved.done.kept[table].includes(key) && (now || rules.some(r => took(r.issue))) && may(table, row.day, row.provider);
      const counts = table === 'day_provider' ? ['output_tokens', 'requests'] : ['output_tokens'];
      // Every hour of a day is rounded to a cent before the day is summed, once in the old count and once in this one.
      const good = sure && then('api_usd') + 0.01 * (now?.hours || 24) + 0.001 >= (row.api_usd || 0)
        && counts.every(f => sure === 'compared' ? Math.round(then(f)) >= (row[f] || 0) : Math.round(then(f)) === (row[f] || 0));
      if (good && looked.at(-1) === key) looked.pop();
      if (good) replaced[table].set(key, { before: row, after: now || null, rules, why: reasons(rules, took, row, now) });
      else if (rules.length) { if (sure || [...counts, 'api_usd'].some(f => (now?.[f] || 0) > (row[f] || 0) + 0.01)) kept[table].push(key); older[table].push({ day: row.day, provider: row.provider, model: row.model, rules }); }
      // It holds today's tokens from now on, so a later match would prove nothing.
      else if (sure || counts.some(f => (now?.[f] || 0) > (row[f] || 0))) kept[table].push(key);
    }
  }
  return { replaced, older, kept, looked };
}
export const olderDays = (rows, field) => new Set(rows.filter(r => r.rules.some(x => x.affects.includes(field))).map(r => r.day));

const copyFile = home => path.join(home, COPY_NAME);
const readCopy = home => { try { return JSON.parse(fs.readFileSync(copyFile(home), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`cannot read ${COPY_NAME}: ${e.message}`); } };
// Written before a recount: all saved days as they were before the first one. A row recounted later is copied again, as it is now.
export function copySavedDays(home, saved, history, plan) {
  const changed = ['day_provider', 'day_model'].flatMap(t => [...plan.replaced[t].entries()].filter(([key]) => !saved.done.rows[t].includes(key)).map(([, x]) => [t, x.before]));
  if (!changed.length) return false;
  const first = !saved.done.rows.day_provider.length && !saved.done.rows.day_model.length;
  const copy = (first ? null : readCopy(home)) || { about: 'Saved days as they were before worthit recounted them. `worthit days restore` puts them back.', day_provider: saved.day_provider, day_model: saved.day_model, history: structuredClone(history.days) };
  for (const [table, row] of changed) copy[table] = [...copy[table].filter(r => rowKey(table, r) !== rowKey(table, row)), row];
  for (const [table, row] of changed) if (table === 'day_provider' && history.days[row.day] && !saved.done.rows.day_provider.some(k => k.startsWith(row.day + '|'))) copy.history[row.day] = { ...history.days[row.day] };
  writeFileAtomic(copyFile(home), JSON.stringify(copy));
  return true;
}
// The record after this run: which rows the copy speaks for, and one entry per day and tool with its first and its latest numbers.
export function recordRecount(done, plan, now) {
  const at = new Date(now).toISOString(), add = (had, more) => Object.fromEntries(Object.keys(TABLES).map(t => [t, [...new Set([...had[t], ...more[t]])]]));
  const rows = add(done.rows, { day_provider: plan.replaced.day_provider.keys(), day_model: plan.replaced.day_model.keys() }), kept = add(done.kept, plan.kept);
  let days = done.days;
  for (const { before, after, why } of plan.replaced.day_provider.values()) {
    const fell = f => (before[f] || 0) > Math.round(after?.[f] || 0), usd = +(after?.api_usd || 0).toFixed(2);
    // A day that only grew holds usage added since the last run, which is no correction and needs no reason.
    if (!why.length || !(why.includes(PRICED_WHY) || (before.api_usd || 0) - usd >= 0.01 || fell('output_tokens') || fell('requests'))) continue;
    const same = r => r.day === before.day && r.provider === before.provider, was = days.find(same);
    days = [...days.filter(r => !same(r)), { at, day: before.day, provider: before.provider, usd_before: was ? was.usd_before : before.api_usd || 0, usd_after: usd,
      output_before: was ? was.output_before : before.output_tokens || 0, output_after: Math.round(after?.output_tokens || 0), why: [...new Set([...(was?.why || []), ...why])] }];
  }
  return { rows, kept, looked: [...new Set([...done.looked, ...(plan.looked || [])])], days };
}

const SUMS = ['usd_before', 'usd_after', 'output_before', 'output_after'];
// One line per tool, reason and run, so a recount of long ago is not told again with a new one.
const spans = rows => { const by = new Map();
  for (const r of rows) for (const why of r.why) { const k = [r.provider, why, r.at, r.view].join('|'), x = by.get(k) || { tool: r.provider, why, days: new Set(), at: r.at, view: r.view }; x.days.add(r.day); for (const f of SUMS) x[f] = (x[f] || 0) + (r[f] || 0); by.set(k, x); }
  return [...by.values()].map(x => { const days = [...x.days].sort(); return { ...x, days: days.length, from: days[0], to: days.at(-1) }; }); };
// What the report says about saved days. `recounted` stays listed until the days are restored.
export function savedDaysReport(plan, done, recount) {
  const row = view => r => ({ day: r.day, provider: r.provider, why: r.rules.map(x => x.why), view }), known = new Set(plan.older.day_provider.map(r => r.day + '|' + r.provider));
  // `worthit days --by model` counts UTC days. A day that is older only there is named too, with its view.
  const older = spans([...plan.older.day_provider.map(row()), ...plan.older.day_model.filter(r => !known.has(r.day + '|' + r.provider)).map(row('by_model'))])
    .map(({ tool, why, days, from, to, view }) => ({ tool, why, days, from, to, ...(view ? { view } : {}) }));
  const recounted = recount === 'off' ? [] : spans(done.days).map(({ view, ...x }) => ({ ...x, usd_before: +x.usd_before.toFixed(2), usd_after: +x.usd_after.toFixed(2) }));
  return { older, recounted, copy: done.rows.day_provider.length + done.rows.day_model.length ? COPY_NAME : null, recount };
}
const money = n => '$' + (n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString('en-US')), dates = x => x.days === 1 ? `on ${x.from}` : `between ${x.from} and ${x.to}`, count = n => n + (n === 1 ? ' day' : ' days');
export const olderNote = x => `${TOOL_NAME[x.tool] || x.tool}, ${count(x.days)} ${dates(x)}: older count${x.view ? ' in the view by model (UTC days)' : ''}, can be too high, not compared: ${x.why}.`;
const tokens = n => Math.round(n).toLocaleString('en-US') + ' output tokens';
const change = x => { const usd = [money(x.usd_before), money(x.usd_after)], out = [tokens(x.output_before), tokens(x.output_after)];
  return [usd, out].filter(([a, b]) => a !== b).map(([a, b]) => `${a} is now ${b}`).join(' and ') || `still ${usd[1]}`; };
export const recountNote = x => `${TOOL_NAME[x.tool] || x.tool}, ${count(x.days)} ${dates(x)}: recounted from the logs, ${change(x)}: ${x.why}. To go back: worthit days restore.`;
// Marks are repeated on every run; a recount is news for two weeks.
export const savedDayNotes = (D, now = Date.parse(D.generated_at)) => { const s = D.saved_days; if (!s) return [];
  return [...s.recounted.filter(x => now - Date.parse(x.at) < 14 * 864e5).map(recountNote), ...s.older.map(olderNote)]; };

// Everything the report says about saved days: the warnings of the run carry the advice to count older days again.
export const dayNotes = D => [...savedDayNotes(D), ...(D.warnings || []).filter(w => w.includes(AGAIN))];

export function ensureRulesColumn(db) { for (const t of Object.keys(TABLES)) if (!columnsOf(db, t).has('rules_version')) db.exec(`ALTER TABLE ${t} ADD COLUMN rules_version INTEGER`); }
// Replace each recounted row whole. A row whose usage all belongs to another tool goes: the copy holds it.
// `done` and the new history rows are saved with them: history.json follows after the commit, or on the next run if this one stops.
export function applyRecount(db, plan, done, history) {
  if (!['day_provider', 'day_model'].some(t => plan.replaced[t].size || plan.kept[t].length) && !plan.looked.length) return;
  for (const [table, rows] of Object.entries(plan.replaced)) for (const { before, after } of rows.values()) {
    const where = KEYS[table].map(k => k + ' = ?').join(' AND '), key = KEYS[table].map(k => before[k]);
    if (!after) { db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...key); continue; }
    db.prepare(`UPDATE ${table} SET api_usd = ?, output_tokens = ?, has_unpriced = ?, rules_version = ?${table === 'day_provider' ? ', requests = ?' : ''} WHERE ${where}`)
      .run(+(after.api_usd || 0).toFixed(2), Math.round(after.output_tokens || 0), after.has_unpriced, RULES_VERSION, ...(table === 'day_provider' ? [after.requests || 0] : []), ...key);
  }
  putMeta(db, 'recounted', JSON.stringify({ ...done, ...(Object.keys(history).length ? { history } : {}) }));
}
export function historyFollowed(db) { const { history, ...done } = readDone(db); if (history) putMeta(db, 'recounted', JSON.stringify(done)); }

// `worthit days restore`: every recounted day gets back the numbers the old rule would show, and recounting stops. No other day
// is touched. Usage added to a day since then stays, so nothing is lost either way. `worthit days recount` allows recounts again.
export function restoreDays(home) {
  const file = path.join(home, 'worthit.db'), nothing = 'there is nothing to go back to: no saved day was recounted';
  if (!fs.existsSync(file)) throw new Error(nothing);
  const db = openStore(file);
  try {
    const done = readDone(db), counted = done.rows.day_provider.length + done.rows.day_model.length;
    if (!counted) throw new Error(nothing);
    const copy = readCopy(home); if (!copy) throw new Error(`${COPY_NAME} is missing, so the days stay as they are`);
    db.exec('BEGIN IMMEDIATE');
    ensureRulesColumn(db);
    for (const table of Object.keys(TABLES)) {
      const cols = TABLES[table], keys = KEYS[table], ours = new Set(done.rows[table]);
      // MAX of two flags is unknown when one is: a day that got unpriced usage since then keeps that mark
      const put = db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT (${keys.join(',')}) DO UPDATE SET
        ${cols.filter(c => !keys.includes(c) && c !== 'rules_version').map(c => `${c} = ${c === 'has_unpriced' ? 'MAX(has_unpriced, excluded.has_unpriced)' : `MAX(COALESCE(${c}, 0), COALESCE(excluded.${c}, 0))`}`).join(', ')}, rules_version = excluded.rules_version`);
      for (const row of copy[table]) if (ours.has(rowKey(table, row))) put.run(...cols.map(c => row[c] ?? null));
    }
    putMeta(db, 'recount', 'off');
    db.exec('COMMIT');
    const historyFile = path.join(home, 'history.json'), history = JSON.parse(fs.readFileSync(historyFile, 'utf8')), days = new Set(done.rows.day_provider.map(k => k.split('|')[0]));
    for (const day of days) { const old = copy.history[day]; if (!old) continue; const now = history.days[day] ||= { out: 0, usd: 0, prs: old.prs, commits: old.commits }; now.out = Math.max(now.out || 0, old.out || 0); now.usd = Math.max(now.usd || 0, old.usd || 0); }
    writeFileAtomic(historyFile, JSON.stringify(history));
    putMeta(db, 'recounted', JSON.stringify({ ...NOTHING(), kept: done.kept }));      // last: a restore that stopped before this can be run again
    return { restored_days: new Set([...days, ...done.rows.day_model.map(k => k.split('|')[0])]).size, recount: 'off', note: 'Every recounted day has its older count back; usage added since then stays. Later runs recount nothing. To let them recount again: worthit days recount' };
  } finally { db.close(); }
}
export function allowRecount(home) {
  const file = path.join(home, 'worthit.db');
  if (!fs.existsSync(file)) throw new Error('no store yet. Run `worthit --json` once.');
  const db = openStore(file);
  try { db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)'); db.prepare("DELETE FROM meta WHERE k = 'recount'").run(); } finally { db.close(); }
  return { recount: 'on', note: 'The next run recounts the days whose logs are all still there.' };
}
