#!/usr/bin/env python3
"""Weekly per-account quota report for Claude Code and Codex, priced at API list rates.

Usage: python3 weekly.py <run dir with one <host>.json per machine from extract_usage.py>

Codex  : every token record carries its weekly window (resets_at) and the meter %, and every
         session carries the login (creator user|account). One window = one account-week.
Claude : no log names the account a request used, and switches swap accounts under the same
         login label. The meter log (claude-limits.jsonl) is the identity: all sessions on one
         account read the same rising %, so readings are grouped into "stints" (one account,
         one stretch). Tokens follow the session's readings. Machines without the meter log are
         joined to a stint only when they hit the cap at the same moment with the same reset.
"""
import sys, os, json, glob, time, calendar, statistics, math
from collections import defaultdict, Counter
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scan_result import read_scan, diagnostics, normalize_alex_bridges
from pricing import price, model_id, agy_model, fit_meter_prices, meter_price

D = os.path.dirname(os.path.abspath(__file__))
OUT = os.environ.get('WORTHIT_OUT') or D     # where weeks/<date>/report.json and the ledger go
RUN = os.path.abspath(sys.argv[1])
PR = json.load(open(os.path.join(D, 'prices.json')))
NOW = time.time()
WEEK = 7 * 86400
week_lo = NOW - WEEK

def ep(t):
    t = t[:19] + ':00:00'[len(t[:19]) - 13:] if len(t[:19]) < 19 else t[:19]
    return calendar.timegm(time.strptime(t, '%Y-%m-%dT%H:%M:%S'))
def iso(e): return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(e))
def hr(e): return time.strftime('%Y-%m-%dT%H', time.gmtime(e))

# ---------------------------------------------------------------- load, dedupe across hosts

hosts, B, M, E, S, R, ACC, MU = {}, [], [], [], [], [], {}, {}
for p in sorted(glob.glob(os.path.join(RUN, '*.json'))):
    r = read_scan(p, saved_only=True)
    normalize_alex_bridges(r)
    h = r['host'] if r.get('host') is not None else os.path.basename(p)[:-5]
    st = r.get('stats') or {}
    hosts[h] = {'ssh_alias': os.path.basename(p)[:-5], 'since': r['since'], **diagnostics(r),
                'meter_log_readings': len(r.get('meter_readings') or []),
                'claude_messages': st.get('claude_messages', 0), 'codex_files': st.get('codex_files', 0),
                'agy_files': st.get('agy_files', 0)}
    optional = st.get('optional_config_errors')
    if isinstance(optional, dict):
        hosts[h]['optional_config_errors'] = {kind: count for kind, count in optional.items()
                                               if kind in ('invalid_config', 'permission_denied', 'read_failed')
                                               and type(count) is int and count > 0}
    # Antigravity's summaries database only names folders: its problems limit project attribution, never usage proof.
    project = st.get('project_attribution_warnings')
    if isinstance(project, dict):
        hosts[h]['project_attribution_warnings'] = {kind: count for kind, count in project.items()
                                                    if kind in ('missing_file', 'missing_table', 'unknown_layout', 'permission_denied', 'database_locked', 'read_failed')
                                                    and type(count) is int and count > 0}
    ACC[h] = r.get('accounts') or {}
    for b in r['buckets']: b['host'] = h; B.append(b)
    for m in r.get('meters') or []: m['host'] = h; M.append(m)
    for e in r.get('events') or []: e['host'] = h; E.append(e)
    for s in r.get('sessions') or []: s['host'] = h; S.append(s)
    for x in r.get('meter_usage') or []: MU.setdefault(x[0], x)      # the same row can come from two machines' stores: keep one
    for x in r.get('meter_readings') or []:
        R.append(dict(zip(r['meter_fields'], x), host=h))

best = {}
for s in S:
    k = (s['provider'], s['id'])
    if k not in best or s['tokens'] > best[k]['tokens']: best[k] = s
dup_sessions = sum(1 for s in S if best[(s['provider'], s['id'])] is not s)
B = [b for b in B if best.get((b['provider'], b['session']), {'host': b['host']})['host'] == b['host']]
SI = {(s['provider'], s['id']): s for s in best.values()}
E = list({(e['provider'], e.get('session'), e.get('ts'), e.get('text')): e for e in E}.values())
R = sorted({(x['ts'], x['session']): x for x in R}.values(), key=lambda x: x['ts'])

# ---------------------------------------------------------------- prices
unpriced = Counter()
unpriced_by_provider = Counter()
for b in B:
    if b['provider'] == 'antigravity': b['model'] = agy_model(b['model'])
    row_unpriced = Counter()
    b['usd'] = price(b, PR, row_unpriced)
    unpriced.update(row_unpriced)
    b['unpriced'] = bool(row_unpriced)
    b['unpriced_output'] = sum(row_unpriced.values())
    if b['unpriced']:
        unpriced_by_provider[b['provider']] += b['unpriced_output']

