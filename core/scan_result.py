"""Read scan envelopes and normalize diagnostics before saving analysis."""
from collections import Counter
from pathlib import Path
import json
import re

CLASSES = {'permission_denied', 'invalid_config', 'corrupt_archive', 'database_locked', 'missing_table', 'read_failed'}
PROVIDERS = {'claude', 'codex', 'antigravity', 'alex', 'omp', 'dsh', 'meter'}


def valid_run_scan(row, saved_only=False):
    if not isinstance(row, dict) or not isinstance(row.get('buckets'), list):
        return False
    if saved_only and isinstance(row.get('source_roots'), list) and 'host' in row and 'since' in row and row['since'] is None:
        return not row['buckets'] and (row['host'] is None or isinstance(row['host'], str))
    return all(isinstance(row.get(key), str) and row[key] for key in ('host', 'since'))


def bucket_tokens(b):
    # Reasoning and cache_write_1h/5m are subsets, not additional tokens.
    return sum(b.get(pre + k, 0) for pre in ('', 'lc_') for k in ('input_uncached', 'cache_read', 'cache_write', 'output'))


def normalize_alex_bridges(scan):
    # Older scans put bridge requests in Claude or Codex units. Reclassify before a
    # saved unit competes with a fresh unit, or the same request can win in both providers.
    # Match the standalone extractor's alex tier rule.
    moved = {}
    affected = set()
    for index, b in enumerate(scan['buckets']):
        if b.get('provider') not in ('claude', 'codex') or not isinstance(b.get('model'), str):
            continue
        if re.match(r'alex(?:-|\Z)', b['model'], re.I):
            sid = b['session']
            moved[index] = (b['provider'], sid)
            affected.update((moved[index], ('alex', sid)))
            b['bridged_from'], b['provider'] = b['provider'], 'alex'
    if not moved:
        return

    sessions = {(s['provider'], s['id']): s for s in scan.get('sessions', [])}
    rebuilt = {}
    for index, b in enumerate(scan['buckets']):
        key = (b['provider'], b['session'])
        if key not in affected:
            continue
        source = sessions.get(moved.get(index, key), {})
        hour = b['hour']
        first = source.get('first', '')
        last = source.get('last', '')
        if first[:13] != hour: first = hour + ':00:00Z'
        if last[:13] != hour: last = hour + ':59:59Z'
        if key not in rebuilt:
            rebuilt[key] = dict(source, provider=key[0], id=key[1], first=first, last=last, tokens=0)
        session = rebuilt[key]
        session['first'] = min(session['first'], first)
        session['last'] = max(session['last'], last)
        session['tokens'] += bucket_tokens(b)
    scan['sessions'] = [s for key, s in sessions.items() if key not in affected] + list(rebuilt.values())


def read_scan(file, saved_only=False):
    name = Path(file).name
    label = name if re.fullmatch(r'[\w-]{1,64}\.json', name) else 'scan.json'
    try:
        with open(file) as source:
            row = json.load(source)
    except (ValueError, OSError):
        raise SystemExit(f'corrupt scan file {label}: read_failed')
    if not valid_run_scan(row, saved_only):
        raise SystemExit(f'invalid scan file {label}: invalid_config')
    return row


def diagnostics(row):
    counts = Counter()
    cache = (row.get('stats') or {}).get('cache_error')
    cache_count = 0
    for item in row.get('errors') or []:
        if isinstance(item, str) and item.startswith(('cache off', 'cache write', 'scan cache')):
            cache = 'read_failed'
            cache_count += 1
            continue
        item = item if isinstance(item, dict) else {}
        scope = item.get('provider')
        kind = item.get('class')
        n = item.get('count', 1)
        counts[(scope if isinstance(scope, str) and scope in PROVIDERS else None,
                kind if isinstance(kind, str) and kind in CLASSES else 'read_failed')] += n if type(n) is int and n > 0 else 1
    total = row.get('error_count')
    return {'errors': [{'provider': p, 'class': c, 'count': n} for (p, c), n in counts.items()],
            'error_count': max(sum(counts.values()), total - cache_count if type(total) is int else 0),
            **({'cache_error': cache if isinstance(cache, str) and cache in CLASSES else 'read_failed'} if cache else {})}
