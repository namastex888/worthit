import { diagnostics, lostLogNotes } from './evidence.mjs';

// Project identities stay local, including text typed into an AI question/share request.
const STATIC_KEYS = new Set([
  'plan', 'tool', 'proof', 'provider', 'model', 'models', 'key', 'color',
  'priced', 'meter', 'tokens', 'not_compared', 'open_rule', 'metric',
  'kind', 'label', 'why', 'account', 'type', 'confidence',
]);

export function redactProjects(text, data) {
  const local = data?.projects?.delivery;
  const identities = [...new Set([
    ...(data?.projects?.rows || []).flatMap(r => [r.project, r.name, r.project.split('/').slice(1).join('/'), r.project.split('/').at(-1)]),
    ...(local?.deliveries || []).flatMap(d => [d.project, d.root, ...d.members, ...d.members.map(k => /[#!]\d+$/.exec(k)?.[0]), ...(d.provenance || []).flatMap(p => [p.branch, p.head_sha])]),
  ])].filter(Boolean).sort((a, b) => b.length - a.length);
  const patterns = ['review\\/pr-\\d+-[a-f0-9]{8}(?![a-f0-9])'];
  for (const id of identities) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (/^[#!]\d+$/.test(id)) {
      patterns.push(`${escaped}(?!\\d)`);
    } else {
      const pre = /^[a-z0-9]/i.test(id) ? '(?<![a-z0-9])' : '';
      const post = /[a-z0-9]$/i.test(id) ? '(?![a-z0-9])' : '';
      patterns.push(`${pre}${escaped}${post}`);
    }
  }
  return String(text).replace(new RegExp(patterns.join('|'), 'gi'), '[repository]');
}
export function redactProjectValues(value, data, key = '', parentKey = '') {
  if (typeof value === 'string') {
    if (STATIC_KEYS.has(key) || (key === 'source' && parentKey !== 'events')) return value;
    return redactProjects(value, data);
  }
  if (Array.isArray(value)) return value.map(v => redactProjectValues(v, data, key, parentKey));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactProjectValues(v, data, k, key || parentKey)]));
  return value;
}
export function dataForAgent(data) {
  const { projects, project_activity, heat, audit_log, warnings, scan_errors, ...rest } = data;
  if (scan_errors) rest.scan_errors = scan_errors.map(row => diagnostics(row));
  const lost = lostLogNotes(data); if (lost.length) rest.logs_gone = lost.map(n => n.slice(n.indexOf('earlier usage of ')));      // the only words on why a week is a floor or not compared, without the machine's name (RFC 0007)
  return JSON.stringify(redactProjectValues({ ...rest, ...(heat ? { busiest: heat.note } : {}) }, data));
}