def summ(rows):
    t = defaultdict(int); mix = defaultdict(float); usd = sum(b['usd'] for b in rows); unpriced_only = set()
    for b in rows:
        mix[b['model'] or '?'] += b['usd']
        if b.get('unpriced'): unpriced_only.add(b['model'] or '?')   # no priced dollars: left out of the dollar mix, not a 0% share (#212)
        for f in ('input_uncached', 'cache_read', 'cache_write', 'output', 'reasoning', 'requests'):
            t[f] += b.get(f, 0) + b.get('lc_' + f, 0)
        t['lc'] += b.get('lc_input_uncached', 0) + b.get('lc_cache_read', 0)
    return {'api_usd': round(usd, 2), 'output_tokens': t['output'], 'reasoning_tokens': t['reasoning'],
            'cached_input_tokens': t['cache_read'], 'fresh_input_tokens': t['input_uncached'], 'cache_write_tokens': t['cache_write'],
            'long_context_input_tokens': t['lc'], 'requests': t['requests'], 'sessions': len({b['session'] for b in rows}),
            'hosts': sorted({b['host'] for b in rows}),
            'unpriced_output_tokens': sum(b.get('unpriced_output', 0) for b in rows),
            'has_unpriced': any(b.get('unpriced') for b in rows),
            'model_mix_by_usd': {k: round(v / usd, 3) for k, v in sorted(((k, v) for k, v in mix.items() if v > 0 or k not in unpriced_only), key=lambda kv: -kv[1])[:4]} if usd else {}}

# ---------------------------------------------------------------- Codex: one window = one account-week
CX = [b for b in B if b['provider'] == 'codex']
prim = [m for m in M if m['slot'] == 'primary' and m.get('resets_at')]
rs = sorted({m['resets_at'] for m in prim} | {int(b['account']) for b in CX if b['account'] not in ('None', None)})
groups = []
for r_ in rs:
    if groups and r_ - groups[-1][-1] < 120: groups[-1].append(r_)
    else: groups.append([r_])
gid = {r_: i for i, g in enumerate(groups) for r_ in g}
rows_by = defaultdict(list); unmetered = []
for b in CX:
    if b['account'] in ('None', None): unmetered.append(b)
    else: rows_by[gid[int(b['account'])]].append(b)
codex_weeks = []
for i, g in enumerate(groups):
    rows = rows_by.get(i, [])
    ms = sorted((m for m in prim if m['resets_at'] in g), key=lambda m: m['hour'])
    if not rows or not ms: continue
    reset = max(g)
    first_hour = ms[0]['hour']; first_pct = min(m['used_min'] or 0 for m in ms if m['hour'] == first_hour)
    peak = max(m['used_max'] or 0 for m in ms); peak_hour = min(m['hour'] for m in ms if (m['used_max'] or 0) == peak)
    login = Counter()
    for b in rows: login[b.get('login') or 'unknown'] += b['usd']
    acct = login.most_common(1)[0][0]
    upto = summ([b for b in rows if b['hour'] <= peak_hour])
    delta = peak - first_pct
    w = {'provider': 'codex', 'account': acct, 'account_share': round(login[acct] / (sum(login.values()) or 1), 3),
         'window_start': iso(reset - WEEK), 'window_reset': iso(reset), 'first_use': first_hour, 'meter_start_pct': first_pct,
         'meter_end_pct': peak, 'meter_end_hour': peak_hour, 'capped': peak >= 99,
         'status': 'capped' if peak >= 99 else ('closed' if reset < NOW else 'open'),
         'hours': round((ep(peak_hour) - ep(first_hour)) / 3600 + 1), 'plan': Counter(str(m.get('plan_type')) for m in ms).most_common(1)[0][0],
         'measured': upto, 'tokens_whole_window_usd': round(sum(b['usd'] for b in rows), 2)}
    w['quality'] = 'clean' if first_pct <= 5 and delta >= 50 else ('partial' if delta >= 15 else 'too_small')
    if delta >= 15: w['usd_per_full_week'] = round(upto['api_usd'] / (delta / 100.0))
    codex_weeks.append(w)
codex_weeks.sort(key=lambda w: w['first_use'])
overlaps = []
by_acct = defaultdict(list)
for w in codex_weeks:
    if w['measured']['api_usd'] > 20: by_acct[w['account']].append(w)
for a, ws in by_acct.items():
    for x, y in zip(ws, ws[1:]):
        if ep(y['first_use']) < ep(x['window_reset']) - 3600:
            overlaps.append({'account': a, 'week_a': x['window_reset'], 'week_b_first_use': y['first_use']})

# ---------------------------------------------------------------- Claude: meter stints
fresh, last = [], {}
for x in R:
    if x.get('week_pct') is None or not x.get('week_reset'): continue
    k = (x['week_pct'], x['week_reset'])
    x['fresh'] = last.get(x['session']) != k
    last[x['session']] = k
    if x['fresh']: fresh.append(x)
