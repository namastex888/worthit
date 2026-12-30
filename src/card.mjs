import { floorLabel } from './evidence.mjs';
// The share card: one image made to be read in a feed. One headline number, one caption, up to four rows.
// cardSpec() turns the week's data into that shape per topic; cardHtml() draws it at 1600x900.
import { C, usd, usageCostWithheld, unrecorded, wasteUnread } from './draw.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { screenshotArgs } from './screenshot.mjs';

// Relative value ratios can exceed 1; bound only the terminal drawing, including NaN/Infinity.
export const barCells = (pct, w = 20) => Math.max(1, Math.round(Math.max(0, Math.min(1, pct || 0)) * w));

// One scale for every bar of a card: the largest value on it, so $6 beside $46 does not look equal. Shares of a whole keep theirs.
export const barScale = rows => Math.max(1, ...rows.map(r => r.pct).filter(Number.isFinite));

// Bound the output check to Chrome's card contract, without imposing a decoder
// or color format. Walk chunk lengths so a truncated body cannot masquerade as
// a complete PNG merely by containing the signature or the text "IEND".
export function validPng(bytes, expectedWidth = null, expectedHeight = null) {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return false;
  let offset = 8, hasData = false;
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset), end = offset + 12 + size;
    if (end > bytes.length) return false;
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== 'IHDR' || size !== 13) return false;
      const w = bytes.readUInt32BE(offset + 8), h = bytes.readUInt32BE(offset + 12);
      if (w <= 0 || h <= 0) return false;
      if (expectedWidth != null && w !== expectedWidth) return false;
      if (expectedHeight != null && h !== expectedHeight) return false;
    } else if (type === 'IHDR') return false;
    else if (type === 'IDAT' && size > 0) hasData = true;
    else if (type === 'IEND') return hasData && size === 0 && end === bytes.length;
    offset = end;
  }
  return false;
}
// A Chrome that failed can leave a well-formed file around a broken picture: every checksum has to be right, and the data has
// to unpack to every row the header names, each with a filter that exists.
export function decodes(bytes) {
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), depth = bytes[24], channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[bytes[25]], data = [];
  for (let at = 8, end; at + 12 <= bytes.length; at = end + 4) { end = at + 8 + bytes.readUInt32BE(at);
    if (crc32(bytes.subarray(at + 4, end)) !== bytes.readUInt32BE(end)) return false;
    if (bytes.toString('ascii', at + 4, at + 8) === 'IDAT') data.push(bytes.subarray(at + 8, end)); }
  const row = 1 + Math.ceil(width * channels * depth / 8), size = height * row;      // Chrome writes no interlaced pictures
  try { const rows = inflateSync(Buffer.concat(data), { maxOutputLength: size + 1 }); if (bytes[28] !== 0 || rows.length !== size) return false;
    for (let at = 0; at < size; at += row) if (rows[at] > 4) return false; return true; } catch { return false; }
}
const validCardPng = bytes => validPng(bytes, 1600, 900);

