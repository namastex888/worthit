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
// Read before a run changes anything. `recount` is 'off' after `worthit days restore`.
export function readSavedDays(home) {
  const file = path.join(home, 'worthit.db');
  if (!fs.existsSync(file)) return { day_provider: [], day_model: [], recount: 'on' };
  let db;
  try {
    db = openStore(file, { readOnly: true });
    const setting = hasTable(db, 'meta') ? db.prepare("SELECT v FROM meta WHERE k = 'recount'").get()?.v : null;
    return { day_provider: savedRows(db, 'day_provider'), day_model: savedRows(db, 'day_model'), recount: setting === 'off' ? 'off' : 'on' };
  } catch (e) { throw new Error('cannot read worthit.db: ' + e.message); } finally { db?.close(); }
}

// The fixes a saved row predates. `tools` is a set of 'day|tool' that have a row in the same table.
export const olderRules = (table, row, tools) => RULES.filter(r => r.version > (row.rules_version || 0) && r.providers.includes(row.provider) && r[table]
  && (!r[table].with || tools.has(row.day + '|' + r[table].with)) && (!r[table].model || new RegExp(r[table].model, 'i').test(row.model || '')));

// Why a recounted row changed. A fix that moves requests to another tool is named only when requests did move.
const reasons = (rules, before, after) => { if (!rules.length) return [PRICED_WHY];
  const moved = (after?.output_tokens || 0) < (before.output_tokens || 0) || (after?.requests || 0) < (before.requests || 0), seen = rules.filter(r => moved || !r.affects.includes('output'));
  return (seen.length ? seen : rules).map(r => r.why); };

// saved: readSavedDays. fresh: { day_provider: Map, day_model: Map } of this run's recount from the logs, by row key.
// may(table, day, provider): no log of that day was lost and every machine answered.
export function planRecount(saved, fresh, may) {
  const replaced = { day_provider: new Map(), day_model: new Map() }, older = { day_provider: [], day_model: [] };
  for (const table of ['day_provider', 'day_model']) {
    const tools = new Set([...saved[table], ...fresh[table].values()].map(r => r.day + '|' + r.provider));
    for (const row of saved[table]) {
      const rules = olderRules(table, row, tools), key = rowKey(table, row), now = fresh[table].get(key);
      const priced = !rules.length && row.has_unpriced === 1 && now?.has_unpriced === 0;
      if (!rules.length && !priced) continue;
      // Usage that a fix files under another tool is still in the logs: count it there before calling anything lost.
      const moved = rules.some(r => r.issue === 266) ? fresh[table].get(rowKey(table, { ...row, provider: 'alex' })) : null;
      const total = field => (now?.[field] || 0) + (moved?.[field] || 0);
      const whole = (now || moved) && Math.round(total('output_tokens')) >= (row.output_tokens || 0) && (table === 'day_model' || total('requests') >= (row.requests || 0));
      if (saved.recount === 'on' && whole && may(table, row.day, row.provider)) replaced[table].set(key, { before: row, after: now || null, rules, why: reasons(rules, row, now) });
      else if (rules.length) older[table].push({ day: row.day, provider: row.provider, model: row.model, rules });
    }
  }
  return { replaced, older };
}
export const olderDays = (rows, field) => new Set(rows.filter(r => r.rules.some(x => x.affects.includes(field))).map(r => r.day));