stints, pending = [], []
def add(s, x):
    s['hi'] = max(s['hi'], x['week_pct']); s['last'] = x['ts']; s['t_last'] = ep(x['ts']); s['n'] += 1; s['pts'].append((ep(x['ts']), x['week_pct']))
    s['sessions'].add(x['session']); s['hosts'].add(x['host']); s['labels'][x.get('label')] += 1
    if x['week_pct'] >= 99 and not s['cap_ts']: s['cap_ts'] = x['ts']
    x['stint'] = s['id']
mains, pend = {}, defaultdict(list)   # one active account per login folder at a time: the line most of its sessions agree on
for x in fresh:
    t = ep(x['ts']); pct = x['week_pct']; key = (x['host'], x.get('label')); main = mains.get(key)
    if main and main['reset'] == x['week_reset']:
        gap_h = (t - main['t_last']) / 3600
        if main['hi'] - 4 <= pct <= main['hi'] + 8 + 15 * gap_h:
            add(main, x); continue
    # a switch only when 3 sessions agree on a new level within 10 minutes; anything else is an idle session's old value
    pending = pend[key] = [q for q in pend[key] if t - ep(q['ts']) <= 600] + [x]
    grp = sorted((q for q in pending if q['week_reset'] == x['week_reset'] and abs(q['week_pct'] - pct) <= 4), key=lambda q: q['ts'])
    if len({q['session'] for q in grp}) >= 3:
        main = mains[key] = {'id': len(stints), 'reset': x['week_reset'], 'lo': min(q['week_pct'] for q in grp), 'hi': 0, 'first': grp[0]['ts'],
                'last': grp[0]['ts'], 't_last': ep(grp[0]['ts']), 'n': 0, 'sessions': set(), 'hosts': set(), 'labels': Counter(), 'cap_ts': None, 'pts': []}
        stints.append(main)
        for q in grp: add(main, q); pending.remove(q)
valid = {s['id'] for s in stints if s['n'] >= 5 and len(s['sessions']) >= 2}
# One account used from two machines draws the same meter line on both. Counted as two stretches, each would hold only its own machine's
# requests but the full meter movement, which halves the value. Lines on different machines with the same reset that agree within 3 points
# while they overlap are one stretch. (Lines on the same machine are never merged: two accounts can share a reset time.)
canon = {}
def _at(s, t):
    v = None
    for tt, pc in s['pts']:
        if tt <= t: v = pc
        else: break
    return v
def _same_line(a, b):
    if a['reset'] != b['reset'] or (a['hosts'] & b['hosts']) or not a['pts'] or not b['pts']: return False
    lo, hi = max(a['pts'][0][0], b['pts'][0][0]), min(a['pts'][-1][0], b['pts'][-1][0])
    if hi - lo < 600: return False
    ds = [abs(pc - _at(b, t)) for t, pc in a['pts'] if lo <= t <= hi and _at(b, t) is not None]
    return len(ds) >= 3 and statistics.median(ds) <= 3
for s in stints: s['pts'].sort()
_live = sorted((s for s in stints if s['id'] in valid), key=lambda s: s['first'])
_merged = True
while _merged:
    _merged = False
    for i, a in enumerate(_live):
        for b in _live[i + 1:]:
            if _same_line(a, b):
                a['pts'] = sorted(a['pts'] + b['pts']); a['hi'] = max(a['hi'], b['hi']); a['lo'] = min(a['lo'], b['lo']) if b['first'] < a['first'] else a['lo']
                a['first'] = min(a['first'], b['first']); a['last'] = max(a['last'], b['last']); a['t_last'] = max(a['t_last'], b['t_last']); a['n'] += b['n']
                a['sessions'] |= b['sessions']; a['hosts'] |= b['hosts']; a['labels'] += b['labels']; a['cap_ts'] = min([c for c in (a['cap_ts'], b['cap_ts']) if c], default=None)
                canon[b['id']] = a['id']; valid.discard(b['id']); _live.remove(b); _merged = True; break
        if _merged: break
def _canon(i):
    while i in canon: i = canon[i]
    return i
# lines are never merged: two accounts can share a reset time (seen 12 Nov: 89% -> 39% -> 100% -> 0%, all resetting Sun 12:00)
# session timeline: (t, stint) from every reading (repeats inherit the stint of their fresh reading)
tl = defaultdict(list); cur = {}
for x in R:
    if x.get('week_pct') is None: continue
    if x.get('fresh'): cur[x['session']] = _canon(x.get('stint'))
    sid = cur.get(x['session'])
    if sid in valid: tl[x['session']].append((ep(x['ts']), sid))
CL = [b for b in B if b['provider'] == 'claude']
assign = {}
for b in CL:
    obs = tl.get(b['session'])
    if not obs: continue
    h0 = ep(b['hour'] + ':00:00'); h1 = h0 + 3600
    inh = [sid for t, sid in obs if h0 <= t < h1]
    if inh: assign[id(b)] = (Counter(inh).most_common(1)[0][0], 'meter'); continue
    near = min(obs, key=lambda o: abs(o[0] - (h0 + 1800)))
    if abs(near[0] - (h0 + 1800)) <= 5400: assign[id(b)] = (near[1], 'meter_nearby')
