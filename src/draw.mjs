import { savedDayNotes } from './saved-days.mjs';
import { floorLabel, errorDetail } from './evidence.mjs';
import { retirementBlocks, firstMeasuredAt } from './hosts.mjs';
// worthit blocks: each function takes the week's data (and a few agent-written props) and returns ANSI lines.
// The agent never draws: it names a block, the harness draws it the same way every time.
export const C = { ink: '#f4f4f2', ink2: '#b4b4ae', ink3: '#74747a', line: '#3d3d46', track: '#26262c', cl: '#4c94f0', go: '#ee7440', cx: '#27b888',
                   gold: '#f2c14e', red: '#ef6b6b', pink: '#c77dff' };
export const W = 98;
const rgb = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const hex = a => '#' + a.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * Math.max(0, Math.min(1, t)))); };
const NAMED = { green: C.cx, red: C.red, blue: C.cl, orange: C.go, gold: C.gold, yellow: C.gold, pink: C.pink, purple: C.pink, magenta: C.pink, cyan: C.cl, white: C.ink, gray: C.ink3, grey: C.ink3 };
const col = (c, dflt) => /^#[0-9a-f]{6}$/i.test(c || '') ? c : NAMED[String(c || '').toLowerCase()] || dflt;
export const fg = (h, s) => { const [r, g, b] = rgb(h); return `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`; };
export const bold = s => `\x1b[1m${s}\x1b[22m`, ital = s => `\x1b[3m${s}\x1b[23m`;
export const d = s => fg(C.ink3, s), m = s => fg(C.ink2, s), w = s => fg(C.ink, s);
export const grad = (s, a, b, c) => { const ch = [...s], n = Math.max(1, ch.length - 1); return ch.map((x, i) => x === ' ' ? x : fg(c ? (i / n < .5 ? mix(a, b, i / n * 2) : mix(b, c, (i / n - .5) * 2)) : mix(a, b, i / n), x)).join(''); };
export const fmtTok = n => n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e7 ? Math.round(n / 1e6) + 'M' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(Math.round(n));
export const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
// output whose model was not recorded (#212): every model sits in a model_mix series row, so what open and closed leave is exact
export const unrecorded = X => { const all = X.series.reduce((s, x) => s + (x.output_tokens || 0), 0), u = all - X.open.output_tokens - X.closed.output_tokens, p = 100 * u / all;
  return u > 0 ? { pct: p, text: p < 1 ? '<1%' : Math.round(p) + '%' } : null; };