// A private headless profile never touches the person's browser session. Render
// to scratch first: a stale destination image must not count as a successful run.
export async function renderCardImage(spec, destination, { onRun = () => {} } = {}) {
  // Test-only executable seam; normal discovery remains fixed (never PATH).
  const chrome = process.env.WORTHIT_TEST_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(c => fs.existsSync(c));
  const failure = error => ({ image: null, error, note: null });
  if (!chrome) return failure('Chrome not found');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'worthit-card-'));
  try {
    const html = path.join(scratch, 'card.html'), png = path.join(scratch, 'card.png');
    fs.writeFileSync(html, cardHtml(spec));
    // Use filesystem time: isolated fixtures can freeze the JavaScript clock.
    const started = fs.statSync(html).mtimeMs;
    const result = await new Promise(resolve => {
      const child = spawn(chrome, [...screenshotArgs(path.join(scratch, 'profile')), '--force-device-scale-factor=1',
        '--window-size=1600,900', '--screenshot=' + png, 'file://' + html], { stdio: 'ignore' });
      child.on('spawn', onRun);      // only a Chrome that really started is reported
      let settled = false, timedOut = false;
      const settle = (code, signal, error = null) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        resolve({ code, signal, error, timedOut });
      };
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, 60000);
      child.on('error', error => settle(null, null, error));
      child.on('close', (code, signal) => settle(code, signal));
    });
    if (result.error) return failure(result.error.code === 'ENOENT' ? 'Chrome not found (ENOENT)' : `Chrome could not start (${result.error.code || result.error.message})`);
    const outcome = result.timedOut ? `Chrome killed after the 60 s timeout (${result.signal || 'exit ' + result.code})`
      : result.signal ? `Chrome terminated by ${result.signal}` : `Chrome exited ${result.code}`;
    if (!fs.existsSync(png)) return failure(`${outcome}: no PNG was written`);
    const stat = fs.lstatSync(png);
    if (!stat.isFile() || stat.mtimeMs < started || stat.size > 32 * 1024 * 1024 || !validCardPng(fs.readFileSync(png)))
      return failure(`${outcome}: render did not produce a fresh valid 1600x900 PNG`);
    const image = path.resolve(destination); fs.copyFileSync(png, image);
    return { image, error: null, note: result.code === 0 && !result.signal && !result.timedOut ? null : `${outcome} after writing a valid PNG; image accepted` };
  } catch (e) { return failure(`Chrome render failed: ${e.message}`); }
  finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const day = iso => { const t = new Date(iso + 'T00:00:00Z'); return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()}`; };
const measured = p => p.proof === 'measured';
const moved = p => !measured(p) ? { t: floorLabel(p), c: C.ink3 } : p.change_vs_last_week_pct == null ? { t: 'measured', c: C.ink3 }
  : p.change_vs_last_week_pct === 0 ? { t: '0% vs last week', c: C.ink3 }
  : { t: `${p.change_vs_last_week_pct >= 0 ? '▲' : '▼'} ${Math.abs(p.change_vs_last_week_pct)}% vs last week`, c: p.change_vs_last_week_pct >= 0 ? C.cx : C.red };
const proofLine = D => { const a = D.plans.filter(measured).map(p => p.plan), b = D.plans.filter(p => !measured(p)).map(p => p.plan);
  if (!D.plans.length) return '';
  if (!b.length) return 'every plan measured';
  if (!a.length) return 'every plan is a floor: at least this much';
  return [...(a.length ? [a.join(', ') + ' measured'] : []), ...(b.length ? [b.join(', ') + ' at least'] : [])].join(' · '); };

export const CARD_TOPICS = {
  allowance(D) { const ps = D.plans.slice().sort((a, b) => measured(b) - measured(a) || b.usd_per_full_week - a.usd_per_full_week), h = ps[0], mx = Math.max(...ps.map(p => p.usd_per_full_week)), mv = moved(h);
    return { eyebrow: 'Weekly AI allowance check', hero: usd(h.usd_per_full_week), color: h.color, cap: `of API-priced usage in one ${h.plan} weekly limit`, sub: mv.t, subColor: mv.c,
      rows: ps.map(p => ({ label: p.plan, pct: p.usd_per_full_week / (mx || 1), color: p.color, value: usd(p.usd_per_full_week), note: moved(p).t, ...(measured(p) && p.retirement_note ? { retirement_note: p.retirement_note } : {}) })) }; },
  value(D) { const p = D.plans.slice().sort((a, b) => b.times_plan_price - a.times_plan_price)[0];
    return { eyebrow: 'The receipt', hero: p.times_plan_price + '×', color: p.color, cap: `what I pay for ${p.plan}, back in API-priced usage`, sub: measured(p) ? 'measured from the plan\'s own meter' : floorLabel(p), subColor: C.ink3,
      rows: [{ label: 'one weekly limit', pct: 1, color: p.color, value: usd(p.usd_per_full_week), note: '', ...(measured(p) && p.retirement_note ? { retirement_note: p.retirement_note } : {}) }, { label: 'the plan, per week', pct: p.plan_usd_per_week / p.usd_per_full_week, color: C.ink3, value: usd(p.plan_usd_per_week), note: '' }] }; },
  ranking(D) { const ps = D.plans.slice().sort((a, b) => b.times_plan_price - a.times_plan_price), h = ps[0];
    return { eyebrow: 'Which AI plan gives more for its price', hero: h.times_plan_price + '×', color: h.color, cap: `${h.plan} gives the most for its price`, sub: 'API-priced usage in one weekly limit ÷ its price', subColor: C.ink3,
      rows: ps.map(p => ({ label: p.plan, pct: p.times_plan_price / (h.times_plan_price || 1), color: p.color, value: p.times_plan_price + '×', note: usd(p.usd_per_full_week) + (measured(p) ? ' measured' : ' ' + floorLabel(p)), ...(measured(p) && p.retirement_note ? { retirement_note: p.retirement_note } : {}) })) }; },
  // usage whose model was not recorded is neither open nor closed; with any of it, closed is its own share (#212)
  open(D) { const o = D.model_mix.open, c = D.model_mix.closed, n = o.share_pct.length - 1, s = Math.round(o.share_pct[n]), un = unrecorded(D.model_mix), k = un ? Math.round(c.share_pct[n]) : 100 - s, ch = o.change_pts;
    return { eyebrow: 'Open vs closed models', hero: s + '%', color: C.cx, cap: 'of my AI coding output ran on open models', sub: ch == null || Math.abs(ch) < 0.5 ? 'this week' : `${ch > 0 ? '▲' : '▼'} ${Math.abs(Math.round(ch))} pts vs last week`, subColor: C.ink3,
      rows: [{ label: 'open models', pct: s / 100, color: C.cx, value: s + '%', note: o.usd_per_m_output == null ? '' : `$${o.usd_per_m_output} per M output` }, { label: 'closed models', pct: k / 100, color: C.cl, value: k + '%', note: c.usd_per_m_output == null ? '' : `$${c.usd_per_m_output} per M output` },
        ...(un ? [{ label: 'model not recorded', pct: un.pct / 100, color: C.ink3, value: un.text, note: 'neither open nor closed' }] : [])] }; },
  models(D) { const n = D.model_mix.weeks.length - 1, top = D.model_mix.series.filter(x => !x.models).sort((a, b) => b.share_pct[n] - a.share_pct[n]).slice(0, 4), h = top[0], col = x => x.open == null ? C.ink3 : x.open ? C.cx : C.cl;
    return { eyebrow: 'My model mix this week', hero: Math.round(h.share_pct[n]) + '%', color: col(h), cap: h.open == null ? 'of my output tokens had no model recorded' : `of my output tokens came from ${h.model}`, sub: 'most used first', subColor: C.ink3,
      rows: top.map(x => ({ label: x.model, pct: x.share_pct[n] / h.share_pct[n], color: col(x), value: Math.round(x.share_pct[n]) + '%', note: x.open == null ? 'model not recorded' : x.open ? 'open' : 'closed' })) }; },
  delivery(D) { const v = D.delivery, withheld = usageCostWithheld(D);
    if (!v || (v.usd_per_feature == null && !(v.features >= 5 && withheld))) return cardSpec('allowance', D);
    const covered = !!D.git?.coverage?.prs;
    const ws = v.weeks.filter(x => x.usd_per_feature != null && (covered || x.weeks_ago === 0)).slice(-4), mx = Math.max(1, ...ws.map(x => x.usd_per_feature)), ch = covered && !withheld ? v.usd_per_feature_change_pct : null, md = iso => { const t = new Date(iso + 'T00:00:00Z'); return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`; };
    return { eyebrow: 'What a shipped feature costs me in AI', hero: withheld ? 'n/a' : '$' + v.usd_per_feature, color: C.gold, cap: `of API-priced AI usage per feature merged this week`, sub: !covered ? `at least ${v.features} features · partial count` : ch == null ? `${v.features} features this week` : `${ch === 0 ? '' : ch > 0 ? '▲ ' : '▼ '}${Math.abs(ch)}% vs last week`, subColor: ch == null || ch === 0 ? C.ink3 : ch > 0 ? C.red : C.cx,
      rows: withheld ? [{ label: 'features merged', pct: null, color: C.cx, value: `${covered ? '' : 'at least '}${v.features}`, note: '' }] : ws.map(x => ({ label: 'week to ' + md(x.to), pct: x.usd_per_feature / mx, color: x.weeks_ago === 0 ? C.gold : C.ink2, value: '$' + x.usd_per_feature, note: `${covered ? '' : 'at least '}${x.features} features` })),
      foot: (withheld ? 'partial usage; not compared · ' : '') + (covered ? '' : 'cost uses a partial feature count; not compared · ') + 'a feature = a merged PR titled feat:' }; },
  waste(D) { const unread = wasteUnread(D), un = D.waste.reduce((a, x) => a + (x.unused_usd || 0), 0), risk = D.waste.reduce((a, x) => a + (x.at_risk_usd || 0), 0), color = name => (D.plans.find(p => name.startsWith(p.plan.split(' ')[0])) || {}).color || C.ink2;
    return { eyebrow: 'AI allowance I paid for and did not use', hero: D.waste.length ? usd(un) : 'n/a', color: un ? C.red : D.waste.length ? C.cx : C.ink3, cap: un ? 'of weekly allowance left unused last week' : !D.waste.length ? 'no reading proves how much was used' : unread.length ? 'unused in the limits with a reading' : D.waste.some(x => x.open) ? 'unused so far: a week is still open' : 'unused: every weekly limit was spent', sub: risk ? `${usd(risk)} more still open before the reset` : '', subColor: C.gold,
      rows: [...D.waste.slice().sort((a, b) => (b.unused_usd || 0) - (a.unused_usd || 0)).slice(0, 4).map(x => ({ label: x.account, pct: x.used_pct / 100, color: color(x.account), value: x.used_pct + '% used', note: x.unused_usd ? usd(x.unused_usd) + ' unused' : x.why || '' })),
        ...unread.map(x => ({ label: x.name, pct: null, color: x.color, value: D.waste.length ? 'n/a' : 'not measured', note: 'not measured: no reading proves it' }))],
      foot: (unread.length && D.plans.length ? 'limit values: ' : '') + proofLine(D) }; },
};