# machines without the meter log: join a stint when they hit the weekly cap at the same moment, same reset
caps = [e for e in E if e['provider'] == 'claude' and (e.get('limit_type') or '').startswith('seven_day') and e.get('resets_at')]
no_known_account = (None, '', 'unknown', 'unattributed')
by_sess, by_host = defaultdict(list), defaultdict(list)
for b in CL:
    by_sess[b['session']].append(b)
    by_host[b['host']].append(b)
joined = defaultdict(set)
for s in stints:
    if s['id'] not in valid or not s['cap_ts']: continue
    tc = ep(s['cap_ts'])
    for e in caps:
        if abs(e['resets_at'] - s['reset']) <= 60 and tc - 1200 <= ep(e['ts']) <= tc + 1800:
            joined[s['id']].add(e['host'])
            prev = max((c['ts'] for c in caps if c['host'] == e['host'] and abs(c['resets_at'] - s['reset']) > 60 and c['ts'] < e['ts']), default='')
            lo, hi = max(s['first'], prev)[:13], e['ts'][:13]
            # The boundary hours can contain usage before or after a login switch.
            window = [b for b in by_host[e['host']] if lo <= b['hour'] <= hi]
            accounts = {b.get('account') for b in window if lo < b['hour'] < hi}
            accounts.add(e.get('account'))
            accounts.difference_update(no_known_account)
            if len(accounts) == 1:
                eligible_accounts = accounts.union(no_known_account)
                for b in window:
                    if b.get('account') in eligible_accounts and id(b) not in assign:
                        assign[id(b)] = (s['id'], 'cap_match_host')
            for b in by_sess.get(e['session'], []):
                if s['first'][:13] <= b['hour'] <= e['ts'][:13] and id(b) not in assign: assign[id(b)] = (s['id'], 'cap_match')
claude_stints = []
first_reading = {}
for x in R: first_reading.setdefault(x['host'], x['ts'][:13])   # a machine counts as logged only from its first reading
for s in stints:
    if s['id'] not in valid: continue
    rows = [b for b in CL if assign.get(id(b), (None,))[0] == s['id']]
    lo_h, hi_h = s['first'][:13], (s['cap_ts'] or s['last'])[:13]
    rows = [b for b in rows if lo_h <= b['hour'] <= hi_h]
    other = [b for b in CL if lo_h <= b['hour'] <= hi_h and id(b) not in assign and first_reading.get(b['host'], '9') > b['hour']]
    delta = s['hi'] - s['lo']
    m = summ(rows)
    m_low = summ([b for b in rows if assign[id(b)][1] in ('meter', 'meter_nearby', 'cap_match')])
    st = {'provider': 'claude', 'stint': s['id'], 'login_label': s['labels'].most_common(1)[0][0], 'window_reset': iso(s['reset']),
          'start': s['first'], 'end': s['cap_ts'] or s['last'], 'meter_start_pct': s['lo'], 'meter_end_pct': s['hi'], 'capped': bool(s['cap_ts']),
          'hours': round((ep(s['cap_ts'] or s['last']) - ep(s['first'])) / 3600, 1), 'logged_hosts': sorted(s['hosts']),
          'joined_by_cap_match': sorted(joined.get(s['id'], ())), 'measured': m,
          'unlogged_usage_same_period_usd': round(sum(b['usd'] for b in other), 2), 'plan': 'Claude Ultra'}
    if delta >= 15:
        st['usd_per_full_week'] = round(m['api_usd'] / (delta / 100.0))
        st['usd_per_full_week_low'] = round(m_low['api_usd'] / (delta / 100.0))   # only sessions seen on the meter or capped with it
    unlogged = st['unlogged_usage_same_period_usd']
    if st['joined_by_cap_match']:
        # Both amounts are in cents of precision. Equality at 10% is partial.
        sufficiently_logged = unlogged == 0 or round(10 * unlogged, 2) < m['api_usd']
    else:
        sufficiently_logged = unlogged < 0.1 * max(m['api_usd'], 1)
    st['quality'] = ('clean' if delta >= 40 and sufficiently_logged
                     else 'partial' if delta >= 15 else 'too_small')
    claude_stints.append(st)
claude_stints.sort(key=lambda s: s['start'])

if not any('since' in v for v in hosts.values()): sys.exit('no scan files: read_failed')
# A B-stage saved-only envelope without a saved answer has unknown coverage.
since = max((v['since'] for v in hosts.values() if isinstance(v.get('since'), str)), default=iso(NOW))
# ---------------------------------------------------------------- Google (Antigravity): caps are the meter (a cap = 100%)
AG = [b for b in B if b['provider'] == 'antigravity']
ctl = {}
for h_, a_ in ACC.items():
    for cid, tl_ in ((a_.get('antigravity') or {}).get('conv_model_timeline') or {}).items(): ctl[cid] = tl_
def model_at(cid, ts):
    tl_ = ctl.get(cid) or []
    prev_m = tl_[0][1] if tl_ else None
    for t_, m_ in tl_:
        if t_ <= ts[:19]: prev_m = m_
    return agy_model(prev_m) if prev_m else None
