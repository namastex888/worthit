import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatedEnvironment } from './environment.mjs';
import { collectDeliveryEvidence } from '../../src/delivery-forges.mjs';
import { buildDelivery } from '../../src/delivery-models.mjs';
import { openStore } from '../../src/store.mjs';

const isolated = isolatedEnvironment();
process.on('exit', isolated.cleanup);
Object.assign(process.env, isolated.env);
delete process.env.WORTHIT_NO_CACHE;
fs.mkdirSync(isolated.env.WORTHIT_HOME);
export const storeFile = path.join(isolated.env.WORTHIT_HOME, 'worthit.db');
export const sql = (query, ...params) => {
  const db = openStore(storeFile);
  try { return db.prepare(query).all(...params); } finally { db.close(); }
};
export const rows = () => sql('SELECT * FROM pr_evidence ORDER BY number');
export const project = 'github.com/example/cache-fixture';
const start = Date.UTC(2026, 10, 12), end = start + 7 * 864e5;
const sha = n => n.toString(16).padStart(40, '0');
export const mergeTime = n => start + 864e5 + n * 1000;
export const filename = 'src/synthetic-cache-probe.mjs', patch = 'SYNTHETIC_PATCH_MARKER', title = 'Synthetic cache title';

// A distinct base, head and merge for each PR make the ordinary full walk cost eight requests.
export async function walk(numbers, { generation = 0, predecessor, closed, fail, squash, discovery = mergeTime, enabled, maxRequests } = {}) {
  const physical = numbers.map(n => ({ key: project + '#' + n, merged_ms: discovery(n) }));
  const calls = [], audit = [];
  const run = async (cli, args) => {
    assert.equal(cli, 'gh');
    const endpoint = args.at(-1);
    calls.push(endpoint);
    const url = new URL(endpoint, 'https://fixture.example'), page = Number(url.searchParams.get('page'));
    const pr = url.pathname.match(/\/pulls\/(\d+)(\/commits)?$/);
    let value;
    if (pr) {
      const n = Number(pr[1]), base = generation + 3 * n;
      if (pr[2]) value = page === 1 ? [{ sha: sha(base + 1) }] : [];
      else value = { number: n, title: predecessor?.[n] ? 'Supersedes #' + predecessor[n] : title,
        created_at: new Date(start).toISOString(), merged_at: n === closed ? null : new Date(mergeTime(n) + generation).toISOString(),
        head: { ref: 'topic-' + n, sha: sha(base + 1), repo: { full_name: project.slice(11) } }, commits: 1, merge_commit_sha: sha(base + 2) };
    } else if (url.pathname.includes('/compare/')) value = { status: 'behind' };
    else {
      const id = url.pathname.split('/').at(-1), serial = parseInt(id, 16) - generation;
      const n = Math.floor(serial / 3), base = generation + 3 * n;
      if (n === fail) return { code: 1, out: '' };
      const parents = serial % 3 === 2 && n !== squash ? [sha(base), sha(base + 1)] : [sha(base)];
      value = { sha: id, parents: parents.map(sha => ({ sha })), commit: { committer: { date: new Date(start).toISOString() } },
        files: page > 1 ? [] : [{ filename, patch, status: 'modified' }] };
    }
    return { code: 0, out: JSON.stringify(value) };
  };
  let counts;
  const records = await collectDeliveryEvidence(physical, { start, end, storeFile, enabled, maxRequests, run, audit: (...args) => audit.push(args), onCounts: c => { counts = c; } });
  const activity = numbers.map(n => ({ hour: '2026-11-12T12', project, branch: 'topic-' + n, provider: 'codex', model: 'example-model', usd: 2, cost_complete: true }));
  const delivery = records && buildDelivery(activity, { project_prs: physical, delivery_evidence: records, delivery_evidence_counts: counts, coverage: { prs: true } }, { start, end, machines: true });
  return { records, delivery, calls, audit };
}
