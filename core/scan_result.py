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