gcaps = [e for e in E if e['provider'] == 'antigravity' and e.get('kind') == 'cap' and e.get('resets_in_hours', 0) > 24]
pools = []
google_unbound_caps = 0
recent_unbound_cap = False
for e in sorted(gcaps, key=lambda e: e['ts']):
    # A shared placeholder cannot tie caps and usage to one account.
    if e.get('account') in (None, '', 'unknown', 'unattributed'):
        google_unbound_caps += 1
        if ep(e['ts']) >= week_lo:
            recent_unbound_cap = True
        continue
    e['model'] = model_at(e.get('session'), e['ts'])
    for pl in pools:
        if abs(pl['reset'] - e['resets_at']) <= 1800 and pl['account'] == e.get('account'): pl['caps'].append(e); break
    else: pools.append({'reset': e['resets_at'], 'account': e.get('account'), 'caps': [e]})
google_weeks = []
for pl in pools:
    models = Counter(c['model'] for c in pl['caps'] if c['model'])
    group = sorted(models) or ['?']
    first = min(c['ts'] for c in pl['caps']); start = pl['reset'] - WEEK
    rows = [b for b in AG if b['model'] in group and b.get('login') == pl['account'] and hr(start) <= b['hour'] <= first[:13]]
    if not rows: continue
    m = summ(rows); fu = min(b['hour'] for b in rows)
    g = {'provider': 'google', 'plan': 'Google AI Ultra', 'account': pl['account'], 'pool_models': group, 'cap_models': dict(models),
         'window_start': iso(start), 'window_reset': iso(pl['reset']), 'first_use': fu, 'end': first, 'meter_start_pct': 0, 'meter_end_pct': 100,
         'capped': True, 'hours': round((ep(first) - ep(fu)) / 3600, 1), 'cap_events': len(pl['caps']),
         'hosts_capped': sorted({c['host'] for c in pl['caps']}), 'measured': m, 'usd_per_full_week': round(m['api_usd'])}
    # clean = the whole 7-day window is inside the logs and the capping requests ran Gemini (not Claude inside Antigravity)
    g['quality'] = 'clean' if iso(start) >= since and all(x.startswith('gemini') for x in group) else 'partial'
    google_weeks.append(g)
google_weeks.sort(key=lambda g: g['end'])

# ---------------------------------------------------------------- conservation
tot_cl = sum(b['usd'] for b in CL); att_cl = sum(b['usd'] for b in CL if id(b) in assign)
tot_cx = sum(b['usd'] for b in CX); att_cx = tot_cx - sum(b['usd'] for b in unmetered)

# ---------------------------------------------------------------- pick this week's accounts
def end_ep(w): return ep(w['meter_end_hour']) if w['provider'] == 'codex' else ep(w['end'])
def finished(w): return w['status'] in ('capped', 'closed') if w['provider'] == 'codex' else w['capped']
def has_allowance_value(w):
    value = w.get('usd_per_full_week')
    return value is not None and (value > 0 or w['measured']['has_unpriced'])
def pick(ws):
    cand = [w for w in ws if has_allowance_value(w) and w['quality'] == 'clean' and finished(w) and end_ep(w) >= week_lo]
    if not cand: return None, []
    cand.sort(key=lambda w: -w['usd_per_full_week'])
    return cand[0], cand
cx_pick, cx_cands = pick(codex_weeks)
cl_pick, cl_cands = pick(claude_stints)
go_pick, go_cands = pick([g for g in google_weeks if g['quality'] == 'clean'])
def pooled(cands):
    # one number from every clean finished stretch of the week: all priced dollars / all meter points they consumed
    xs = [w for w in cands if w.get('meter_start_pct') is not None and w.get('meter_end_pct') is not None and w['meter_end_pct'] > w['meter_start_pct']]
    if len(xs) < 2: return None
    pts = sum(w['meter_end_pct'] - w['meter_start_pct'] for w in xs); usd = sum(w['measured']['api_usd'] for w in xs)
    # use on machines that kept no meter log in the same hours cannot be tied to this account, so it stays out of the measured number;
    # counted in full it gives an upper figure: true if every one of those machines was on this account the whole time
    other = sum(w.get('unlogged_usage_same_period_usd') or 0 for w in xs)
    return {'stretches': len(xs), 'meter_points': round(pts), 'api_usd': round(usd, 2), 'usd_per_full_week': round(usd / (pts / 100.0)),
            'other_machines_usd': round(other, 2), 'usd_per_full_week_all_machines': round((usd + other) / (pts / 100.0)),
            'output_tokens': sum(w['measured'].get('output_tokens', 0) for w in xs), 'cached_input_tokens': sum(w['measured'].get('cached_input_tokens', 0) for w in xs),
            'unpriced_output_tokens': sum(w['measured'].get('unpriced_output_tokens', 0) for w in xs),
            'has_unpriced': any(w['measured'].get('has_unpriced') for w in xs)}

