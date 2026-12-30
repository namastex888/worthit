"""Keep the fuller machine/local-day/provider scan before pricing and saving a run."""
import datetime as dt
import json
import os
import sys
from collections import defaultdict
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scan_result import bucket_tokens, normalize_alex_bridges, read_scan, valid_run_scan
from pricing import price, fit_meter_prices, meter_price


def day(ts):
    # Bucket hours are UTC; history/buildData groups them in the running person's local timezone.
    return dt.datetime.fromisoformat(ts[:19] + '+00:00').astimezone().date().isoformat()


def lost_units(saved, fresh, carried=True):
    """The local days and tools of one machine whose saved requests are not all in the fresh scan any more.
    Compared per session and hour, so new usage never hides a lost log. An earlier loss stays known:
    the scan that replaced the fuller one carries it. Only a loss marked `whole` can end: that saved scan still holds
    every request ever seen of the day, so a fresh scan that has them all again lost nothing."""
    normalize_alex_bridges(saved)
    normalize_alex_bridges(fresh)
    def requests(scan):
        n = defaultdict(int)
        for b in scan.get('buckets', []): n[(b['provider'], b['session'], b['hour'])] += b.get('requests', 0)
        # omp and dsh come as hourly rows per model from the usagemeter store, without a session
        for r in scan.get('meter_usage', []): n[({'dsh-tui': 'dsh'}.get(r[2], r[2]), r[3], dt.datetime.fromtimestamp(r[1] / 1000, dt.timezone.utc).strftime('%Y-%m-%dT%H'))] += sum(r[4:8])
        return n
    have, cut = requests(fresh), dt.datetime.fromisoformat(fresh['since'][:19] + '+00:00')
    lost = {(day(hour), provider) for (provider, session, hour), n in requests(saved).items() if have[(provider, session, hour)] < n}
    lost |= {(u['day'], u['provider']) for u in saved.get('lost_units', []) if carried and isinstance(u, dict) and 'day' in u and 'provider' in u and not u.get('whole')}
    # Only a day the fresh scan covers whole can have lost a log; an older one left its window.
    return {u for u in lost if dt.datetime.fromisoformat(u[0]).astimezone() >= cut}


def older_unit_rules(saved):
    """Tools whose saved units a later fix counts differently (rules.json, "units")."""
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'rules.json')) as f: rules = json.load(f)['rules']
    return {p for r in rules if r.get('units') and r['version'] > (saved.get('rules_version') or 0) for p in r['providers']}