export const len = s => [...strip(s)].length;
export const pad = (s, n) => s + ' '.repeat(Math.max(0, n - len(s)));
export const lpad = (s, n) => ' '.repeat(Math.max(0, n - len(s))) + s;
function clip(l, n) { if (len(l) <= n) return l; let o = '', c = 0; for (const t of l.split(/(\x1b\[[0-9;]*m)/)) { if (t.startsWith('\x1b')) { o += t; continue; } for (const ch of t) if (c < n) { o += ch; c++; } } return o + '\x1b[39m\x1b[22m\x1b[23m'; }
const EI = ' ▏▎▍▌▋▊▉█';
export function bar(v, max, n, c1, c2, track = true) {
  const cells = Math.max(0, Math.min(1, max ? v / max : 0)) * n, full = Math.floor(cells), part = Math.round((cells - full) * 8);
  let o = ''; for (let i = 0; i < full; i++) o += fg(mix(c1, c2, i / Math.max(1, n - 1)), '█');
  let used = full; if (part && full < n) { o += fg(mix(c1, c2, full / Math.max(1, n - 1)), EI[part]); used++; }
  return o + (track ? fg(C.track, '█'.repeat(n - used)) : ' '.repeat(n - used));
}
const dark = c => mix(c, '#000000', .35);
const spark = (a, c) => { const mx = Math.max(...a) || 1; return a.map((v, i) => fg(i === a.length - 1 ? c : mix(C.track, c, .55), ' ▁▂▃▄▅▆▇█'[Math.max(1, Math.round(v / mx * 8))])).join(''); };
function box(title, lines, width, color, right = '', h = 0) {
  const inner = width - 4, t = title ? ' ' + bold(fg(color, title)) + ' ' : '', r = right ? ' ' + d(right) + ' ' : '';
  const top = fg(C.line, '╭─') + t + fg(C.line, '─'.repeat(Math.max(0, width - 4 - len(t) - len(r)))) + r + fg(C.line, '─╮');
  const body = lines.slice(); while (body.length < h) body.push('');
  return [top, ...body.map(l => fg(C.line, '│') + ' ' + pad(clip(l, inner), inner) + ' ' + fg(C.line, '│')), fg(C.line, '╰' + '─'.repeat(width - 2) + '╯')];
}
export const hstack = (boxes, gap = 1) => boxes[0].map((_, i) => boxes.map(b => b[i]).join(' '.repeat(gap)));
const row = (defs, gap = 1) => { const h = Math.max(...defs.map(x => x.lines.length)); return hstack(defs.map(x => box(x.title, x.lines, x.w, x.color, x.right, h)), gap); };
export const usd = n => '$' + Math.round(n).toLocaleString('en-US');
const delta = (pct, goodWhenUp = true) => { if (pct == null) return d('no earlier week'); if (pct === 0) return d('0%'); const up = pct > 0, good = up === goodWhenUp; return fg(good ? C.cx : C.red, (up ? '▲ ' : '▼ ') + Math.abs(pct) + '%'); };
// buildData sets cost = allMachines && merged_prs ? usage / merged_prs : null.
// With observed PRs, null therefore means usage was withheld as a floor, not no PR data.
export const usageCostWithheld = D => D.git?.merged_prs > 0 && D.git.usd_per_merged_pr === null;
// buildData's own word on this week: false when a machine, a folder or a log was not read, also when no list names it.
// A run saved before projects existed has only the lists.
export const usageIncomplete = D => D.projects?.coverage ? D.projects.coverage.machines === false : [D.machines_missing, D.machines_left_out, D.scan_errors].some(x => x?.length);
// Plans, or tools used this week without a plan value, that have no waste row: nothing proved their used share (#154).
export const UNREAD = 'no reading proves the share';
export const wasteUnread = D => [['claude', 'claude', 'Claude'], ['google', 'antigravity', 'Google'], ['codex', 'codex', 'ChatGPT']]
  .filter(([, , name]) => !(D.waste || []).some(x => x.account?.startsWith(name)))
  .map(([key, tool]) => (D.plans || []).find(p => p.key === key) || (D.tools || []).find(t => t.key === tool && t.requests > 0))
  .filter(Boolean).map(x => ({ name: x.plan || x.tool, color: x.color || C.ink2 }));
const usageDelta = (pct, goodWhenUp = true) => pct == null ? d('not compared') : delta(pct, goodWhenUp) + d(' vs prev 7 d');
export function wrap(text, n) { const out = []; let l = ''; for (const word of String(text).split(/\s+/)) { if ((l + ' ' + word).trim().length > n) { if (l) out.push(l); l = word; } else l = (l + ' ' + word).trim(); } if (l) out.push(l); return out; }

// ---------------------------------------------------------------- blocks
// what this run is missing, in words (each line fits the ranking box): machines that gave no answer, and saved machines left out
export const machineNotes = D => { const out = [], few = a => a[0].slice(0, 16) + (a.length > 1 ? ' +' + (a.length - 1) : ''), miss = D.machines_missing || [], sv = miss.filter(x => x.saved_scan_at).map(x => x.machine), no = miss.filter(x => !x.saved_scan_at).map(x => x.machine), lo = D.machines_left_out || [];
  if (sv.length) out.push(`${few(sv)}: no answer, last saved scan used`); if (no.length) out.push(`${few(no)}: no answer, not counted`); if (lo.length) out.push(`${few(lo)}: has usage, left out of this run`);
  const kept = D.machines_retained || [];
  if (kept.length) {
    const counts = kept.map(x => x.days_kept), same = counts.every(n => n === counts[0]);
    const days = same ? String(counts[0]) : `${Math.min(...counts)}–${Math.max(...counts)}`;
    out.push(`${few(kept.map(x => x.machine))}: kept ${days} older day${same && counts[0] === 1 ? '' : 's'}${kept.length > 1 ? ' each' : ''}`);
  }
  for (const r of D.machines_retired || []) out.push(`${r.machine}: retired, kept ${r.days_kept} saved days`);
  for (const r of D.retirement_conflicts || []) out.push(`${r.machine} is retired but answers as ${r.same_as}`);
  for (const r of retirementBlocks(D.machines_retired || [], Date.parse(D.generated_at)))
    out.push(`${r.machine}: week starts before retirement; first measured week ${firstMeasuredAt(r).slice(0, 10)} (${firstMeasuredAt(r).slice(11, 16)} UTC)`);
  for (const p of D.plans || []) if (p.proof === 'measured' && p.retirement_note) out.push(`${p.plan}: ${p.retirement_note}`);
  for (const r of miss) if (r.saved_scan_at && Date.parse(D.generated_at) - Date.parse(r.saved_scan_at) >= 14 * 864e5)
    out.push(`${r.machine}: gone for good? worthit hosts retire ${r.machine}`);
  for (const row of D.scan_errors || []) {
    const first = row.errors?.[0] ? `: ${errorDetail(row)}` : '';
    out.push(`${row.machine}: scan error (${row.error_count ?? row.errors?.length ?? 1})${first}`);
  }
  return out; };

export const blocks = {
  Verdict: (D, p) => [fg(C.gold, '→') + ' ' + bold(w(clip(String(p.text || ''), W - 3)))],

  Tiles(D) {
    const withheld = usageCostWithheld(D);
    const t = [{ title: 'TOKENS OUT', color: C.pink, v: fmtTok(D.totals.output_tokens), dl: usageDelta(D.totals.output_tokens_change_pct), sp: spark(D.totals.tokens_per_day, C.pink) },
               { title: 'VALUE USED', color: C.gold, v: (Object.keys(D.unpriced_models_output_tokens || {}).length ? 'at least ' : '') + usd(D.totals.api_value_usd), dl: usageDelta(D.totals.api_value_change_pct), sp: spark(D.totals.value_per_day, C.gold) }];
    if (D.git) t.push({ title: 'SHIPPED', color: C.cx, v: (D.git.coverage?.prs ? '' : 'at least ') + D.git.merged_prs + ' PRs', dl: D.git.coverage?.prs ? delta(D.git.merged_prs_change_pct) + d(' vs prev 7 d') : d('floor · not compared'), sp: spark(D.git.prs_per_day, C.cx), note: (D.git.coverage?.commits ? '' : 'at least ') + fmtTok(D.git.commits) + ' commits' },
                      { title: 'COST PER PR', color: C.cl, v: D.git.usd_per_merged_pr == null ? 'n/a' : '$' + D.git.usd_per_merged_pr.toFixed(2), dl: withheld ? d('not compared') : D.git.coverage?.prs ? usageDelta(D.git.usd_per_pr_change_pct, false) : d('partial PR count'), sp: withheld ? d('n/a') : spark(D.git.usd_per_pr_per_day, C.cl), note: withheld ? 'partial usage' : '' });
    const wd = t.length === 4 ? 24 : 48;
    return row(t.map((x, i) => ({ title: x.title, color: x.color, w: i === t.length - 1 ? W - (wd + 1) * (t.length - 1) : wd, lines: [bold(w(x.v)), x.dl, x.sp, d(x.note || '7 days')] })));
  },

  LevelCard(D) {
    const g = D.game; const l = [bold(fg(C.gold, 'LEVEL ' + g.level)) + '  ' + bold(w(g.title.toUpperCase())), bar(g.xp, g.xp_next, 16, C.gold, C.go) + ' ' + m(g.xp.toLocaleString('en-US')) + d(' / ' + g.xp_next.toLocaleString('en-US') + ' XP'), '',
      fg(C.go, '◆') + ' ' + w(g.streak_days + '-day streak') + d('  ' + g.days_tracked + ' days tracked')];
    for (const b of g.personal_bests || []) l.push(...wrap(b, 20).map((line, i) =>
      (i ? '  ' : fg(C.gold, '★') + ' ' + w('personal best') + '  ') + d(line)));
    const un = (D.waste || []).reduce((s, x) => s + x.unused_usd, 0), risk = (D.waste || []).reduce((s, x) => s + (x.at_risk_usd || 0), 0), unread = wasteUnread(D).length, open = (D.waste || []).some(x => x.open);
    const badge = un ? 'Zero Waste badge  (' + usd(un) + ' away)' : risk ? 'Zero Waste badge  (' + usd(risk) + ' still open)' : unread ? 'Zero Waste badge  (not every plan measured)' : open ? 'Zero Waste badge  (week still open)' : 'Zero Waste badge earned';
    l.push('', ...(!(D.waste || []).length && !unread ? [d('badges unlock as weeks close')] : wrap(badge, 35).map((line, i) =>
      (i ? '  ' : fg(un || risk || unread || open ? C.track : C.cx, '■') + ' ') + (un || risk || unread || open ? d(line) : m(line)))));
    while (l.length < 9) l.splice(l.length - 1, 0, '');
    return box('YOU', l, 41, C.gold);
  },

  PlanRanking(D) {
    const ps = [...D.plans].sort((a, b) => b.usd_per_full_week - a.usd_per_full_week), mx = ps[0]?.usd_per_full_week;
    const l = ps.length ? ps.map((p, i) => bold(w(String(i + 1))) + ' ' + pad(fg(p.color, p.plan), 16) + lpad(bold(w(usd(p.usd_per_full_week))), 7) + ' ' + bar(p.usd_per_full_week, mx, 13, dark(p.color), p.color, false) + lpad(w(p.times_plan_price + '×'), 4) + ' ' + d(p.proof === 'floor' ? 'at least' : p.proof))
      : [m('No finished weekly limit in your logs yet.'), ...wrap('A plan is ranked once its weekly meter runs to the cap, or closes, inside the scanned days.', 52).map(d)];
    for (const p of ps.filter(p => p.has_unpriced)) l.push(m(p.plan + ' · ' + floorLabel(p)));
    l.push(...machineNotes(D).flatMap(t => wrap(t, 50).map((line, i) => (i ? '  ' : fg(C.gold, '! ')) + m(line))));
    while (l.length < (ps.length ? 7 : 9)) l.push('');
    if (ps.length) l.push(d('measured  meter + every machine on the account'), d('at least  gaps in machine, source or price coverage'));
    return box('WHICH PLAN GAVE MORE', l, 56, C.ink, '$ per full weekly limit');
  },

  Receipts(D) {
    if (!D.plans.length) return [];
    const k = D.plans.length, wd = Math.floor((W - (k - 1)) / k), n = wd - 4;
    return row(D.plans.map((p, i) => { const a = p.meter_from ?? 0, b = p.meter_to ?? 100, pre = Math.round(a / 100 * n), mid = Math.round((b - a) / 100 * n);
      const width = i === k - 1 ? W - (wd + 1) * (k - 1) : wd;
      const label = p.proof === 'floor' ? floorLabel(p) : p.proof;
      const [shortLabel, detail] = label.split(' · ');
      const fits = len(p.plan) + len(label) + 8 <= width;
      return { title: p.plan, color: p.color, right: fits ? label : shortLabel, w: width, lines: [
        fg(C.track, '█'.repeat(pre)) + bar(1, 1, mid, dark(p.color), p.color) + fg(C.track, '█'.repeat(Math.max(0, n - pre - mid))),
        m(p.meter), ...(!fits && detail ? wrap(detail, width - 4).map(m) : []), d('tokens ') + m(p.tokens), d('priced ') + w(usd(p.priced_usd)), d('scaled ') + m('÷ ' + p.fraction_of_week + ' weekly limits'),
        d('     = ') + bold(fg(p.color, usd(p.usd_per_full_week))) + d(' per week'), d('price  ') + m('÷ $' + p.plan_usd_per_week + ' plan') + d(' = ') + bold(w(p.times_plan_price + '×')),
        ...(D.plans.some(q => q.usd_per_full_week_all_machines) ? [p.usd_per_full_week_all_machines ? d('up to  ') + m(usd(p.usd_per_full_week_all_machines)) + d(' with unmetered') : '', p.usd_per_full_week_all_machines ? d('        machines (+' + usd(p.usd_per_full_week_all_machines - p.usd_per_full_week) + ')') : ''] : [])] }; }));
  },

  Heatmap(D, { plain } = {}) {      // plain: for the .md, which has no colour, the characters carry the value
    const cell = v => plain ? '·░▒▓█'[Math.ceil(v * 4)].repeat(2) : fg(v < .5 ? mix('#17171c', C.cl, v * 2) : mix(C.cl, C.pink, (v - .5) * 2), '██');
    const mx = Math.max(...D.heat.rows.flat()) || 1;
    const l = [d('     ' + [0, 3, 6, 9, 12, 15, 18, 21].map(h => pad(String(h).padStart(2, '0'), 6)).join(''))];
    D.heat.days.forEach((n, i) => l.push(m(n) + '  ' + D.heat.rows[i].map(v => cell(v / mx)).join('')));
    l.push(d('     less ') + [0, .25, .5, .75, 1].map(cell).join('') + d(' more') + m('   ' + D.heat.note));
    return box('WHEN YOU WORKED', l, 58, C.pink, 'output tokens per hour');
  },

  LimitTrend(D) {
    if (!D.plans.length) return box('DID THE LIMIT MOVE', [d('needs one finished week')], 39, C.cx, '', 9);
    const p = D.plans.find(x => (x.history || []).length > 1) || D.plans[0], cv = p.history, mx = Math.max(1, ...cv), l = [];
    for (let r = 4; r >= 0; r--) l.push(d(r === 4 ? lpad(usd(mx), 6) + ' ' : r === 0 ? '    $0 ' : '       ') + cv.map((v, i) => fg(i === cv.length - 1 ? p.color : mix(C.track, p.color, .6), ' ▁▂▃▄▅▆▇█'[Math.round(Math.max(0, Math.min(1, v / mx * 5 - r)) * 8)].repeat(3))).join(' '));
    l.push('');
    for (const q of D.plans) l.push(pad(fg(q.color, q.plan.replace(' AI', '')), 13) + bold(w(usd(q.usd_per_full_week))) + '  ' + (q.proof !== 'measured' ? d(floorLabel(q)) : q.change_vs_last_week_pct != null ? (q.change_vs_last_week_pct === 0 ? d('0%') : delta(q.change_vs_last_week_pct)) + d(' vs last') : d('no baseline')));
    return box('DID THE LIMIT MOVE', l, 39, C.cx, cv.length + ' weeks');
  },

  AllowanceHistory(D) {             // every plan, week by week: what one full weekly limit was worth, with gaps where no meter reading exists
    const N = 12, SL = 7, LEFT = 10, kk = n => n >= 10000 ? '$' + Math.round(n / 1000) + 'k' : n >= 1000 ? '$' + (n / 1000).toFixed(1) + 'k' : '$' + Math.round(n);
    if (!D.plans.length) return box('WEEKLY ALLOWANCE HISTORY', [d('needs one finished week')], W, C.cx, '');
    const l = [], today = Date.parse(D.week.to + 'T00:00:00Z');
    for (const p of D.plans) { const wk = p.weeks || (p.history || []).map((usd, i, a) => ({ weeks_ago: a.length - 1 - i, usd })), at = {}; for (const x of wk) if (x.weeks_ago < N) at[x.weeks_ago] = x.usd;
      const floors = new Set(wk.filter(x => x.proof === 'floor').map(x => x.weeks_ago));
      const mx = Math.max(1, ...Object.values(at)), n = Object.keys(at).length, floor = p.proof !== 'measured';
      l.push(fg(p.color, p.plan.replace(' AI', '')) + '  ' + d(floor ? 'this week: ' + floorLabel(p) + ' (floor)' : 'this week: measured'));
      const left = [d(n + (n === 1 ? ' week' : ' weeks')), '', ''];
      for (let r = 2; r >= 0; r--) { let row = pad(left[2 - r], LEFT); for (let a = N - 1; a >= 0; a--) { const v = at[a]; row += v == null ? d(r === 0 ? ' ·     ' : '       ') : fg(a === 0 ? p.color : mix(C.track, p.color, .6), ' ▁▂▃▄▅▆▇█'[Math.round(Math.max(0, Math.min(1, v / mx * 3 - r)) * 8)].repeat(4)) + '   '; } l.push(row); }
      let vals = pad('', LEFT); for (let a = N - 1; a >= 0; a--) vals += at[a] == null ? ' '.repeat(SL) : (a === 0 ? bold(w(pad((floor ? '≥' : '') + kk(at[a]), SL))) : m(pad((floors.has(a) ? '≥' : '') + kk(at[a]), SL))); l.push(vals, ''); }
    let ax = pad(d('week to'), LEFT); for (let a = N - 1; a >= 0; a--) ax += d(pad(new Date(today - a * 7 * 864e5).toISOString().slice(5, 10), SL)); l.push(ax);
    l.push(d('≥  at least (floor); ledger weeks carry no machine check'));
    l.push(d('·  no meter reading that week, so no weekly limit could be measured'));
    return box('WEEKLY ALLOWANCE HISTORY', l, W, C.cx, '$ per full weekly limit · weeks counted back from today');
  },

  Delivery(D) {                     // what the merged PRs were (title prefix), ranked; then features and their cost week by week, day by day, month by month
    const v = D.delivery; if (!v) return [];
    const covered = !!D.git?.coverage?.prs, withheld = usageCostWithheld(D);
    const KC = { feat: C.cx, fix: C.red, docs: C.cl, test: C.gold, other: C.ink3 }, kc = k => KC[k] || C.ink2, l = [], N = 12, SL = 6, kk = n => n == null ? '' : n >= 10000 ? '$' + Math.round(n / 1000) + 'k' : '$' + Math.round(n);
    if (!covered) l.push(d('PR / feature counts: at least · ratios use partial counts · no comparison'), '');
    const mxk = Math.max(1, ...v.kinds.map(x => x.prs));
    for (const x of v.kinds.slice(0, 6)) l.push(pad(fg(kc(x.kind), x.label), 14) + bar(x.prs, mxk, 26, kc(x.kind), kc(x.kind)) + lpad(bold(w((covered ? '' : 'at least ') + x.prs)), covered ? 6 : 15) + lpad(m(x.share_pct + '%'), 6) + '   ' + (covered ? delta(x.change_pct, x.kind !== 'fix') + d(' vs prev 7 d') : d('not compared')));
    const rest = v.kinds.slice(6).filter(x => x.prs); if (rest.length) l.push(d('+ ' + rest.map(x => `${x.label} ${covered ? '' : 'at least '}${x.prs}`).join(' · ')));
    l.push('', pad(m('cost per feature'), 18) + bold(w(v.usd_per_feature == null ? 'n/a' : '$' + v.usd_per_feature)) + '  ' + (withheld ? d('partial usage · not compared') : covered ? usageDelta(v.usd_per_feature_change_pct, false) : d('partial feature count · not compared')) + '      ' + m('fixes ') + w((v.fix_share_pct ?? 0) + '%') + m(' of PRs') + (withheld || !covered || v.fix_share_last_week_pct == null ? '' : d(` (${v.fix_share_last_week_pct}% the week before)`)), '');
    if (!covered) return box('DELIVERY', l, W, C.cx, 'title prefixes · shares of observed PRs');
    const at = {}; for (const x of v.weeks) at[x.weeks_ago] = x; const mf = Math.max(1, ...v.weeks.map(x => x.features)), mc = Math.max(1, ...v.weeks.map(x => x.usd_per_feature || 0));
    const cols = (name, get, mx, color) => { for (let r = 1; r >= 0; r--) { let row = pad(r === 1 ? m(name) : '', 18); for (let a = N - 1; a >= 0; a--) { const val = at[a] ? get(at[a]) : null; row += val == null ? (r === 0 ? d(' ·    ') : '      ') : fg(a === 0 ? color : mix(C.track, color, .6), ' ▁▂▃▄▅▆▇█'[Math.max(r === 0 ? 1 : 0, Math.round(Math.max(0, Math.min(1, val / mx * 2 - r)) * 8))].repeat(4)) + '  '; } l.push(row); } };
    const vals = (get, fmt) => { let row = pad('', 18); for (let a = N - 1; a >= 0; a--) { const val = at[a] ? get(at[a]) : null; row += val == null ? ' '.repeat(SL) : (a === 0 ? bold(w(pad(fmt(val), SL))) : m(pad(fmt(val), SL))); } l.push(row); };
    cols('features / week', x => x.features, mf, C.cx); vals(x => x.features, String);
    cols('$ per feature', x => x.usd_per_feature, mc, C.gold); vals(x => x.usd_per_feature, kk);
    const today = Date.parse(D.week.to + 'T00:00:00Z'); let ax = pad(d('week ending'), 18); for (let a = N - 1; a >= 0; a--) ax += d(pad(new Date(today - a * 7 * 864e5).toISOString().slice(5, 10), SL)); l.push(ax, '');
    l.push(pad(m('last 14 days'), 18) + spark(v.days.map(x => x.features), C.cx) + d(' features  ') + (v.days.some(x => x.usd_per_feature != null) ? spark(v.days.map(x => x.usd_per_feature || 0), C.gold) : d('n/a')) + d(' $ per feature  ') + spark(v.days.map(x => x.fixes), C.red) + d(' fixes'));
    const MO = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
    l.push(pad(m('by month'), 18) + v.months.slice(-3).map(x => w(MO[+x.month.slice(5) - 1]) + ' ' + fg(C.cx, x.features + ' feat') + (x.usd_per_feature == null ? '' : d(' · ') + fg(C.gold, '$' + x.usd_per_feature))).join(d('     ')));
    return box('DELIVERY', l, W, C.cx, `what your merged PRs were, from their title prefix · ${v.typed_pct ?? 0}% carry one`);
  },

  Events(D) {
    const ev = D.events || []; if (!ev.length) return box('EVENTS THIS WEEK', [d('No reset, limit change or launch on record for these 7 days.')], W, C.gold, 'core/events.csv');
    const l = [d(pad('Date', 12) + pad('Provider', 10) + pad('Type', 14) + 'What happened')];
    for (const e of ev) { const c = (D.plans.find(p => p.key === e.provider) || {}).color || C.ink2;
      l.push(m(pad(e.date, 12)) + fg(c, pad(e.provider, 10)) + (e.type === 'reset' ? bold(w(pad(e.type, 14))) : d(pad(e.type.replace('_', ' '), 14))) + w(e.title.slice(0, W - 42)) + (e.confidence !== 'high' ? d(' (' + e.confidence + ')') : '')); }
    return box('EVENTS THIS WEEK', l, W, C.gold, 'listed for context · not assumed used');
  },
  Months(D) {                       // grouped bars: one group per month, one bar per plan, height = API value used
    const ms = D.months || []; if (!ms.length) return [];
    const order = ['claude', 'codex', 'google'], keys = order.filter(k => ms.some(x => x.key === k)), all = [...new Set(ms.map(x => x.month))].sort();
    const inner = W - 4, axis = 7, n = Math.min(all.length, Math.max(1, Math.floor((inner - axis) / (keys.length * 6 + 3)))), months = all.slice(-n);
    const g = Math.floor((inner - axis) / n), slot = Math.min(9, Math.floor((g - 2) / keys.length)), bw = slot - 1, H = 8;
    const at = (mo, k) => ms.find(x => x.month === mo && x.key === k), max = Math.max(1, ...months.flatMap(mo => keys.map(k => (at(mo, k) || {}).api_usd_used || 0)));
    const short = v => v >= 9950 ? '$' + Math.round(v / 1000) + 'K' : v >= 1000 ? '$' + (v / 1000).toFixed(1) + 'K' : '$' + Math.round(v);
    const mid = (t, wd) => { const a = Math.max(0, Math.floor((wd - t.length) / 2)); return ' '.repeat(a) + t + ' '.repeat(Math.max(0, wd - a - t.length)); };
    const part = ' ▁▂▃▄▅▆▇█', lines = [];
    const color = k => (ms.find(x => x.key === k) || {}).color || C.ink2;
    lines.push(keys.map(k => fg(color(k), '■ ') + m((ms.find(x => x.key === k) || {}).plan)).join('   '));
    for (let r = H; r >= 0; r--) {             // row H is headroom for the tallest bar's label
      let line = d(lpad(r === H - 1 ? short(max) : r === 0 ? '$0' : '', axis - 1)) + ' ';
      for (const mo of months) { let cell = '';
        for (const k of keys) { const x = at(mo, k), v = x ? x.api_usd_used : 0, e = Math.max(x ? 1 : 0, Math.round(v / max * H * 8)), full = Math.floor(e / 8), rem = e % 8, top = full + (rem ? 1 : 0);
          if (r < full) cell += fg(color(k), '█'.repeat(bw)) + ' ';
          else if (r === full && rem) cell += fg(color(k), part[rem].repeat(bw)) + ' ';
          else if (r === top && x) cell += bold(w(mid((x.older_count_days ? '~' : x.has_unpriced === 1 ? '≥' : '') + short(v), slot)));
          else cell += ' '.repeat(slot); }
        line += cell + ' '.repeat(g - slot * keys.length); }
      lines.push(line);
    }
    lines.push(' '.repeat(axis) + months.map(mo => keys.map(k => { const x = at(mo, k); return x ? bold(fg(color(k), mid((x.older_count_days ? '~' : x.has_unpriced === 1 ? '≥' : '') + (x.used_times_plan_price >= 100 ? Math.round(x.used_times_plan_price) : x.used_times_plan_price) + '×', slot))) : ' '.repeat(slot); }).join('') + ' '.repeat(g - slot * keys.length)).join(''));
    lines.push(' '.repeat(axis) + months.map(mo => { const days = Math.max(...keys.map(k => (at(mo, k) || {}).days_tracked || 0)); return w(mo) + d(' · ' + days + ' days') + ' '.repeat(Math.max(0, g - mo.length - (' · ' + days + ' days').length)); }).join(''));
    if (ms.some(x => x.has_unpriced === 1 && !x.older_count_days)) lines.push(d('≥  at least · some model prices missing'));
    if (ms.some(x => x.older_count_days)) lines.push(d('~  older count · holds days saved before a later fix, not compared'));
    for (const note of savedDayNotes(D)) lines.push(...wrap(note, inner - 2).map((line, i) => (i ? '  ' : fg(C.gold, '! ')) + m(line)));
    return box('MONTH BY MONTH', lines, W, C.cx, "API value used · under each bar: × that plan's monthly price");
  },
  ModelMix(D) {                     // one row of bars per model, one bar per week, all on the same scale: no crossing lines
    const X = D.model_mix; if (!X || !X.series.length) return [];
    const n = X.weeks.length, part = ' ▁▂▃▄▅▆▇█', toolColor = { claude: C.cl, codex: C.cx, google: C.go, antigravity: C.go, alex: C.ink2, omp: C.pink, dsh: C.gold };
    const chg = s => s.change_pts == null ? d(s.share_pct.slice(0, -1).some(v => v) ? '    ' : ' new') : Math.abs(s.change_pts) < 0.5 ? d('   =') : s.change_pts > 0 ? fg(C.cx, lpad('▲' + Math.abs(s.change_pts).toFixed(0), 4)) : fg(C.red, lpad('▼' + Math.abs(s.change_pts).toFixed(0), 4));
    // two character rows per series = 16 levels; an empty week keeps a faint baseline so the grid stays readable
    const bars = (vals, max, color, cw, gap = 1) => { const top = [], bot = []; let tall = false; for (const v of vals) { const e = Math.round(Math.min(1, v / max) * 16), lo = Math.min(8, e), hi = Math.max(0, e - 8), bw = cw - gap; if (hi) tall = true;
        top.push((hi ? fg(color, part[hi].repeat(bw)) : ' '.repeat(bw)) + ' '.repeat(gap)); bot.push((lo ? fg(color, part[lo].repeat(bw)) : fg(C.track, '▁'.repeat(bw))) + ' '.repeat(gap)); } return [tall ? top.join('') : null, bot.join('')]; };
    const dates = (cw, lead) => { const idx = n <= 2 ? [...Array(n).keys()] : n <= 5 || n * cw < 30 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1];
      const wide = Math.max(n * cw, idx.reduce((s, i) => s + X.weeks[i].length + 2, -2));      // few weeks: the labels need more room than the bars
      const lab = Array(wide).fill(' '), put = (t, at) => { const a = Math.max(0, Math.min(wide - t.length, at)); for (let i = 0; i < t.length; i++) lab[a + i] = t[i]; };
      for (const i of idx) put(X.weeks[i], i === n - 1 ? wide : i * cw); return ' '.repeat(lead) + d(lab.join('')); };
    // a ranking: one horizontal bar per model for this week's share, most used first; the small bars beside it are the weeks before
    const wl = 62, wr = W - wl - 1, nameW = 17, barW = 18, now = s => s.share_pct[n - 1] || 0;
    const ranked = [...X.series].sort((a, b) => (!!a.models - !!b.models) || (now(b) - now(a)) || ((b.output_tokens || 0) - (a.output_tokens || 0)));
    const max = Math.max(1, ...ranked.map(now)), spark = (vals, color) => { const top = Math.max(1, ...vals); return vals.map(v => v > 0 ? fg(color, part[Math.max(1, Math.round(v / top * 8))]) : fg(C.track, '▁')).join(''); };
    const left = [d(pad('', nameW) + pad('this week', barW + 1) + lpad('share', 5) + lpad('Δ', 4) + '  ' + (n + ' weeks').slice(0, Math.max(n, 7)))];
    for (const s of ranked) { const color = s.tool ? toolColor[s.tool] || C.ink2 : '#8a8a93';
      left.push(pad(s.tool ? w(s.model.slice(0, nameW - 1)) : d(s.model.slice(0, nameW - 1)), nameW) + bar(now(s), max, barW, dark(color), color) + ' ' + bold(w(lpad(Math.round(now(s)) + '%', 5))) + chg(s) + '  ' + spark(s.share_pct, color)); }
    left.push('', d('bar: share of this week\'s output tokens · colour = tool'), d('small bars: the same share in each of the last ' + n + ' weeks'));
    const rest = X.series.find(s => s.models); if (rest) { const lim = wl - 4; let cur = 'smaller: ', out = []; for (const nm of rest.models) { if ((cur + nm).length + 1 > lim) { out.push(cur.replace(/, $/, '')); cur = '  '; if (out.length === 2) break; } cur += nm + ', '; }
      if (out.length < 2 && cur.trim()) out.push(cur.replace(/, $/, '')); for (const l of out) left.push(d(l)); }
    const cr = Math.max(1, Math.min(4, Math.floor((wr - 4 - 7 - 5) / n))), right = [dates(cr, 7)];
    for (const [label, s, color] of [['open', X.open, C.pink], ['closed', X.closed, C.cl]]) { const [t, b] = bars(s.share_pct, 100, color, cr, 0); if (t) right.push('', ' '.repeat(7) + t); right.push(pad(fg(color, label), 7) + b + bold(w(lpad(Math.round(s.share_pct[n - 1]) + '%', 5)))); }
    const un = unrecorded(X); if (un) right.push(d('model not recorded: ') + bold(w(un.text)), d('(neither open nor closed)'));
    const colW = 9, rowOf = (label, f) => d(pad(label, 13)) + lpad(f(X.open), colW) + lpad(f(X.closed), colW);
    right.push('', pad('', 13) + lpad(fg(C.pink, 'open'), colW) + lpad(fg(C.cl, 'closed'), colW), rowOf('vs last week', s => chg(s)), rowOf('output', s => m(fmtTok(s.output_tokens))), rowOf('API value', s => m(s.usd_per_m_output == null ? '·' : usd(s.api_usd))),
      rowOf('$ per M out', s => m(s.usd_per_m_output == null ? '·' : '$' + (s.usd_per_m_output >= 100 ? Math.round(s.usd_per_m_output) : s.usd_per_m_output))), '', d('open = open-weight models'), d('(DeepSeek, GLM, Kimi, Qwen…)'));
    return row([{ title: 'MODEL MIX', color: C.pink, right: 'most used first', w: wl, lines: left }, { title: 'OPEN vs CLOSED', color: C.pink, right: 'model weights', w: wr, lines: right }]);
  },
  WasteTable(D) {
    const l = [d(pad('Plan', 22) + lpad('Limit', 7) + '   ' + pad('You used', 21) + '   ' + lpad('Unused', 6) + '   Why')], unread = wasteUnread(D);
    if (!D.waste.length && !unread.length) return box('SUBSCRIPTION WASTE', [d('No account week closed in the last 7 days.')], W, C.red);
    for (const x of D.waste) { const c = (D.plans.find(p => x.account.startsWith(p.plan)) || {}).color || C.ink2;
      l.push(pad(fg(c, x.account), 22) + lpad(w(usd(x.limit_usd)), 7) + '   ' + bar(x.used_pct, 100, 16, dark(c), c) + ' ' + lpad(w(x.used_pct + '%'), 4) + '   ' + lpad(bold(fg(x.unused_usd ? C.red : C.ink3, usd(x.unused_usd))), 6) + '   ' + fg(x.unused_usd ? C.gold : x.open ? C.ink2 : C.ink3, x.why)); }
    for (const x of unread) l.push(pad(fg(x.color, x.name), 22) + lpad('', 7) + '   ' + pad(d('not measured'), 21) + '   ' + lpad('', 6) + '   ' + d(UNREAD));
    const un = D.waste.reduce((s, x) => s + x.unused_usd, 0);
    if (D.waste_hidden) l.push(d(D.waste_hidden + ' smaller account-weeks not shown'));
    if (D.waste.length) l.push(d(pad('Total unused', 22) + lpad('', 7) + '   ' + pad('', 21) + '   ') + lpad(bold(fg(un ? C.red : C.ink3, usd(un))), 6));
    return box('SUBSCRIPTION WASTE', l, W, C.red, 'unused allowance is not the provider\'s fault');
  },

  Summary: (D, p) => box('EXECUTIVE SUMMARY', wrap(p.text || '', W - 6).map(x => ital(w(x))), W, C.gold, p.by || ''),

  // free-form blocks for answers: the agent supplies labels and values, the harness draws them
  Chart(D, p) {
    const items = (p.items || []).slice(0, 12), mx = Math.max(...items.map(x => +x.value || 0), 0) || 1, lw = Math.min(26, Math.max(...items.map(x => String(x.label).length), 4)), bw = W - 4 - lw - 14;
    const val = v => (p.unit === '$' ? usd(v) : (+v).toLocaleString('en-US') + (p.unit && p.unit !== '$' ? p.unit : ''));
    const l = items.map(x => { const c = col(x.color, (D.plans.find(q => String(x.label).startsWith(q.plan)) || {}).color || C.cl); return pad(fg(c, clip(String(x.label), lw)), lw) + ' ' + bar(+x.value || 0, mx, bw, dark(c), c, false) + ' ' + lpad(bold(w(val(x.value))), 9) + (x.note ? ' ' + d(x.note) : ''); });
    if (p.note) l.push('', ...wrap(p.note, W - 6).map(d));
    return box(String(p.title || 'CHART').toUpperCase(), l, W, C.cl, p.subtitle || '');
  },
  Facts(D, p) {
    const it = (p.items || []).slice(0, 4); if (!it.length) return [];
    const wd = Math.floor((W - (it.length - 1)) / it.length);
    return row(it.map((x, i) => ({ title: String(x.label || '').toUpperCase(), color: col(x.color, [C.pink, C.gold, C.cx, C.cl][i % 4]), w: i === it.length - 1 ? W - (wd + 1) * (it.length - 1) : wd, lines: [bold(w(String(x.value ?? ''))), x.note ? m(String(x.note)) : ''] })));
  },
  Note: (D, p) => wrap(p.text || '', W - 2).map(x => ' ' + m(x)),
};
export const widths = { Verdict: W, Tiles: W, LevelCard: 41, PlanRanking: 56, Receipts: W, Heatmap: 58, LimitTrend: 39, AllowanceHistory: W, Delivery: W, WasteTable: W, Events: W, Months: W, ModelMix: W, Summary: W, Chart: W, Facts: W, Note: W };