stamp = time.strftime('%Y-%m-%d', time.gmtime(NOW))
outdir = os.path.join(OUT, 'weeks', stamp); os.makedirs(outdir, exist_ok=True)
report = {'generated_at': iso(NOW), 'run_dir': RUN, 'history_since': since, 'hosts': hosts, 'cross_host_duplicate_sessions': dup_sessions,
          'prices': PR, 'unpriced_models_output_tokens': dict(unpriced), 'unpriced_by_provider': dict(unpriced_by_provider),
          'conservation': {'claude_total_usd': round(tot_cl), 'claude_attributed_to_stints_usd': round(att_cl),
                           'codex_total_usd': round(tot_cx), 'codex_in_metered_windows_usd': round(att_cx)},
          'codex_account_overlaps': overlaps,
          'pooled': {'claude': pooled(cl_cands), 'google': pooled(go_cands), 'codex': pooled(cx_cands)},
          'this_week': {'claude': cl_pick, 'claude_candidates': len(cl_cands), 'claude_range': [min(w['usd_per_full_week'] for w in cl_cands), max(w['usd_per_full_week'] for w in cl_cands)] if cl_cands else None,
                        'google': go_pick, 'google_candidates': len(go_cands), 'google_range': [min(w['usd_per_full_week'] for w in go_cands), max(w['usd_per_full_week'] for w in go_cands)] if go_cands else None,
                        'codex': cx_pick, 'codex_candidates': len(cx_cands), 'codex_range': [min(w['usd_per_full_week'] for w in cx_cands), max(w['usd_per_full_week'] for w in cx_cands)] if cx_cands else None},
          'codex_weeks': codex_weeks, 'claude_stints': claude_stints, 'google_weeks': google_weeks,
          'google_unbound_caps': google_unbound_caps}
if recent_unbound_cap:
    report['this_week']['google_note'] = 'Google caps were hit but could not be tied to an account and were excluded from the allowance calculation.'
# Claude fleet calculation for weeks without a meter log: all Claude usage that ISO week / allowances in play (accounts + resets, owner's count)
import datetime as _dt
try: _acc = json.load(open(os.path.join(D, 'claude_accounts.json')))
except Exception: _acc = None
if _acc:
    def _wk(s): y, w, _ = _dt.date(int(s[:4]), int(s[5:7]), int(s[8:10])).isocalendar(); return '%d-W%02d' % (y, w)
    _tot, _days = defaultdict(float), defaultdict(set)
    for b in CL: _tot[_wk(b['hour'])] += b['usd']; _days[_wk(b['hour'])].add(b['hour'][:10])
    _now = _wk(iso(NOW))
    report['claude_fleet_weeks'] = [{'iso_week': w, 'total_usd': round(_tot[w]), 'days_with_usage': len(_days[w]), 'accounts': _acc['accounts'],
                                     'resets': _acc.get('resets', {}).get(w, 0), 'allowances': _acc['accounts'] + _acc.get('resets', {}).get(w, 0),
                                     'usd_per_allowance': round(_tot[w] / (_acc['accounts'] + _acc.get('resets', {}).get(w, 0))),
                                     'complete_week': w < _now and len(_days[w]) >= 6} for w in sorted(_tot)]
# ---------------------------------------------------------------- omp and dsh (from each machine's usagemeter store)
# omp reports a dollar cost per hour row. Rows without one (dsh) are priced with the rates those reported costs imply for the same model:
# a least-squares fit of cost = a*fresh input + b*cached input + c*output. A model with no reported cost anywhere stays unpriced.
fitted = fit_meter_prices(MU.values())
other = defaultdict(lambda: {'rows': 0, 'usd_reported': 0.0, 'usd_fitted': 0.0, 'unpriced_output_tokens': 0, 'models': Counter()})
_OT = {'omp': 'omp', 'dsh-tui': 'dsh'}
# hourly activity per tool (priced), and session counts: what the dashboard's totals, sparklines and heatmap are drawn from
_act = defaultdict(lambda: defaultdict(float))
_project_act = defaultdict(lambda: defaultdict(float))
for r in MU.values():
    p_ = _OT.get(r[2]); o_ = other[p_]; o_['rows'] += 1; o_['models'][r[3]] += r[7]
    usd_ = r[10]
    if usd_ is not None: o_['usd_reported'] += usd_
    elif r[3] in fitted:
        usd_ = meter_price(r, fitted); o_['usd_fitted'] += usd_
    else:
        usd_ = 0.0; o_['unpriced_output_tokens'] += r[7]
    a_ = _act[(time.strftime('%Y-%m-%dT%H', time.gmtime(r[1] / 1000.0)), p_)]
    a_['output'] += r[7]; a_['input_uncached'] += r[4]; a_['cache_read'] += r[5]; a_['requests'] += r[9]; a_['usd'] += usd_
    missing = r[10] is None and r[3] not in fitted
    if missing:
        a_['has_unpriced'] = 1
        a_['unpriced_output'] += r[7]
        unpriced[model_id(r[3])] += r[7]
        unpriced_by_provider[p_] += r[7]
    pa_ = _project_act[(time.strftime('%Y-%m-%dT%H', time.gmtime(r[1] / 1000.0)), p_, r[3] or '?', '', 'no_folder_read', '', bool(r[10] is not None or r[3] in fitted))]
    pa_['output'] += r[7]; pa_['requests'] += r[9]; pa_['usd'] += usd_
