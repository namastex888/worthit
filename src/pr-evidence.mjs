// RFC 0010. Persist only the parsed evidence used for links and the opened-date signal.
import { openStore, storeSchemaVersion } from './store.mjs';

export const PR_HISTORY_MS = 84 * 86400000;
export const SHA = /^[a-f0-9]{40,64}$/i;
const version = 1;
const stable = new Set(['rewritten_or_unproven_merge', 'unproven_parent_roles', 'non_base_merge',
  'github_commits_cap', 'github_files_cap', 'lineage_budget', 'ancestry_budget', 'page_budget']);
const create = `CREATE TABLE IF NOT EXISTS pr_evidence (
  forge TEXT, host TEXT, repo TEXT, number INTEGER, ver INTEGER, head_sha TEXT, merge_commit_sha TEXT,
  merged_ms INTEGER, opened_ms INTEGER, branch TEXT, same_repository INTEGER, base_ancestors TEXT,
  supersedes TEXT, commits TEXT, lineage TEXT, completeness TEXT, reasons TEXT, fetched_at TEXT,
  PRIMARY KEY (forge, host, repo, number))`;
const jsonColumns = ['base_ancestors', 'supersedes', 'commits', 'lineage', 'completeness', 'reasons'];
const columns = ['forge', 'host', 'repo', 'number', 'ver', 'head_sha', 'merge_commit_sha', 'merged_ms',
  'opened_ms', 'branch', 'same_repository', ...jsonColumns, 'fetched_at'];
const key = r => [r.forge, r.host, r.repo, r.number];
const shas = list => Array.isArray(list) && list.every(s => typeof s === 'string' && SHA.test(s));
const timestamp = ms => Number.isSafeInteger(ms) && Number.isFinite(new Date(ms).getTime());

export function nonmaterialPath(p) {
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.split('/').includes('..')) return false;
  return p.startsWith('docs/') || /^(README|README\.md|LICENSE|LICENSE\.md|CHANGELOG\.md)$/i.test(p) || /\.(md|mdx|rst|txt|png|jpg|jpeg|gif|webp|svg|ico)$/i.test(p);
}
export function commitMaterial(c) {
  if (Object.hasOwn(c, 'material')) return c.material;
  if (!c.files_complete || !Array.isArray(c.files) || c.files.some(f => !f.path || !f.old_path)) return null;
  return c.files.some(f => !nonmaterialPath(f.path) || !nonmaterialPath(f.old_path));
}

function validReference(ref, id) {
  if (ref === null) return true;
  if (!ref || Object.keys(ref).length !== 1) return false;
  if (ref.reason) return ['invalid_supersede_reference', 'wrong_reference_type'].includes(ref.reason);
  const prefix = id.project + id.mark;
  return typeof ref.key === 'string' && ref.key.startsWith(prefix) && /^\d+$/.test(ref.key.slice(prefix.length));
}

// Validate the stored proof before its flags can reach the cost or first-pass calculation.
function valid(r, id) {
  const flags = r.completeness;
  if (r.ver !== version || !SHA.test(r.head_sha) || !SHA.test(r.merge_commit_sha) ||
      !timestamp(r.merged_ms) || !timestamp(r.opened_ms) || typeof r.fetched_at !== 'string' || !Number.isFinite(Date.parse(r.fetched_at)) ||
      typeof r.branch !== 'string' || !r.branch || ![0, 1].includes(r.same_repository) ||
      !validReference(r.supersedes, id) || !Array.isArray(r.reasons) || !r.reasons.every(s => stable.has(s)) ||
      flags?.metadata !== true || !['commits', 'parents', 'diffs'].every(k => typeof flags[k] === 'boolean') ||
      !shas(r.base_ancestors) || !shas(r.commits) || new Set(r.commits).size !== r.commits.length ||
      (flags.commits && !r.commits.includes(r.head_sha)) || !Array.isArray(r.lineage)) return false;
  let next = r.head_sha;
  const seen = new Set();
  for (const c of r.lineage) {
    if (!c || c.sha !== next || seen.has(c.sha) || !shas(c.parents) ||
        typeof c.base_integration !== 'boolean' || c.parents.length !== (c.base_integration ? 2 : 1) ||
        (c.base_integration && !r.base_ancestors.includes(c.parents[1])) ||
        typeof c.committed_at !== 'string' || !Number.isFinite(Date.parse(c.committed_at)) || ![true, false, null].includes(c.material) ||
        (flags.diffs && c.material === null)) return false;
    seen.add(c.sha);
    next = c.parents[0];
  }
  return flags.parents === flags.diffs && (!flags.parents || (r.lineage.length > 0 && !seen.has(next) && r.base_ancestors.includes(next)));
}

function reduce(r) {
  if (!r.merged_at || !r.completeness.metadata || !r.reasons.every(s => stable.has(s))) return null;
  const row = { ...r, ver: version, opened_ms: Date.parse(r.opened_at), same_repository: Number(r.same_repository),
    commits: r.commits.map(c => c.sha), lineage: r.lineage.map(c => ({
      sha: c.sha, parents: c.parents, committed_at: c.committed_at, base_integration: c.base_integration, material: commitMaterial(c),
    })) };
  return valid(row, r) ? row : null;
}

export function openEvidenceCache(file, audit) {
  if (!file || process.env.WORTHIT_NO_CACHE) return null;
  let db, lookup;
  const close = () => { db?.close(); db = null; };
  try {
    db = openStore(file);
    if (!(storeSchemaVersion(db) <= 1)) { close(); return null; }
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='pr_evidence'").get()) {
      lookup = db.prepare(`SELECT ${columns.join(', ')} FROM pr_evidence WHERE forge=? AND host=? AND repo=? AND number=? AND ver=?`);
    }
  } catch {
    close(); audit('note', 'pr_evidence cache read failed'); return null;
  }
  return {
    get(id) {
      if (!db || !lookup || !['github', 'gitlab'].includes(id.forge)) return null;
      let row;
      try { row = lookup.get(...key(id), version); }
      catch { close(); audit('note', 'pr_evidence cache read failed'); return null; }
      if (!row) return null;
      try {
        for (const c of jsonColumns) row[c] = JSON.parse(row[c]);
        if (!valid(row, id)) return null;
      } catch { return null; } // A malformed row is a miss for this key only.
      return { ...id, head_sha: row.head_sha, merge_commit_sha: row.merge_commit_sha, merged_ms: row.merged_ms,
        opened_at: new Date(row.opened_ms).toISOString(), branch: row.branch, same_repository: !!row.same_repository,
        base_ancestors: row.base_ancestors, supersedes: row.supersedes, commits: row.commits.map(sha => ({ sha })),
        lineage: row.lineage, completeness: row.completeness, reasons: row.reasons };
    },
    save(records, cutoff) {
      if (!db) return;
      try {
        db.exec('BEGIN IMMEDIATE');
        if (!(storeSchemaVersion(db) <= 1)) return;
        db.exec(create);
        const insert = db.prepare(`INSERT OR REPLACE INTO pr_evidence (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
        let written = 0;
        for (const r of records) {
          const row = reduce(r);
          if (!row) continue;
          insert.run(...columns.map(c => jsonColumns.includes(c) ? JSON.stringify(row[c]) : row[c]));
          written++;
        }
        const removed = db.prepare('DELETE FROM pr_evidence WHERE merged_ms < ?').run(cutoff).changes;
        db.exec('COMMIT');
        audit('write', `worthit.db pr_evidence: ${written} written, ${removed} removed`);
      } catch { audit('note', 'pr_evidence cache write failed'); }
    },
    close, // Closing rolls back a failed or skipped transaction.
  };
}