def merge(saved, fresh, prices, meter_prices=None, recounted=()):
    if not saved.get('since') or not fresh.get('since'):
        return fresh, []
    normalize_alex_bridges(saved)
    normalize_alex_bridges(fresh)
    def rows(scan):
        units = defaultdict(lambda: defaultdict(list))
        for field, stamp in (('buckets', 'hour'), ('meters', 'hour'), ('events', 'ts')):
            for r in scan.get(field, []):
                units[(day(r[stamp]), r['provider'])][field].append(r)
        fields = scan.get('meter_fields', [])
        for r in scan.get('meter_readings', []):
            x = dict(zip(fields, r))
            units[(day(x['ts']), 'claude')]['meter_readings'].append(r)
        for r in scan.get('meter_usage', []):
            d = dt.datetime.fromtimestamp(r[1] / 1000).date().isoformat()
            units[(d, {'dsh-tui': 'dsh'}.get(r[2], r[2]))]['meter_usage'].append(r)
        return units

    def score(unit):
        bs, mu = unit.get('buckets', []), unit.get('meter_usage', [])
        return (sum(price(b, prices) for b in bs) + sum(meter_price(r, meter_prices or {}) or 0 for r in mu),
                sum(bucket_tokens(b) for b in bs) + sum(sum(r[4:8]) for r in mu))

    old, new = rows(saved), rows(fresh)
    # Only days the fresh scan fully covers can be compared; older days left its window, they were not lost.
    cut = dt.datetime.fromisoformat(fresh['since'][:19] + '+00:00')
    old = {k: v for k, v in old.items() if dt.datetime.fromisoformat(k[0]).astimezone() >= cut}
    result = dict(fresh)
    for field in ('buckets', 'meters', 'events', 'meter_readings', 'meter_usage', 'sessions'):
        result[field] = []
    kept, sessions = [], {}
    metadata = [{(s['provider'], s['id']): s for s in scan.get('sessions', [])} for scan in (saved, fresh)]
    for key in sorted(old.keys() | new.keys()):
        # Issue #24: machine + local day + provider; compare this run's API-list USD, then total
        # tokens, with fresh winning a full tie. Keep ONE whole unit, never sum/union its buckets.
        # RFC 0009: a saved unit from before a fix does not compete on value when the fresh scan still holds its every request.
        use_old = key in old and (key not in new or (key not in recounted and score(old[key]) > score(new[key])))
        unit, meta = (old[key], metadata[0]) if use_old else (new[key], metadata[1])
        if use_old:
            kept.append({'day': key[0], 'provider': key[1]})
        for field, rs in unit.items():
            if field == 'meter_readings':
                source_fields = saved['meter_fields'] if use_old else fresh['meter_fields']
                rs = [[dict(zip(source_fields, r)).get(f) for f in result['meter_fields']] for r in rs]
            result[field].extend(rs)
        # A session can span winning units from both scans. Recount just the selected buckets so
        # cross-machine session deduplication sees their actual combined size, not a stale total.
        for b in unit.get('buckets', []):
            k = (b['provider'], b['session'])
            m = meta.get(k, {})
            first = m.get('first', '') if m.get('first', '')[:13] == b['hour'] else b['hour'] + ':00:00Z'
            last = m.get('last', '') if m.get('last', '')[:13] == b['hour'] else b['hour'] + ':00:00Z'
            if k not in sessions:
                sessions[k] = dict(m, provider=k[0], id=k[1], first=first, last=last, tokens=0)
            s = sessions[k]
            s['tokens'] += bucket_tokens(b)
            s['first'], s['last'] = min(s['first'], first), max(s['last'], last)
    if not kept:
        return fresh, []
    result['sessions'] = list(sessions.values())
    result['days'] = max(saved.get('days', 0), fresh.get('days', 0))
    # Keep the account metadata needed to interpret retained Claude meter rows after log rotation.
    result['accounts'] = {**saved.get('accounts', {}), **fresh.get('accounts', {})}
    logins = {a['account']: a for scan in (saved, fresh) for a in scan.get('accounts', {}).get('claude_current_login', [])}
    if logins:
        result['accounts']['claude_current_login'] = list(logins.values())
    ag_old, ag_new = (scan.get('accounts', {}).get('antigravity') or {} for scan in (saved, fresh))
    if ag_old or ag_new:
        timelines = {}
        for ag in (ag_old, ag_new):
            for session, timeline in (ag.get('conv_model_timeline') or {}).items():
                timelines.setdefault(session, {}).update(dict(timeline))
        result['accounts']['antigravity'] = {**ag_old, **ag_new, 'conv_model_timeline': {
            s: sorted(t.items()) for s, t in timelines.items()}}
    return result, kept