report['unpriced_models_output_tokens'] = dict(unpriced)
report['unpriced_by_provider'] = dict(unpriced_by_provider)
report['other_tools'] = {k_: dict(v_, usd_reported=round(v_['usd_reported'], 2), usd_fitted=round(v_['usd_fitted'], 2), models=dict(v_['models'].most_common(6))) for k_, v_ in other.items()}
report['fitted_prices'] = {m_: {'utc_%02d_%02d' % (b * 3, b * 3 + 3): f_ for b, f_ in bs_.items()} for m_, bs_ in fitted.items()}
for b in B:
    a_ = _act[(b['hour'], b['provider'])]
    for f_ in ('output', 'input_uncached', 'cache_read', 'requests'): a_[f_] += b.get(f_, 0) + b.get('lc_' + f_, 0)
    a_['usd'] += b['usd']
    if b['unpriced']: a_['has_unpriced'] = 1
    a_['unpriced_output'] += b.get('unpriced_output', 0)
    pa_ = _project_act[(b['hour'], b['provider'], b['model'] or '?', b.get('project') or '', (b.get('project_why') or '') if 'project' in b else 'saved_before_projects', b.get('branch') or '', not b.get('unpriced'))]
    for f_ in ('output', 'requests'): pa_[f_] += b.get(f_, 0) + b.get('lc_' + f_, 0)
    for f_ in ('located_requests', 'located_requests_elsewhere'): pa_[f_] += b.get(f_, 0)
    pa_['usd'] += b['usd']

# A tool's hour is rounded to cents before the collector puts it in a local day.
# Allocate those same cents to models before putting them in a UTC day. The
# largest fractional cents get the leftover pennies, with model ID breaking ties.
model_hours = defaultdict(lambda: defaultdict(lambda: [0, 0.0, False]))
for (hour, provider, model, _project, _why, _branch, priced), usage in _project_act.items():
    bucket = model_hours[(hour, provider)][model]
    bucket[0] += usage['output']
    bucket[1] += usage['usd']
    bucket[2] |= not priced

model_days = defaultdict(lambda: [0, 0, False])
for (hour, provider), models in model_hours.items():
    target = round(round(_act[(hour, provider)]['usd'], 2) * 100)
    cents = {model: math.floor(usage[1] * 100) for model, usage in models.items()}
    remainder_order = sorted(models, key=lambda model: (-(models[model][1] * 100 - cents[model]), model))
    for model in remainder_order[:target - sum(cents.values())]:
        cents[model] += 1
    tool = 'google' if provider == 'antigravity' else provider
    for model, (output, _usd, unpriced_usage) in models.items():
        day = model_days[(hour[:10], tool, model)]
        day[0] += output
        day[1] += cents[model]
        day[2] |= unpriced_usage
report['model_days'] = [dict(day=day, provider=provider, model=model, output=int(output), usd=cents / 100, has_unpriced=missing)
                        for (day, provider, model), (output, cents, missing) in sorted(model_days.items())]
report['project_activity'] = [dict(hour=k[0], provider=k[1], model=k[2], project=k[3] or None, project_why=k[4] or None, branch=k[5] or None, cost_complete=k[6], output=int(v['output']), requests=int(v['requests']), usd=v['usd'], **{f_: int(v[f_]) for f_ in ('located_requests', 'located_requests_elsewhere') if v[f_]}) for k, v in sorted(_project_act.items())]
report['activity'] = [{'hour': h_, 'provider': p_, 'has_unpriced': 0, 'unpriced_output': 0, **{k_: (round(v_, 2) if k_ == 'usd' else int(v_)) for k_, v_ in a_.items()}} for (h_, p_), a_ in sorted(_act.items())]
# RFC 0009: what each counting fix took out of a tool's hour. This run's count plus these amounts is what the older rules would
# have counted from the same logs; a saved day is recounted only when that accounts for every number saved for it.
_before_fix = defaultdict(lambda: [0, 0, 0.0])
def _in_price(b):
    only = dict(b, input_uncached=b.get('cache_write', 0), lc_input_uncached=b.get('lc_cache_write', 0))
    return price(dict(only, **{pre + k: 0 for pre in ('', 'lc_') for k in ('cache_read', 'cache_write', 'output')}), PR)
for b in B:
    if b['provider'] == 'codex' and b.get('cache_write', 0) + b.get('lc_cache_write', 0):
        _before_fix[(b['hour'], 'codex', b['model'] or '?', 208)][2] += _in_price(b)
    if b['provider'] == 'alex' and b.get('bridged_from'):
        x = _before_fix[(b['hour'], b['bridged_from'], b['model'] or '?', 266)]
        x[0] += b.get('output', 0) + b.get('lc_output', 0); x[1] += b.get('requests', 0) + b.get('lc_requests', 0)