const copyFile = home => path.join(home, COPY_NAME);
export const readCopy = home => { try { return JSON.parse(fs.readFileSync(copyFile(home), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`cannot read ${COPY_NAME}: ${e.message}`); } };
// Written before the first recount: all saved days as they were. A later recount adds only rows the copy does not hold.
export function copySavedDays(home, saved, history, plan, now) {
  const changed = ['day_provider', 'day_model'].flatMap(t => [...plan.replaced[t].values()].map(x => [t, x.before]));
  if (!changed.length) return null;
  const copy = readCopy(home) || { about: 'Saved days as they were before worthit recounted them. `worthit days restore` puts them back.', at: new Date(now).toISOString(), day_provider: saved.day_provider, day_model: saved.day_model, history: structuredClone(history.days), recounts: [] };
  for (const [table, row] of changed) if (!copy[table].some(r => rowKey(table, r) === rowKey(table, row))) copy[table].push(row);
  for (const [, row] of changed) if (!copy.history[row.day] && history.days[row.day]) copy.history[row.day] = { ...history.days[row.day] };
  for (const { before, after, why } of plan.replaced.day_provider.values()) {
    const usd = after?.api_usd || 0;
    // A day that only grew holds usage added since the last run, which is no correction and needs no reason.
    const lowered = (before.api_usd || 0) - usd >= 0.01 || (before.output_tokens || 0) > Math.round(after?.output_tokens || 0) || (before.requests || 0) > (after?.requests || 0);
    if (lowered || why[0] === PRICED_WHY) {
      const same = r => r.day === before.day && r.provider === before.provider, was = copy.recounts.find(same);      // one entry per day and tool: its first number and its latest
      copy.recounts = [...copy.recounts.filter(r => !same(r)), { at: new Date(now).toISOString(), day: before.day, provider: before.provider, usd_before: was ? was.usd_before : before.api_usd || 0, usd_after: usd, why: [...new Set([...(was?.why || []), ...why])] }];
    }
  }
  writeFileAtomic(copyFile(home), JSON.stringify(copy));
  return copy;
}

const spans = rows => { const by = new Map();
  for (const r of rows) for (const why of r.why) { const k = r.provider + '|' + why, x = by.get(k) || { tool: r.provider, why, days: new Set(), usd_before: 0, usd_after: 0 }; x.days.add(r.day); x.usd_before += r.usd_before || 0; x.usd_after += r.usd_after || 0; by.set(k, x); }
  return [...by.values()].map(x => { const days = [...x.days].sort(); return { ...x, days: days.length, from: days[0], to: days.at(-1) }; }); };
// What the report says about saved days. `recounted` stays listed for as long as the copy exists.
export function savedDaysReport(plan, copy, recount) {
  const older = spans(plan.older.day_provider.map(r => ({ day: r.day, provider: r.provider, why: r.rules.map(x => x.why) }))).map(({ usd_before, usd_after, ...x }) => x);
  const recounted = recount === 'off' ? [] : spans(copy?.recounts || []).map(x => ({ ...x, usd_before: +x.usd_before.toFixed(2), usd_after: +x.usd_after.toFixed(2), at: copy.recounts.at(-1).at }));
  return { older, recounted, copy: copy ? COPY_NAME : null, recount };
}
const money = n => '$' + (n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString('en-US')), dates = x => x.days === 1 ? `on ${x.from}` : `between ${x.from} and ${x.to}`, count = n => n + (n === 1 ? ' day' : ' days');
export const olderNote = x => `${TOOL_NAME[x.tool] || x.tool}, ${count(x.days)} ${dates(x)}: older count, can be too high, not compared: ${x.why}.`;
export const recountNote = x => `${TOOL_NAME[x.tool] || x.tool}, ${count(x.days)} ${dates(x)}: recounted from the logs, ${money(x.usd_before)} is now ${money(x.usd_after)}: ${x.why}. To go back: worthit days restore.`;
// Marks are repeated on every run; a recount is news for two weeks.
export const savedDayNotes = (D, now = Date.parse(D.generated_at)) => { const s = D.saved_days; if (!s) return [];
  return [...s.recounted.filter(x => now - Date.parse(x.at) < 14 * 864e5).map(recountNote), ...s.older.map(olderNote)]; };

export function ensureRulesColumn(db) { for (const t of Object.keys(TABLES)) if (!columnsOf(db, t).has('rules_version')) db.exec(`ALTER TABLE ${t} ADD COLUMN rules_version INTEGER`); }
// Replace each recounted row whole. A row whose usage all belongs to another tool goes: the copy holds it.
export function applyRecount(db, plan) {
  for (const [table, rows] of Object.entries(plan.replaced)) for (const { before, after } of rows.values()) {
    const where = KEYS[table].map(k => k + ' = ?').join(' AND '), key = KEYS[table].map(k => before[k]);
    if (!after) { db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...key); continue; }
    db.prepare(`UPDATE ${table} SET api_usd = ?, output_tokens = ?, has_unpriced = ?, rules_version = ?${table === 'day_provider' ? ', requests = ?' : ''} WHERE ${where}`)
      .run(+(after.api_usd || 0).toFixed(2), Math.round(after.output_tokens || 0), after.has_unpriced, RULES_VERSION, ...(table === 'day_provider' ? [after.requests || 0] : []), ...key);
  }
}

// `worthit days restore`: every copied day gets back the numbers the old rule would show, and recounting stops.
// Usage added to a day since then stays, so nothing is lost either way. `worthit days recount` allows recounts again.
export function restoreDays(home) {
  const copy = readCopy(home);
  if (!copy) throw new Error('there is nothing to go back to: no saved day was recounted');
  const historyFile = path.join(home, 'history.json'), history = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
  const db = openStore(path.join(home, 'worthit.db'));
  try {
    db.exec('BEGIN IMMEDIATE');
    ensureRulesColumn(db);
    for (const table of Object.keys(TABLES)) {
      const cols = TABLES[table], keys = KEYS[table];
      const put = db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT (${keys.join(',')}) DO UPDATE SET
        ${cols.filter(c => !keys.includes(c) && c !== 'rules_version').map(c => `${c} = ${c === 'has_unpriced' ? 'excluded.has_unpriced' : `MAX(COALESCE(${c}, 0), COALESCE(excluded.${c}, 0))`}`).join(', ')}, rules_version = excluded.rules_version`);
      for (const row of copy[table]) put.run(...cols.map(c => row[c] ?? null));
    }
    db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('recount', 'off')").run();
    for (const [day, old] of Object.entries(copy.history)) { const now = history.days[day] ||= { out: 0, usd: 0, prs: old.prs, commits: old.commits }; now.out = Math.max(now.out || 0, old.out || 0); now.usd = Math.max(now.usd || 0, old.usd || 0); }
    writeFileAtomic(historyFile, JSON.stringify(history));
    db.exec('COMMIT');
  } finally { db.close(); }
  const days = new Set((copy.recounts || []).map(r => r.day)).size;
  return { restored_days: days, recount: 'off', note: 'The saved days are back as they were, and later runs leave them alone. To let them be recounted again: worthit days recount' };
}
export function allowRecount(home) {
  const file = path.join(home, 'worthit.db');
  if (!fs.existsSync(file)) throw new Error('no store yet. Run `worthit --json` once.');
  const db = openStore(file);
  try { db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)'); db.prepare("DELETE FROM meta WHERE k = 'recount'").run(); } finally { db.close(); }
  return { recount: 'on', note: 'The next run recounts the days whose logs are all still there.' };
}
