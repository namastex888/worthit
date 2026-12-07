import assert from 'node:assert/strict';
import { collectDeliveryEvidence } from '../../src/delivery-forges.mjs';
const hash = n => n.toString(16).padStart(40, '0');
const base = hash(1), target = hash(2), impl = hash(3), merge = hash(4), integrated = hash(5), docs = hash(6), stranger = hash(7);
const at = '2026-11-13T15:00:00Z', opened = '2026-11-12T12:00:00Z';
export { at, opened, target };

export async function scenario(forge, options = {}) {
  const gh = forge === 'github', project = gh ? 'github.com/acme/app-api' : 'forge.example/acme/web-client';
  const prefix = gh ? 'repos/acme/app-api' : 'projects/acme%2Fweb-client', itemPrefix = prefix + (gh ? '/pulls/' : '/merge_requests/');
  const head = options.integration ? integrated : options.docs ? docs : impl;
  const squash = hash(8);
  const graph = {
    [squash]: { parents: [target], files: [], date: at },
    [base]: { parents: [], files: [], date: '2026-11-10T10:00:00Z' },
    [target]: { parents: [base], files: ['src/base.mjs'], date: '2026-11-13T10:00:00Z' },
    [impl]: { parents: [base], files: ['src/app.mjs'], date: options.later ? '2026-11-12T12:00:01Z' : '2026-11-12T12:00:00Z' },
    [merge]: { parents: options.rewritten ? [target] : [target, head], files: [], date: at },
    [integrated]: { parents: [impl, options.stranger ? stranger : target], files: [], date: '2026-11-13T12:00:00Z' },
    [docs]: { parents: [impl], files: ['docs/guide.md'], date: '2026-11-13T12:00:00Z' },
    [stranger]: { parents: [base], files: ['src/feature.mjs'], date: '2026-11-13T12:00:00Z' },
  };
  const calls = [], audits = [];
  const list = [impl, ...(options.integration ? [target, integrated] : options.docs ? [docs] : [])];
  const rows = ids => ids.map(sha => gh ? { sha } : { id: sha });
  const run = async (cli, args) => {
    const endpoint = args.at(-1); calls.push({ cli, args, endpoint });
    const url = new URL('https://fixture.example/' + endpoint), route = url.pathname.slice(1), page = +(url.searchParams.get('page') || 0);
    if (options.fail && endpoint.includes(options.fail)) return { code: 1, out: '' };
    let value;
    const itemMatch = route.startsWith(itemPrefix) && route.slice(itemPrefix.length).match(/^(\d+)$/);
    if (itemMatch) {
      const number = +itemMatch[1];
      if (options.missingTarget && number === 40) return { code: 1, out: '' };
      const predecessor = options.predecessor?.(number) ?? (options.chain && number === 41 ? 40 : null);
      const branch = `feat/example-${number}`;
      value = { number, iid: number, title: predecessor ? `Supersedes ${gh ? '#' : '!'}${predecessor}` : 'feat: synthetic delivery', created_at: opened, merged_at: options.chain && number === 40 ? null : at,
        head: { sha: head, ref: branch, repo: { full_name: 'acme/app-api' } }, source_branch: branch, source_project_id: 10, target_project_id: 10,
        commits: options.cap ? 250 : list.length, merge_commit_sha: options.noMerge ? null : number === options.squashNumber ? squash : merge, diff_refs: { head_sha: head, start_sha: target, base_sha: base } };
    } else if (route.endsWith('/commits') && route.startsWith(itemPrefix)) {
      if (options.cap) value = page === 1 ? rows(Array.from({ length: 250 }, (_, i) => hash(i + 100))) : [];
      else value = page <= list.length ? rows([list[page - 1]]) : [];
    } else if (route.includes('/compare')) {
      const pair = route.split('/compare/')[1], candidate = pair?.split('...')[0];
      value = gh ? { status: candidate === base ? 'ahead' : 'diverged' } : { compare_timeout: !!options.compareTimeout };
    } else if (route.endsWith('/repository/tree')) {
      const ref = url.searchParams.get('ref');
      if (options.treeFailure && ref === impl) return { code: 1, out: '' };
      if (page === 1) value = [{ path: 'src/app.mjs', type: 'blob', id: options.mode ? 'same' : ref === base ? 'old' : 'new', mode: options.mode && ref !== base ? '100755' : '100644' }];
      else if (page === 2 && ref === docs) value = [{ path: 'docs/guide.md', type: 'blob', id: 'guide', mode: '100644' }];
      else value = [];
      if (!page || page === 1) value.push({ path: 'docs', type: 'tree', id: url.searchParams.get('ref') === docs ? 'new-dir' : 'old-dir', mode: '040000' });
    } else {
      const sha = route.split('/').at(-1), c = graph[sha];
      if (!c) return { code: 1, out: '' };
      const files = c.files.map(filename => ({ filename, status: 'modified' }));
      value = gh ? { sha, parents: c.parents.map(sha => ({ sha })), commit: { committer: { date: options.noTimestamp ? null : c.date } }, files: page > 1 ? [] : files }
        : { id: sha, parent_ids: c.parents, committed_date: options.noTimestamp ? null : c.date };
      if (options.fileCap && gh) value.files = Array.from({ length: 3000 }, (_, i) => ({ filename: `docs/${i}.md`, status: 'modified' }));
    }
    return { code: 0, out: JSON.stringify(value) };
  };
  const physical = (options.numbers ?? [41]).map(number => ({ key: project + (gh ? '#' : '!') + number, merged_ms: Date.parse(at) }));
  const records = await collectDeliveryEvidence(physical, { start: Date.parse(opened), end: Date.parse(at) + 1, run, audit: (...a) => audits.push(a), ...options.budgets });
  assert.equal(audits.filter(([kind]) => kind === 'net').length, calls.length, 'every request including pages and predecessors gets net audit');
  assert.equal(new Set(calls.map(c => c.endpoint)).size, calls.length, 'same immutable metadata never refetched within run');
  if (!gh) assert.ok(calls.every(c => c.args[1] === '--hostname' && c.args[2] === 'forge.example'), 'self-managed hostname preserved');
  return { physical, records, calls, audits, first: records[0] };
}