report['before_fix'] = [dict(hour=h_, provider=p_, model=m_, issue=i_, output=int(o_), requests=int(r_), usd=round(u_, 4)) for (h_, p_, m_, i_), (o_, r_, u_) in sorted(_before_fix.items())]
report['sessions_by_provider'] = dict(Counter(s_['provider'] for s_ in best.values()))
report['scan_stats'] = {h_: v_ for h_, v_ in hosts.items()}
with open(os.path.join(outdir, 'report.json'), 'w') as fh:
    json.dump(report, fh, indent=1)

# ---------------------------------------------------------------- ledger (append-only; a published row is never rewritten)
led = os.path.join(OUT, 'weeks', 'ledger.jsonl')
have = set()
if os.path.exists(led):
    for l in open(led):
        try: have.add(json.loads(l)['key'])
        except Exception: pass
added = 0
with open(led, 'a') as fh:
    for w in codex_weeks + claude_stints + google_weeks:
        closed = (w['provider'] == 'codex' and w['status'] != 'open') or (w['provider'] == 'claude' and (w['capped'] or ep(w['end']) < NOW - 6 * 3600)) or (w['provider'] == 'google' and w['capped'])
        if not closed or not has_allowance_value(w) or w['quality'] != 'clean' or not finished(w): continue
        key = '%s|%s' % (w['provider'], w['window_reset'] + '|' + ','.join(w.get('pool_models', [])) if w['provider'] != 'claude' else w['start'])
        if key in have: continue
        fh.write(json.dumps({'key': key, 'recorded': iso(NOW), 'provider': w['provider'], 'account': w.get('account') or w.get('login_label'),
                             'start': w.get('first_use') or w['start'], 'end': w.get('meter_end_hour') or w['end'], 'pool_models': w.get('pool_models'), 'reset': w['window_reset'],
                             'meter': [w['meter_start_pct'], w['meter_end_pct']], 'capped': w['capped'], 'quality': w['quality'],
                             'has_unpriced': w['measured']['has_unpriced'], 'usd_measured': w['measured']['api_usd'], 'usd_per_full_week': w['usd_per_full_week'], 'usd_per_full_week_low': w.get('usd_per_full_week_low'),
                             'output_tokens': w['measured']['output_tokens'], 'model_mix': w['measured']['model_mix_by_usd'],
                             'plan': w.get('plan'), 'hours': w['hours'], 'fresh_input_tokens': w['measured']['fresh_input_tokens'],
                             'cached_input_tokens': w['measured']['cached_input_tokens'], 'cache_write_tokens': w['measured']['cache_write_tokens'],
                             'reasoning_tokens': w['measured']['reasoning_tokens'], 'requests': w['measured']['requests'],
                             'prices_read': PR['_sources']}) + '\n')
        added += 1

def mix(w): return ', '.join(['%s %d%%' % (k.replace('claude-', '').replace('gpt-', 'GPT-'), round(v * 100)) for k, v in list(w['measured']['model_mix_by_usd'].items())[:2]] + (['unpriced usage not in this split'] if w['measured'].get('has_unpriced') else []))

# ---------------------------------------------------------------- console summary
print('report  ', os.path.join(outdir, 'report.json'))
print('card    ', os.path.join(outdir, 'card.png'))
print('ledger  ', led, '(+%d closed account-weeks)' % added)
print('hosts   ', {h: (v.get('meter_log_readings', 0), len(v.get('errors') or [])) for h, v in hosts.items()}, '(meter readings, errors)')
print('conserve', report['conservation'], 'unpriced', dict(unpriced))
print('codex overlaps (same account, overlapping weeks):', len(overlaps))
for w in codex_weeks:
    if w['quality'] == 'too_small': continue
    print('codex  %-15s %s  %3d%%->%3d%% %4dh  $%6.0f  per-week $%s  %s %s' % (w['account'], w['first_use'][5:], w['meter_start_pct'], w['meter_end_pct'], w['hours'],
          w['measured']['api_usd'], w.get('usd_per_full_week'), w['quality'], mix(w)))
for s in claude_stints:
    if s['quality'] == 'too_small': continue
    print('claude %-16s %s  %3d%%->%3d%% %5.1fh  $%6.0f  per-week $%s  %s  unlogged-same-period $%.0f joined %s' % (s['login_label'], s['start'][5:16], s['meter_start_pct'], s['meter_end_pct'],
          s['hours'], s['measured']['api_usd'], s.get('usd_per_full_week'), s['quality'], s['unlogged_usage_same_period_usd'], s['joined_by_cap_match']))
for g in google_weeks:
    print('google %s cap %s %5.1fh $%6.0f %s %s caps-by-model %s' % (g['window_reset'][:13], g['end'][5:16], g['hours'], g['measured']['api_usd'], g['quality'], g['pool_models'], g['cap_models']))
for k in ('claude', 'google', 'codex'):
    w = report['this_week'][k]
    print('PICK %-6s' % k, ('$%s per full week (%s), best of %d, range %s' % (w['usd_per_full_week'], w.get('account') or w.get('login_label'), report['this_week'][k + '_candidates'], report['this_week'][k + '_range'])) if w else 'none')