def main(run_dir, keep_dir, hosts_file=None, started_at=None, days=None, live_names=None):
    with open(os.path.join(os.path.dirname(__file__), 'prices.json')) as f:
        prices = json.load(f)
    retained, scans, usage = [], {}, {}
    for name in sorted(os.listdir(run_dir)):
        prior = os.path.join(keep_dir, name)
        if not name.endswith('.json'):
            continue
        saved = None
        if os.path.exists(prior):
            try:
                with open(prior) as f: saved = json.load(f)
            except (OSError, ValueError):
                saved = None          # unreadable saved scan: nothing to keep, the fresh scan stands
        current = os.path.join(run_dir, name)
        fresh = read_scan(current, saved_only=live_names is not None and name not in json.loads(live_names))
        if not valid_run_scan(saved, saved_only=True):
            saved = None
        scans[name] = (saved, fresh)
    # Fit once from this run's candidate rows across machines, with fresh rows winning ID ties.
    # A model with no reported price stays unpriced, exactly as in weekly.py (tokens break its tie).
    for index in (0, 1):
        for pair in scans.values():
            for r in (pair[index] or {}).get('meter_usage', []): usage[r[0]] = r
    meter_prices = fit_meter_prices(usage.values())
    # RFC 0009: what a run needs to know before it may replace a saved day: which days lost logs, from when on every answering
    # machine's scan covers whole days ("since"), and from when on each has a scan of before to compare with ("compared").
    # A scan that reaches further back than the one before it, or is a machine's first, proves nothing about its older days:
    # comparing it with itself on the next run would hide a log that was gone already. So it carries `compared_from`.
    live, recount = set(json.loads(live_names or '[]')), {'since': '', 'compared': '', 'lost': set()}
    for name, (saved, fresh) in scans.items():
        current = os.path.join(run_dir, name)
        compared = None
        if fresh.get('since'):
            compared = str(saved.get('compared_from') or saved['since'])[:19] if saved and saved.get('since') else str(fresh.get('generated_at') or '9999')[:19]
            if name in live:
                recount['since'] = max(recount['since'], str(fresh['since'])[:19])
                recount['compared'] = max(recount['compared'], compared)
        elif name in live: recount['since'] = '9999-12-31T00:00:00'      # a scan without a start covers no day for certain
        carry = compared is not None and compared > str(fresh['since'])[:19]
        if saved is None:
            if carry and name in live:
                with open(current, 'w') as f: json.dump(dict(fresh, compared_from=compared), f, separators=(',', ':'))
            continue
        recounted = ()
        if saved.get('since') and fresh.get('since'):
            lost = lost_units(saved, fresh)
            older = older_unit_rules(saved)
            recounted = {(day(b['hour']), b['provider']) for b in saved['buckets'] if b['provider'] in older} - lost
        merged, units = merge(saved, fresh, prices, meter_prices, recounted)
        if name in live and saved.get('since') and fresh.get('since'):
            lost |= {(u['day'], u['provider']) for u in units}
            recount['lost'] |= {('this machine' if name == 'local.json' else name[:-5], d, p) for d, p in lost}
            # A kept saved unit is whole when nothing of the day was lost for good before and the fresh scan adds nothing to it.
            gone = {(u['day'], u['provider']) for u in saved.get('lost_units', []) if isinstance(u, dict) and 'day' in u and 'provider' in u and not u.get('whole')}
            whole = {(u['day'], u['provider']) for u in units} - gone - lost_units(fresh, dict(saved, since=fresh['since']), carried=False)
            if lost: merged['lost_units'] = [dict(day=d, provider=p, **({'whole': True} if (d, p) in whole else {})) for d, p in sorted(lost)]
        if carry: merged['compared_from'] = compared
        if units or merged.get('lost_units') or carry:
            with open(current, 'w') as f:
                json.dump(merged, f, separators=(',', ':'))
            if units: retained.append({'machine': 'this machine' if name == 'local.json' else name[:-5],
                                       'days_kept': len({u['day'] for u in units}), 'units': units})
    if hosts_file is None:  # Keep the issue #24 helper's original interface.
        print(json.dumps(retained))
        return
    try:
        with open(hosts_file) as f: retired = json.load(f).get('retired', [])
    except FileNotFoundError:
        retired = []
    # Live answers were deduplicated before the ordinary saved/fresh merge above.
    # Read frozen snapshots here; never write to run-keep/retired.
    targets = {}
    for name in sorted(scans):
        with open(os.path.join(run_dir, name)) as f: current = json.load(f)
        targets[current.get('host')] = (name, current)
    stamp = dt.datetime.fromtimestamp(float(started_at) / 1000, dt.timezone.utc)
    since = (stamp - dt.timedelta(days=float(days))).isoformat().replace('+00:00', 'Z')
    live_names = set(json.loads(live_names or '[]'))
    summaries, conflicts = [], []
    snapshots = []
    for entry in retired:
        name = entry['machine'] + '.json'
        # Missing/corrupt frozen data is a failed run, never silent measured proof.
        snapshot = read_scan(os.path.join(keep_dir, 'retired', name), saved_only=True)
        snapshots.append((entry, snapshot))
        for row in snapshot.get('meter_usage', []): usage.setdefault(row[0], row)
    meter_prices = fit_meter_prices(usage.values())
    for entry, snapshot in snapshots:
        machine = entry['machine']
        target = targets.get(snapshot['host'])
        if target:
            name, current = target
            same_as = 'this machine' if name == 'local.json' else name[:-5]
            if name in live_names:
                conflicts.append({'machine': machine, 'same_as': same_as})
        else:
            name = machine + '.json'
            current = dict(snapshot, since=since, generated_at=stamp.isoformat())
            for field in ('buckets', 'meters', 'events', 'meter_readings', 'meter_usage', 'sessions'):
                current[field] = []
        combined, units = merge(snapshot, current, prices, meter_prices)
        with open(os.path.join(run_dir, name), 'w') as f:
            json.dump(combined, f, separators=(',', ':'))
        targets[snapshot['host']] = (name, combined)
        if target and units:
            # Retained data merged into an answering host follows #24's proof rule too.
            label = 'this machine' if name == 'local.json' else name[:-5]
            row = next((r for r in retained if r['machine'] == label), None)
            if row is None:
                row = {'machine': label, 'days_kept': 0, 'units': []}
                retained.append(row)
            row['units'] = [dict(day=d, provider=p) for d, p in sorted({(u['day'], u['provider']) for u in row['units'] + units})]
            row['days_kept'] = len({u['day'] for u in row['units']})
        summaries.append({k: entry[k] for k in ('machine', 'retired_at', 'last_scan_at')} |
                         {'days_kept': len({u['day'] for u in units})})
    print(json.dumps({'retained': retained, 'retired': summaries, 'conflicts': conflicts,
                      'recount': dict(recount, lost=[dict(machine=m, day=d, provider=p) for m, d, p in sorted(recount['lost'])])}))


if __name__ == '__main__':
    main(*sys.argv[1:])