export function deliveryText(D) {
  const v = D.delivery, covered = !!D.git?.coverage?.prs, withheld = usageCostWithheld(D), ch = covered && !withheld ? v.usd_per_feature_change_pct : null;
  return `what does a shipped feature cost you in ai? mine this week: ${withheld ? 'n/a (partial usage; not compared)' : '$' + v.usd_per_feature + ' each'}${ch == null ? '' : ` (${ch === 0 ? '' : ch > 0 ? '▲' : '▼'}${Math.abs(ch)}% vs last week)`}.. ${covered ? '' : 'at least '}${v.features} features merged, ${v.fix_share_pct}% of my ${covered ? '' : 'observed '}prs were fixes.${covered ? '' : ' cost uses a partial feature count; not compared.'} priced at api rates from my local logs + git: npx worthit`;
}

export const cardSpec = (key, D) => {
  if (!D.plans.length && ['allowance', 'value', 'ranking'].includes(key)) throw new Error('no allowance data for this week');
  if (key === 'open' ? !D.model_mix : key === 'models' && !D.model_mix?.series.some(x => !x.models)) throw new Error('no model data for this week');
  return { foot: '', ...CARD_TOPICS[key](D), date: '7 days to ' + day(D.week.to) };
};
// a card the person's agent described: one number, what it is, and up to four facts (no bars)
export const customSpec = (D, title, j) => ({ eyebrow: title.slice(0, 46), hero: String(j.headline).slice(0, 9), color: C.pink, cap: String(j.caption || '').slice(0, 64), sub: '', subColor: C.ink3, foot: '', plain: true,
  rows: (j.facts || []).slice(0, 4).map(f => ({ label: String(f.label).slice(0, 26), pct: null, color: C.ink2, value: String(f.value).slice(0, 16), note: '' })), date: '7 days to ' + day(D.week.to) });

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function cardHtml(s) {
  const heroSize = s.hero.length > 7 ? 150 : s.hero.length > 5 ? 180 : 210, bars = s.rows.some(r => r.pct != null), scale = barScale(s.rows);
  const rows = s.rows.map(r => `<div class="row${bars ? '' : ' nobar'}"><span class="label" style="color:${r.color}">${esc(r.label)}</span>`
    + (bars ? `<span class="track">${r.pct == null ? '' : `<span class="fill" style="width:${Math.max(1.5, Math.min(100, r.pct / scale * 100)).toFixed(1)}%;background:${r.color}"></span>`}</span>` : '<span class="dots"></span>')
    + `<span class="value">${esc(r.value)}</span>${bars ? `<span class="note">${esc(r.note)}</span>` : ''}${r.retirement_note ? `<span class="retirement">${esc(r.retirement_note)}</span>` : ''}</div>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1600px;height:900px;background:#0a0a0c;color:${C.ink};font-family:"SF Mono",ui-monospace,Menlo,Consolas,"DejaVu Sans Mono",monospace;-webkit-font-smoothing:antialiased}
body{display:flex;flex-direction:column;padding:60px 76px 56px}
.top{display:flex;justify-content:space-between;align-items:baseline}
.mark{font-size:44px;font-weight:800;letter-spacing:.14em;background:linear-gradient(90deg,${C.cl},${C.pink} 55%,${C.go});-webkit-background-clip:text;background-clip:text;color:transparent}
.date{font-size:28px;color:${C.ink3}}
.eyebrow{margin-top:44px;font-size:34px;letter-spacing:.1em;text-transform:uppercase;color:${C.ink2}}
.hero{display:flex;align-items:center;gap:52px;margin-top:10px}
.num{font-size:${heroSize}px;font-weight:800;line-height:1.05;letter-spacing:-.03em;color:${s.color};white-space:nowrap}
.cap{font-size:44px;line-height:1.22;color:${C.ink};max-width:780px}
.sub{margin-top:14px;font-size:34px;white-space:nowrap;color:${s.subColor}}
.rows{margin-top:auto;display:flex;flex-direction:column;gap:${s.rows.length > 3 ? 16 : 26}px}
.row{display:grid;grid-template-columns:460px 1fr 220px 370px;column-gap:26px;align-items:center;font-size:38px}
.row.nobar{grid-template-columns:auto 1fr auto}
.label{white-space:nowrap;overflow:hidden}
.track{height:42px;border-radius:7px;background:${C.track};overflow:hidden;display:block}
.fill{display:block;height:100%;border-radius:7px}
.dots{border-bottom:3px dotted ${C.line};height:20px}
.value{font-weight:800;text-align:right;white-space:nowrap}
.note{font-size:30px;color:${C.ink3};line-height:1.15;overflow-wrap:anywhere}
.retirement{grid-column:1/-1;font-size:26px;line-height:1.3;color:${C.ink3};overflow-wrap:anywhere}
.foot{margin-top:36px;padding-top:28px;border-top:2px solid ${C.line};display:flex;justify-content:space-between;align-items:center}
.src{font-size:27px;color:${C.ink3};line-height:1.4}
.cmd{font-size:30px;color:${C.ink3};white-space:nowrap}
.cmd b{font-size:46px;color:${C.ink};margin-left:18px;padding:8px 26px;border:3px solid ${C.line};border-radius:14px}
</style>
<div class="top"><span class="mark">WORTHIT</span><span class="date">${esc(s.date)}</span></div>
<div class="eyebrow">${esc(s.eyebrow)}</div>
<div class="hero"><div class="num">${esc(s.hero)}</div><div><div class="cap">${esc(s.cap)}</div>${s.sub ? `<div class="sub">${esc(s.sub)}</div>` : ''}</div></div>
<div class="rows">${rows}</div>
<div class="foot"><div class="src">priced at API list rates, from my own local logs${s.foot ? '<br>' + esc(s.foot) : ''}</div><div class="cmd">measure yours<b>npx worthit</b></div></div>`;
}
