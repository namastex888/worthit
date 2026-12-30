// Stored observations may predate pricing coverage and classified reader errors.
const classes = new Set(['permission_denied', 'invalid_config', 'corrupt_archive', 'database_locked', 'missing_table', 'read_failed']);
const providers = new Set(['claude', 'codex', 'antigravity', 'alex', 'omp', 'dsh', 'meter']);
export const safeClass = value => classes.has(value) ? value : 'read_failed';
export function diagnostics(info) {
  const groups = new Map();
  let cache = info.cache_error, cacheCount = 0, detailed = 0;
  for (const item of info.errors || (info.error ? [info.error] : [])) {
    if (typeof item === 'string' && /^(cache off|cache write|scan cache)/i.test(item)) { cache = 'read_failed'; cacheCount++; continue; }
    const provider = providers.has(item?.provider) ? item.provider : null;
    const kind = safeClass(item?.class), key = [provider, kind].join('/');
    const count = Number.isSafeInteger(item?.count) && item.count > 0 ? item.count : 1;
    const group = groups.get(key) || { provider, class: kind, count: 0 };
    group.count += count;
    detailed += count;
    groups.set(key, group);
  }
  const total = Number.isSafeInteger(info.error_count) ? info.error_count - cacheCount : 0;
  return { errors: [...groups.values()], error_count: Math.max(total, detailed), ...(cache ? { cache_error: safeClass(cache) } : {}) };
}
export const errorDetail = row => diagnostics(row).errors.map(e => [e.provider || 'unknown', e.class, e.count].join(' ')).join(', ') || 'read_failed';
export function comparisonReasons(current, previous, roots, historicalFloor = false) {
  const reasons = [];
  if (!previous) reasons.push('no_baseline');
  else if (!(previous.usd_per_full_week > 0) || typeof previous.has_unpriced !== 'boolean') reasons.push('invalid_baseline');
  if (current.proof === 'floor' || previous?.proof === 'floor' || historicalFloor) reasons.push('floor');
  if (current.has_unpriced || previous?.has_unpriced) reasons.push('unpriced_model');
  if (roots) reasons.push('roots_changed');
  return reasons.sort();
}
export const floorLabel = p => p.has_unpriced
  ? 'at least · ' + (p.usd_per_full_week ? 'some model prices missing' : 'no priced usage (missing prices)')
  : 'at least';
// Words of the warning for a day that lost logs while its fresh scan won (#329). weekly and the dashboard repeat it.
export const LOGS_GONE = 'is not in the logs any more';
export const lostLogNotes = D => (D.warnings || []).filter(w => w.includes(`${LOGS_GONE} (`));
